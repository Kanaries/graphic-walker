import type { Expr } from 'pgsql-ast-parser';
import type { IAggQuery } from '../../interfaces';
import { toTimes } from '../../lib/op/aggregate';
import { getMeaAggKey } from '../../utils';
import { valueAt, type IColumnChunk } from './column';
import { contentOf, evaluateOuter, evaluateRows, resolveStar, splitAggregates } from './queryExpr';
import { memorySource, scan, type Frame, type IRowsQuery } from './queryFrame';
import { GroupTable, NO_GROUP } from './queryGroup';
import { tryParse } from './queryPlan';
import { DistinctState, ExtremeState, FilledState, MedianState, SquaresState, SumState, type IState } from './queryStates';
import { mapVector, toColumn, type IVector } from './queryVector';
import type { IChunkSource } from './types';

type IMeasure = IAggQuery['measures'][number];

export const outputName = ({ field, agg, asFieldKey }: IMeasure): string => asFieldKey || getMeaAggKey(field, agg);

/** Whether a measure can reject the query depending on the values it meets. */
export const mayReject = ({ agg, format }: IMeasure): boolean => agg === 'expr' || format !== undefined;

/** What an aggregate function is fed with, one value per row. */
interface IInput {
    /** Inputs with the same key are the same. */
    key: string;
    reads: string[];
    load(frame: Frame): Promise<IVector>;
}

function columnInput({ field, format, offset }: IMeasure): IInput {
    if (format === undefined) return { key: `column ${field}`, reads: [field], load: (frame) => frame.column(field) };
    const compute = (values: any[]) => toTimes(values, offset);
    return { key: `time ${offset} ${field}`, reads: [field], load: async (frame) => mapVector(await frame.column(field), compute, true) };
}

function exprInput(argument: Expr, columns: readonly string[]): IInput {
    const expr = resolveStar(argument, columns[0]);
    const reads = contentOf(expr).refs.filter((name) => columns.includes(name));
    return { key: `expr ${JSON.stringify(expr)}`, reads, load: (frame) => evaluateRows(expr, reads, frame) };
}

/** A state together with the values it takes in. */
interface IFed {
    input: IInput;
    state: IState;
}

type IResult = (group: number) => any;

/** The measures of an aggregate step. Those that need the same intermediate result share it. */
class Measures {
    readonly firstPass = new Map<string, IFed>();
    readonly secondPass = new Map<string, IFed>();
    /** Columns named in expressions, which must have a value in the first row of every group. */
    readonly required = new Set<string>();
    readonly results: { name: string; result: IResult }[];

    constructor(
        { measures }: IAggQuery,
        private readonly columns: readonly string[],
        private readonly rowsOf: (group: number) => number,
    ) {
        this.results = measures.map((measure) => ({ name: outputName(measure), result: this.resultOf(measure) }));
    }

    private resultOf(measure: IMeasure): IResult {
        if (measure.agg === 'expr') return this.expression(measure.field);
        const input = columnInput(measure);
        if (measure.agg === 'count') {
            // The values do not matter, but converting them to dates may fail.
            if (mayReject(measure)) this.filled(input);
            return this.rowsOf;
        }
        return this.aggregate(measure.agg, input);
    }

    private expression(sql: string): IResult {
        const split = splitAggregates(tryParse(sql)!)!;
        const calls = split.calls.map(({ name, argument, slot }) => {
            if (!argument) return { slot, result: this.rowsOf };
            contentOf(argument).unconditionalRefs.forEach((ref) => this.required.add(ref));
            const input = exprInput(argument, this.columns);
            return { slot, result: name === 'count' ? this.filled(input) : this.aggregate(name, input) };
        });
        return (group) => {
            for (const { slot, result } of calls) slot.value = result(group);
            return evaluateOuter(split.outer);
        };
    }

    private aggregate(name: string, input: IInput): IResult {
        switch (name) {
            case 'max':
            case 'min':
                return this.state(this.firstPass, name, input, () => new ExtremeState(name === 'max'));
            case 'distinctCount':
                return this.state(this.firstPass, name, input, () => new DistinctState());
            case 'median':
                return this.ifFilled(input, (filled) => this.state(this.secondPass, name, input, () => new MedianState(filled)));
            case 'mean':
                return this.mean(input);
            case 'variance':
                return this.variance(input);
            case 'stdev': {
                const variance = this.variance(input);
                return (group) => {
                    const value = variance(group);
                    return value === null ? null : Math.sqrt(value);
                };
            }
            default:
                return this.ifFilled(input, () => this.sum(input));
        }
    }

    private sum(input: IInput): IResult {
        return this.state(this.firstPass, 'sum', input, () => new SumState());
    }

    private filled(input: IInput): IResult {
        return this.state(this.firstPass, 'filled', input, () => new FilledState());
    }

    /** The result for groups that have a value. The others have none. */
    private ifFilled(input: IInput, create: (filled: IResult) => IResult): IResult {
        const filled = this.filled(input);
        const result = create(filled);
        return (group) => (filled(group) === 0 ? null : result(group));
    }

    private mean(input: IInput): IResult {
        const sum = this.sum(input);
        return this.ifFilled(input, (filled) => (group) => sum(group) / filled(group));
    }

    private variance(input: IInput): IResult {
        const mean = this.mean(input);
        const squares = this.state(this.secondPass, 'squares', input, () => new SquaresState(mean));
        return this.ifFilled(input, (filled) => (group) => squares(group) / filled(group));
    }

    private state(pass: Map<string, IFed>, kind: string, input: IInput, create: () => IState): IResult {
        const key = `${kind} ${input.key}`;
        const fed = pass.get(key) ?? { input, state: create() };
        pass.set(key, fed);
        return (group) => fed.state.get(group);
    }
}

/** Whether all measures can be computed from running states. */
export function canStream({ measures }: IAggQuery): boolean {
    return measures.every(({ agg, field }) => {
        if (agg !== 'expr') return true;
        const expr = tryParse(field);
        return expr !== null && splitAggregates(expr) !== null;
    });
}

export interface IAggregateOptions {
    /** Rows of groups after the first `maxGroups` are left out. */
    maxGroups?: number;
    /** Called whenever there may be more groups. Throws to stop. */
    checkSize?: (groupCount: number) => void;
}

/** Runs an aggregate step over the rows. Returns the groups and their measures as a table with one row per group. */
export async function aggregate(
    rows: IRowsQuery,
    query: IAggQuery,
    columns: readonly string[],
    { maxGroups, checkSize }: IAggregateOptions = {},
): Promise<{ groups: GroupTable; source: IChunkSource }> {
    const groups = new GroupTable(query.groupBy, maxGroups);
    const measures = new Measures(query, columns, (group) => groups.rowCounts[group]);
    await runPass(rows, groups, measures.firstPass, measures.required, async (frame, groupOf, createdBy) => {
        checkSize?.(groups.size);
        groups.count(groupOf);
        await checkFirstRows(frame, createdBy, measures.required);
    });
    if (measures.secondPass.size > 0) await runPass(rows, groups, measures.secondPass, []);
    return { groups, source: toSource(groups, measures) };
}

async function runPass(
    rows: IRowsQuery,
    table: GroupTable,
    pass: ReadonlyMap<string, IFed>,
    required: Iterable<string>,
    prepare?: (frame: Frame, groupOf: Uint32Array, createdBy: readonly number[]) => Promise<void>,
) {
    const inputs = new Map(Array.from(pass.values(), ({ input }) => [input.key, input]));
    const needed = new Set([...table.groupBy, ...required, ...Array.from(inputs.values()).flatMap(({ reads }) => reads)]);
    await scan(rows, needed, async (frame) => {
        const { groups, createdBy } = await table.assign(frame);
        const groupOf = keepGrouped(frame, groups);
        await prepare?.(frame, groupOf, createdBy);
        const loaded = new Map<string, IVector>();
        for (const [key, input] of inputs) loaded.set(key, await input.load(frame));
        for (const { input, state } of pass.values()) state.add(groupOf, loaded.get(input.key)!, table.size);
    });
}

/** Drops the rows of the frame that belong to no group, and returns the groups of the others. */
function keepGrouped(frame: Frame, groups: Uint32Array): Uint32Array {
    if (!groups.includes(NO_GROUP)) return groups;
    const rows = new Uint32Array(groups.keys()).filter((row) => groups[row] !== NO_GROUP);
    frame.select(rows, null);
    return groups.filter((group) => group !== NO_GROUP);
}

async function checkFirstRows(frame: Frame, createdBy: readonly number[], required: Iterable<string>) {
    for (const name of required) {
        const vector = await frame.column(name);
        if (createdBy.some((row) => valueAt(vector, row) === undefined)) throw new Error(`there is no field named ${name}`);
    }
}

function toSource(groups: GroupTable, { results }: Measures): IChunkSource {
    const columns = new Map<string, IColumnChunk>();
    groups.groupBy.forEach((name, i) => columns.set(name, toColumn(groups.keys[i])));
    for (const { name, result } of results) {
        columns.set(name, toColumn(Array.from({ length: groups.size }, (_, group) => result(group))));
    }
    return memorySource(columns, groups.size);
}
