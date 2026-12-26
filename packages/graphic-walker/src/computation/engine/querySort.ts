import { compareMulti, compareValues, type ISortDirection } from '../../lib/sort';
import { valueAt } from './column';
import { scan, type Frame, type IRowsQuery } from './queryFrame';
import type { IOp } from './queryPlan';
import { KindCheck, sortPieces } from './querySortKeys';
import { grown, type IVector } from './queryVector';
import type { IChunkSource } from './types';

export interface ISort {
    by: readonly string[];
    sort: 'ascending' | 'descending';
}

const directionOf = ({ sort }: ISort): ISortDirection => (sort === 'ascending' ? 1 : -1);

/** Up to this many rows are picked while scanning, without keeping the sort columns of the whole table. */
export const TOP_ROWS_LIMIT = 10000;
/** A page of a table is usually followed by the next one, so rows are sorted for a number of pages at once. */
const TOP_ROWS_STEP = 1000;

interface ISortedRows {
    query: { done: IOp[]; sort: ISort };
    ids: Uint32Array;
    /** Whether `ids` has all rows, not just the first ones. */
    complete: boolean;
}

/** The last sort of each table. */
const lastSort = new WeakMap<IChunkSource, ISortedRows>();

/**
 * The first `wanted` rows after sorting, as positions in the table; there may be more or fewer.
 * `done` are the operations that lead to the rows and tell whether an earlier result still holds.
 * `checkSize` learns the number of rows while they are collected, and may throw.
 */
export async function sortedRowIds(rows: IRowsQuery, done: IOp[], sort: ISort, wanted: number, checkSize: (rowCount: number) => void): Promise<Uint32Array> {
    const query = { done, sort: { by: sort.by, sort: sort.sort } };
    const last = lastSort.get(rows.source);
    if (last && (last.complete || last.ids.length >= wanted) && isSame(last.query, query)) return last.ids;
    const result = wanted <= TOP_ROWS_LIMIT ? await firstRows(rows, sort, Math.ceil(wanted / TOP_ROWS_STEP) * TOP_ROWS_STEP) : null;
    const { ids, complete } = result?.hasOrder ? result : { ids: await allRows(rows, sort, checkSize), complete: true };
    lastSort.set(rows.source, { query: structuredClone(query), ids, complete });
    return ids;
}

function isSame(a: any, b: any): boolean {
    if (Object.is(a, b)) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime());
    const keys = Object.keys(a);
    return Array.isArray(a) === Array.isArray(b) && keys.length === Object.keys(b).length && keys.every((key) => key in b && isSame(a[key], b[key]));
}

async function allRows(rows: IRowsQuery, sort: ISort, checkSize: (rowCount: number) => void): Promise<Uint32Array> {
    const pieces: IVector[][] = [];
    let ids = new Uint32Array(0);
    let count = 0;
    await scan(rows, new Set(sort.by), async (frame) => {
        checkSize(count + frame.length);
        if (sort.by.length > 0) pieces.push(await frame.columns(sort.by));
        ids = grown(ids, count + frame.length);
        for (let i = 0; i < frame.length; i++) ids[count++] = frame.rowId(i);
    });
    if (sort.by.length === 0) return ids.slice(0, count);
    return sortPieces(pieces, sort.by.length, directionOf(sort)).map((position) => ids[position]);
}

interface ICandidate {
    id: number;
    key: any[];
}

/** Picks the first `limit` rows in one pass. The result is only right if `hasOrder` is true. */
export async function firstRows(rows: IRowsQuery, sort: ISort, limit: number, kinds = new KindCheck(sort.by.length)) {
    const direction = directionOf(sort);
    const top = new TopRows(limit, direction);
    await scan(rows, new Set(sort.by), async (frame) => {
        const vectors = await frame.columns(sort.by);
        kinds.add(vectors);
        if (!kinds.hasOrder) return false;
        top.add(frame, vectors);
    });
    const candidates = top.finish();
    return { ids: Uint32Array.from(candidates, ({ id }) => id), complete: candidates.length < limit, hasOrder: kinds.hasOrder };
}

class TopRows {
    private candidates: ICandidate[] = [];
    /** The last of the best `limit` rows so far. Rows that do not come before it are out, since ties go to the earlier row. */
    private last: ICandidate | null = null;

    constructor(
        private readonly limit: number,
        private readonly direction: ISortDirection,
    ) {}

    add(frame: Frame, vectors: readonly IVector[]) {
        let compareFirst = this.comparerOf(vectors[0]);
        for (let row = 0; row < frame.length; row++) {
            const first = compareFirst(row);
            if (first > 0 || (first === 0 && this.last && !this.isBeforeLast(vectors, row))) continue;
            this.candidates.push({ id: frame.rowId(row), key: vectors.map((vector) => valueAt(vector, row)) });
            if (this.candidates.length >= 2 * this.limit) {
                this.trim();
                compareFirst = this.comparerOf(vectors[0]);
            }
        }
        if (!this.last && this.candidates.length >= this.limit) this.trim();
    }

    finish(): ICandidate[] {
        this.trim();
        return this.candidates;
    }

    private trim() {
        this.candidates.sort((a, b) => compareMulti(a.key, b.key, this.direction));
        this.candidates.length = Math.min(this.candidates.length, this.limit);
        if (this.candidates.length === this.limit) this.last = this.candidates[this.limit - 1];
    }

    /** How the first key of a row compares with that of the last row. */
    private comparerOf(vector: IVector | undefined): (row: number) => number {
        const { last, direction } = this;
        if (!last || !vector) return () => 0;
        const limit = last.key[0];
        if (vector.kind === 'dict') {
            const results = Float64Array.from(vector.dict, (value) => compareValues(value, limit, direction));
            return (row) => results[vector.codes[row]];
        }
        if (vector.kind === 'number' && !vector.nulls && typeof limit === 'number' && !Number.isNaN(limit) && !vector.values.some(Number.isNaN)) {
            const { values } = vector;
            return (row) => (values[row] < limit ? -direction : values[row] > limit ? direction : 0);
        }
        return (row) => compareValues(valueAt(vector, row), limit, direction);
    }

    private isBeforeLast(vectors: readonly IVector[], row: number): boolean {
        const key = vectors.map((vector) => valueAt(vector, row));
        return compareMulti(key, this.last!.key, this.direction) < 0;
    }
}
