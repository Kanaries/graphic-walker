import type { Expr } from 'pgsql-ast-parser';
import { DATE_TIME_DRILL_LEVELS, DATE_TIME_FEATURE_LEVELS } from '../../constants';
import type { IExpParameter, IExpression, IFilterRule, IPaintMap, IPaintMapV2 } from '../../interfaces';
import { execExpression } from '../../lib/execExp';
import { toValuePredicate } from '../../lib/filter';
import { binIndex, binInterval, extendBinRange, newBinRange, type IBinRange } from '../../lib/op/bin';
import { parseSQLExpr } from '../../lib/sql';
import { chunkLength, encodeColumn, IS_NULL, valueAt } from './column';
import { contentOf, evaluateRows } from './queryExpr';
import type { Frame, IRowStep } from './queryFrame';
import { stableOrder } from './querySortKeys';
import { constantVector, grown, mapVector, numbersOf, ownValues, type IVector } from './queryVector';

const DEFAULT_BIN_COUNT = 10;

function passingRows(vector: IVector, passes: (value: any) => boolean): Uint32Array {
    const length = chunkLength(vector);
    const rows = new Uint32Array(length);
    let count = 0;
    if (vector.kind === 'dict') {
        const verdicts = Uint8Array.from(vector.dict, (value) => Number(passes(value)));
        for (let i = 0; i < length; i++) {
            if (verdicts[vector.codes[i]]) rows[count++] = i;
        }
    } else {
        for (let i = 0; i < length; i++) {
            if (passes(valueAt(vector, i))) rows[count++] = i;
        }
    }
    return rows.subarray(0, count);
}

export function filterStep(fid: string, rule: IFilterRule | null): IRowStep {
    const passes = toValuePredicate(rule);
    return {
        reads: [fid],
        async run(frame, live) {
            const rows = passingRows(await frame.column(fid), passes);
            if (rows.length < frame.length) frame.select(rows, live);
        },
    };
}

/** Parameters whose effect is limited to the column a transform writes. */
const ROW_PARAMS = new Set<IExpParameter['type']>(['field', 'value', 'offset', 'displayOffset', 'format', 'sql', 'map', 'newmap']);

/**
 * How to run a transform row by row: a step, or 'nothing' if it leaves the table as it is.
 * Returns null for what needs the whole table, and for odd input that the row operators had better judge.
 */
export function transformStep(exp: IExpression, columns: ReadonlySet<string>): IRowStep | 'nothing' | null {
    const { op, params } = exp;
    const fields = params.flatMap((param) => (param.type === 'field' ? [param.value] : []));
    const hasFields = fields.every((name) => columns.has(name));
    if (!params.every(({ type }) => ROW_PARAMS.has(type))) return null;
    switch (op) {
        case 'log':
        case 'log2':
        case 'log10':
        case 'bin':
        case 'binCount': {
            const [field] = fields;
            if (params[0]?.type !== 'field') return null;
            if (!columns.has(field)) return op === 'bin' && params.length === 1 ? constantStep(exp.as, null) : failStep(field);
            if (!hasFields) return null;
            return op === 'bin' ? binStep(exp, field) : op === 'binCount' ? binCountStep(exp, field) : valueStep(exp, field, false);
        }
        case 'dateTimeDrill':
        case 'dateTimeFeature': {
            const [field] = fields;
            const levels: readonly string[] = op === 'dateTimeDrill' ? DATE_TIME_DRILL_LEVELS : DATE_TIME_FEATURE_LEVELS;
            const isUsed = field && levels.includes(params.find(({ type }) => type === 'value')?.value);
            if (isUsed && !columns.has(field)) return failStep(field);
            if (!hasFields) return null;
            return isUsed ? valueStep(exp, field, true) : 'nothing';
        }
        case 'paint':
            return hasFields ? paintStep(exp, columns) : null;
        case 'expr':
            return hasFields ? exprStep(exp, columns) : null;
        case 'one':
            return hasFields ? constantStep(exp.as, 1) : null;
        default:
            return null;
    }
}

/** Rejects the query, but only when a row gets this far: without rows a transform is never run. */
function failStep(field: string): IRowStep {
    return {
        reads: [],
        mayFail: true,
        async run() {
            throw new Error(`there is no field named ${field}`);
        },
    };
}

function constantStep(as: string, value: 1 | null): IRowStep {
    return {
        reads: [],
        as,
        async run(frame) {
            frame.set(as, constantVector(value, frame.length));
        },
    };
}

function valueStep(exp: IExpression, field: string, memoize: boolean): IRowStep {
    const compute = async (values: any[]) => (await execExpression(exp, { [field]: values }))[exp.as];
    return {
        reads: [field],
        as: exp.as,
        async run(frame) {
            frame.set(exp.as, await mapVector(await frame.column(field), compute, memoize));
        },
    };
}

function exprStep(exp: IExpression, columns: ReadonlySet<string>): IRowStep | 'nothing' | null {
    const sql = exp.params.find((param) => param.type === 'sql')?.value;
    if (sql === undefined) return 'nothing';
    let expr: Expr;
    try {
        expr = parseSQLExpr(sql);
    } catch (error) {
        return {
            reads: [],
            mayFail: true,
            async run() {
                throw error;
            },
        };
    }
    const { refs, hasStar, hasAggregate } = contentOf(expr);
    if (hasStar || hasAggregate) return null;
    const reads = refs.filter((name) => columns.has(name));
    return {
        reads,
        as: exp.as,
        mayFail: true,
        async run(frame) {
            frame.set(exp.as, await evaluateRows(expr, reads, frame));
        },
    };
}

function paintStep(exp: IExpression, columns: ReadonlySet<string>): IRowStep | 'nothing' | null {
    const newMap: IPaintMapV2 | undefined = exp.params.find((param) => param.type === 'newmap')?.value;
    const map: IPaintMap | undefined = exp.params.find((param) => param.type === 'map')?.value;
    if (!newMap && !map) return 'nothing';
    const used = newMap ? newMap.facets.flatMap(({ dimensions }) => dimensions.map(({ fid }) => fid)) : [map!.x, map!.y];
    const reads = Array.from(new Set(used)).filter((name) => columns.has(name));
    if (!newMap && !used.every((name) => columns.has(name))) return failStep(columns.has(map!.x) ? map!.y : map!.x);
    if (reads.length === 0) return null;
    return {
        reads,
        as: exp.as,
        async run(frame) {
            const vectors = await frame.columns(reads);
            const result = await execExpression(exp, Object.fromEntries(reads.map((name, i) => [name, ownValues(vectors[i])])));
            frame.set(exp.as, encodeColumn(result[exp.as]));
        },
    };
}

function binStep({ as, num = DEFAULT_BIN_COUNT }: IExpression, field: string): IRowStep {
    let range: IBinRange;
    return {
        reads: [field],
        as,
        async prepare(scan) {
            range = newBinRange();
            await scan([field], async (frame) => {
                const vector = await frame.column(field);
                extendBinRange(range, vector.kind === 'number' && !vector.nulls ? vector.values : ownValues(vector));
            });
            return true;
        },
        async run(frame) {
            frame.set(as, binVector(await frame.column(field), range, num));
        },
    };
}

/** Each bin gets one entry in the dictionary, and so do missing values. */
function binVector(vector: IVector, range: IBinRange, binSize: number): IVector {
    const length = chunkLength(vector);
    const codes = new Uint16Array(length);
    const codeOf = new Map<number | null, number>();
    const dict: ([number, number] | null)[] = [];
    for (let i = 0; i < length; i++) {
        const index = binIndex(valueAt(vector, i), range, binSize);
        let code = codeOf.get(index);
        if (code === undefined) {
            code = dict.push(index === null ? null : binInterval(index, range, binSize)) - 1;
            codeOf.set(index, code);
        }
        codes[i] = code;
    }
    return { kind: 'dict', dict, codes, fresh: true };
}

const MAX_BUCKETS = 65535;

/** Buckets of equal row counts. The bucket of each row is worked out beforehand and stored by its place in the table, with 0 for a missing value. */
function binCountStep({ as, num = DEFAULT_BIN_COUNT }: IExpression, field: string): IRowStep | null {
    if (!Number.isInteger(num) || num < 1 || num > MAX_BUCKETS) return null;
    let buckets: Uint16Array;
    return {
        reads: [field],
        as,
        async prepare(scan, source) {
            const ranked = await collectNumbers(scan, field);
            if (!ranked) return false;
            buckets = new Uint16Array(source.rowCount);
            const { values, ids, count } = ranked;
            const bucketRows = count / num;
            stableOrder(count, (a, b) => values[a] - values[b]).forEach((row, rank) => {
                buckets[ids[row]] = Math.min(Math.floor(rank / bucketRows), num - 1) + 1;
            });
            return true;
        },
        async run(frame) {
            const values = new Float64Array(frame.length);
            let nulls: Uint8Array | undefined;
            for (let i = 0; i < values.length; i++) {
                values[i] = buckets[frame.rowId(i)];
                if (values[i] === 0) (nulls ??= new Uint8Array(values.length))[i] = IS_NULL;
            }
            frame.set(as, { kind: 'number', values, nulls });
        },
    };
}

/** All values of a column that are present, in row order, or null if some of them have no place among numbers. */
async function collectNumbers(scan: Parameters<NonNullable<IRowStep['prepare']>>[0], field: string) {
    let values = new Float64Array(0);
    let ids = new Uint32Array(0);
    let count = 0;
    let sortable = true;
    await scan([field], async (frame: Frame) => {
        const numbers = numbersOf(await frame.column(field));
        if (!numbers) return (sortable = false);
        values = grown(values, count + frame.length);
        ids = grown(ids, count + frame.length);
        for (let i = 0; i < frame.length; i++) {
            if (numbers.nulls?.[i]) continue;
            if (Number.isNaN(numbers.values[i])) return (sortable = false);
            values[count] = numbers.values[i];
            ids[count++] = frame.rowId(i);
        }
    });
    return sortable ? { values, ids, count } : null;
}
