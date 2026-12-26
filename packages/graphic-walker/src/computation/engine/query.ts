import type { IAggQuery, IDataQueryPayload, IRow } from '../../interfaces';
import { executeWorkflow } from '../executeWorkflow';
import { aggregate, canStream, mayReject, outputName, type IAggregateOptions } from './queryAggregate';
import { isLive, liveAfterSteps, scan, scanRows, type IRowsQuery } from './queryFrame';
import { aggregateForTop, asGroupCount, countGroups } from './queryManyGroups';
import { columnsRead, planRows, shownColumns, toOps, toWorkflowSteps, type IOp, type IRowsPlan } from './queryPlan';
import { sortedRowIds, TOP_ROWS_LIMIT, type ISort } from './querySort';
import { ColumnWriter, ownValueAt, toColumn, type IVector } from './queryVector';
import type { IChunkSource, IQueryResult } from './types';

export interface IQueryOptions {
    /** Refuses larger results, counted as rows times columns. No limit by default. */
    maxResultCells?: number;
    /** The most cells that may be turned into rows for operations that need them. */
    maxFallbackCells?: number;
    /** Groups beyond this number are worked on in batches where the query allows it. */
    maxGroupsInMemory?: number;
    /** Called after each chunk. */
    onProgress?: () => void;
}

const MAX_FALLBACK_CELLS = 20_000_000;
const MAX_GROUPS_IN_MEMORY = 2_000_000;

/**
 * Runs a query over a table in columns, chunk by chunk, reading only the columns it needs.
 * The result is the one that `executeWorkflow` gives for the same rows, except that a raw view shows only the fields it lists.
 */
export async function runQuery(source: IChunkSource, payload: IDataQueryPayload, options: IQueryOptions = {}): Promise<IQueryResult> {
    return new Query(options, payload).run(source, toOps(payload.workflow));
}

const isRaw = ({ type }: IOp) => type === 'raw';

const rowRange = (from: number, to: number) => Uint32Array.from({ length: to - from }, (_, i) => from + i);

type IPlan = IRowsPlan & {
    rows: IRowsQuery;
    /** The columns that are read after the steps: at least one, because rows without any key would lose their number in a transform. */
    needed: string[];
    /** The columns of the result, as far as they come from the steps. */
    shown: string[];
};

class Query {
    /** The rows of the result to return, counted from 0. `end` is Infinity without a limit. */
    private readonly page: { start: number; end: number };

    constructor(
        private readonly options: IQueryOptions,
        private readonly payload: IDataQueryPayload,
    ) {
        const offset = payload.offset ?? 0;
        const limit = payload.limit ?? 0;
        this.page = { start: Math.trunc(offset), end: limit > 0 ? Math.trunc(offset + limit) : Infinity };
    }

    async run(source: IChunkSource, ops: IOp[]): Promise<IQueryResult> {
        const plan = await this.prepare(source, ops);
        const [next, ...others] = plan.rest;
        // A negative offset counts from the end, which only the row operators do.
        if (this.page.start < 0) return this.runOnRows(plan, ops);
        if (!next) return this.takeRows(plan);
        if (next.type === 'sort' && others.every(isRaw)) return this.takeSortedRows(plan, next);
        if (next.type === 'aggregate' && canStream(next.query)) {
            const { source: groups, rest } = await this.group(plan, next.query, others);
            return this.run(groups, rest);
        }
        return this.runOnRows(plan, ops);
    }

    /** Splits off the operations that go row by row and gets them ready to run. */
    private async prepare(source: IChunkSource, ops: IOp[], stopAt?: IOp): Promise<IPlan> {
        const plan = planRows(ops, source.columns, stopAt);
        const { steps, columns, rest } = plan;
        const { onProgress } = this.options;
        const shown = shownColumns(ops)?.filter((name) => columns.includes(name)) ?? columns;
        const live = columnsRead(rest, columns, shown);
        const read = columns.filter((name) => isLive(live, name));
        const needed = read.length > 0 ? read : columns.slice(0, 1);
        const liveAfter = liveAfterSteps(steps, new Set(needed));
        for (let i = 0; i < steps.length; i++) {
            const { as, prepare } = steps[i];
            if (!prepare || !isLive(liveAfter[i], as!)) continue;
            const before: IRowsQuery = { source, steps: steps.slice(0, i), onProgress };
            const goesRowByRow = await prepare((needed, visit) => scan(before, new Set(needed), visit), source);
            if (!goesRowByRow) return this.prepare(source, ops, plan.origins[i]);
        }
        return { ...plan, rows: { source, steps, onProgress }, needed, shown };
    }

    private async takeRows({ rows, steps, shown }: IPlan): Promise<IQueryResult> {
        const { source } = rows;
        const { start, end } = this.page;
        const writers = shown.map(() => new ColumnWriter());
        const keepsAllRows = steps.every(({ as }) => as !== undefined);
        const firstChunk = keepsAllRows ? Math.floor(start / source.chunkRows) : 0;
        let position = firstChunk * source.chunkRows;
        let rowCount = 0;
        await scan(
            rows,
            new Set(shown),
            async (frame) => {
                const from = Math.max(0, start - position);
                const to = Math.min(frame.length, end - position);
                position += frame.length;
                if (from < to) {
                    this.checkResult(rowCount + to - from, shown.length);
                    if (to - from < frame.length) frame.select(rowRange(from, to), null);
                    const vectors = await frame.columns(shown);
                    vectors.forEach((vector, i) => writers[i].append(vector, rowCount));
                    rowCount += to - from;
                }
                return position < end;
            },
            firstChunk,
        );
        return { rowCount, columns: shown.map((name, i) => ({ name, data: writers[i].finish(rowCount) })) };
    }

    private async takeSortedRows({ rows, done, shown }: IPlan, sort: ISort): Promise<IQueryResult> {
        const { start, end } = this.page;
        const ids = (await sortedRowIds(rows, done, sort, end, (count) => this.checkPage(count, shown.length))).slice(start, end);
        this.checkResult(ids.length, shown.length);
        const writers = shown.map(() => new ColumnWriter());
        await scanRows(rows, ids, new Set(shown), async (frame, positions) => {
            const vectors = await frame.columns(shown);
            vectors.forEach((vector, i) => writers[i].scatter(vector, positions, ids.length));
        });
        return { rowCount: ids.length, columns: shown.map((name, i) => ({ name, data: writers[i].finish(ids.length) })) };
    }

    /** Runs an aggregate, and what follows it where that saves keeping all groups. Returns the groups and what is left to do. */
    private async group({ rows, columns }: IPlan, query: IAggQuery, rest: IOp[]): Promise<{ source: IChunkSource; rest: IOp[] }> {
        const { maxGroupsInMemory = MAX_GROUPS_IN_MEMORY } = this.options;
        const { end } = this.page;
        const at = rest.findIndex((op) => !isRaw(op));
        const next = at < 0 ? undefined : rest[at];
        const isLast = rest.slice(at + 1).every(isRaw);
        if (next?.type === 'aggregate') {
            const counted = asGroupCount(query, next.query);
            if (counted) return { source: await countGroups(rows, query.groupBy, counted, maxGroupsInMemory), rest: rest.slice(at + 1) };
        }
        if (next?.type === 'sort' && isLast && end <= TOP_ROWS_LIMIT) {
            return { source: await aggregateForTop(rows, query, columns, next, end, maxGroupsInMemory), rest };
        }
        const options: IAggregateOptions = {};
        if (!next && !query.measures.some(mayReject)) options.maxGroups = end;
        if (!next || (next.type === 'sort' && isLast)) options.checkSize = this.groupLimit(query, rest);
        return { source: (await aggregate(rows, query, columns, options)).source, rest };
    }

    /** Stops an aggregate as soon as its groups are too many for the result. */
    private groupLimit(query: IAggQuery, rest: IOp[]): (groupCount: number) => void {
        const outputs = Array.from(new Set([...query.groupBy, ...query.measures.map(outputName)]));
        const shown = shownColumns(rest)?.filter((name) => outputs.includes(name)) ?? outputs;
        return (groupCount) => this.checkPage(groupCount, shown.length);
    }

    /** Does the steps in columns and everything from there on with the row operators. */
    private async runOnRows({ rows, rest, needed }: IPlan, ops: IOp[]): Promise<IQueryResult> {
        const input = await this.toRows(rows, needed);
        const { offset, limit } = this.payload;
        const result = await executeWorkflow(input, { workflow: toWorkflowSteps(rest), offset, limit });
        const outputs = new Set<string>();
        for (const row of result) Object.keys(row).forEach((name) => outputs.add(name));
        const names = shownColumns(ops)?.filter((name) => outputs.has(name)) ?? Array.from(outputs);
        this.checkResult(result.length, names.length);
        return { rowCount: result.length, columns: names.map((name) => ({ name, data: toColumn(result.map((row) => row[name])) })) };
    }

    private async toRows(rows: IRowsQuery, names: string[]): Promise<IRow[]> {
        const { maxFallbackCells = MAX_FALLBACK_CELLS } = this.options;
        const pieces: { length: number; vectors: IVector[] }[] = [];
        let cells = 0;
        await scan(rows, new Set(names), async (frame) => {
            cells += frame.length * names.length;
            if (cells > maxFallbackCells) {
                throw new Error('This calculation needs too many rows in memory at once. Filter the data first, or use a simpler expression.');
            }
            pieces.push({ length: frame.length, vectors: await frame.columns(names) });
        });
        return pieces.flatMap(({ length, vectors }) =>
            Array.from({ length }, (_, row) => {
                const result: IRow = {};
                for (let i = 0; i < names.length; i++) result[names[i]] = ownValueAt(vectors[i], row);
                return result;
            }),
        );
    }

    /** Checks the page as far as it is filled by this many rows. */
    private checkPage(rowCount: number, columnCount: number) {
        this.checkResult(Math.min(rowCount, this.page.end) - this.page.start, columnCount);
    }

    private checkResult(rowCount: number, columnCount: number) {
        const { maxResultCells = Infinity } = this.options;
        if (rowCount * columnCount <= maxResultCells) return;
        const limit = maxResultCells.toLocaleString('en-US');
        throw new Error(`The result has more than ${limit} values, which is too many to show. Aggregate or filter the data, or set a row limit.`);
    }
}
