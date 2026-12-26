import type { IAggQuery } from '../../interfaces';
import { valueAt } from './column';
import { aggregate, mayReject, outputName } from './queryAggregate';
import { memorySource, scan, scanRows, type IRowsQuery, type IRowStep } from './queryFrame';
import { GroupBatches, groupKeysIn } from './queryGroup';
import { firstRows, type ISort } from './querySort';
import { KindCheck } from './querySortKeys';
import { toColumn } from './queryVector';
import type { IChunkSource } from './types';

/**
 * Groups as many as the rows, as with a column of ids, take far more memory than the column itself.
 * The queries here give a small result about such groups without holding them all.
 */

/** Tells for each output column whether it is the number of groups or the number of rows. */
type ICounted = Map<string, 'groups' | 'rows'>;

/** Recognises an aggregate over groups that only counts them, or adds up how many rows they have. Returns null for any other. */
export function asGroupCount(groups: IAggQuery, next: IAggQuery): ICounted | null {
    if (next.groupBy.length > 0 || groups.measures.some(mayReject) || next.measures.some(mayReject)) return null;
    const outputs = new Map(groups.measures.map((measure) => [outputName(measure), measure.agg]));
    const counted: ICounted = new Map();
    for (const measure of next.measures) {
        if (measure.agg === 'count') counted.set(outputName(measure), 'groups');
        else if (measure.agg === 'sum' && outputs.get(measure.field) === 'count') counted.set(outputName(measure), 'rows');
        else return null;
    }
    return counted;
}

export async function countGroups(rows: IRowsQuery, groupBy: readonly string[], counted: ICounted, batchSize: number): Promise<IChunkSource> {
    const { groupCount, rowCount } = (await countKeys(rows, groupBy, batchSize)) ?? (await countInBatches(rows, groupBy, batchSize));
    const columns = Array.from(counted, ([name, what]) => [name, toColumn([what === 'groups' ? groupCount : rowCount])] as const);
    return memorySource(new Map(columns), rowCount > 0 ? 1 : 0);
}

/** Returns null when there turn out to be more than `maxGroups`. */
async function countKeys(rows: IRowsQuery, groupBy: readonly string[], maxGroups: number) {
    const seen = new Set<string>();
    let rowCount = 0;
    await scan(rows, new Set(groupBy), async (frame) => {
        const { keys } = await groupKeysIn(frame, groupBy);
        keys.forEach((key) => seen.add(key));
        rowCount += frame.length;
        return seen.size <= maxGroups;
    });
    return seen.size <= maxGroups ? { groupCount: seen.size, rowCount } : null;
}

async function countInBatches(rows: IRowsQuery, groupBy: readonly string[], batchSize: number) {
    let groupCount = 0;
    let rowCount = 0;
    for (const batch of await splitIntoBatches(rows, groupBy, batchSize)) {
        const count = (await countKeys(batch, groupBy, Infinity))!;
        groupCount += count.groupCount;
        rowCount += count.rowCount;
    }
    return { groupCount, rowCount };
}

async function splitIntoBatches(rows: IRowsQuery, groupBy: readonly string[], batchSize: number): Promise<IRowsQuery[]> {
    const batches = new GroupBatches(batchSize);
    await scan(rows, new Set(groupBy), (frame) => batches.add(frame, groupBy));
    return Array.from({ length: batches.count }, (_, batch) => {
        const inBatch: IRowStep = { reads: [], run: async (frame, live) => frame.select(batches.rowsOf(batch, frame), live) };
        return { ...rows, steps: [...rows.steps, inBatch] };
    });
}

class TooManyGroups extends Error {}

/**
 * Runs an aggregate of which only the first `wanted` groups after sorting are used. The result has these groups for certain,
 * in the order all groups appear, and may have others.
 */
export async function aggregateForTop(
    rows: IRowsQuery,
    query: IAggQuery,
    columns: readonly string[],
    sort: ISort,
    wanted: number,
    batchSize: number,
): Promise<IChunkSource> {
    const checkSize = (groupCount: number) => {
        if (groupCount > batchSize) throw new TooManyGroups();
    };
    try {
        return (await aggregate(rows, query, columns, { checkSize })).source;
    } catch (error) {
        if (!(error instanceof TooManyGroups)) throw error;
    }
    return (await topOfBatches(rows, query, columns, sort, wanted, batchSize)) ?? (await aggregate(rows, query, columns)).source;
}

/** Returns null if the sort columns mix numbers with text: which rows come first then depends on all of them being sorted together. */
async function topOfBatches(rows: IRowsQuery, query: IAggQuery, columns: readonly string[], sort: ISort, wanted: number, batchSize: number) {
    const kinds = new KindCheck(sort.by.length);
    const candidates: { firstRowId: number; values: any[] }[] = [];
    let names: readonly string[] = [];
    for (const batch of await splitIntoBatches(rows, query.groupBy, batchSize)) {
        const { groups, source } = await aggregate(batch, query, columns);
        names = source.columns;
        const best = await firstRows({ source, steps: [] }, sort, wanted, kinds);
        if (!kinds.hasOrder) return null;
        await scanRows({ source, steps: [] }, best.ids, null, async (frame) => {
            const vectors = await frame.columns(names);
            for (let row = 0; row < frame.length; row++) {
                candidates.push({ firstRowId: groups.firstRowIds[frame.rowId(row)], values: vectors.map((vector) => valueAt(vector, row)) });
            }
        });
    }
    candidates.sort((a, b) => a.firstRowId - b.firstRowId);
    return memorySource(new Map(names.map((name, i) => [name, toColumn(candidates.map(({ values }) => values[i]))])), candidates.length);
}
