import type { IRow } from '../interfaces';

/** From this many cells on, copying the rows costs more than keeping them in columns. */
const LARGE_DATA_CELLS = 200_000;
const SAMPLED_ROWS = 512;

export function isLargeTable(rowCount: number, firstRow: IRow | undefined): boolean {
    return rowCount * Object.keys(firstRow ?? {}).length >= LARGE_DATA_CELLS;
}

export function isLargeData(rows: readonly IRow[]): boolean {
    return isLargeTable(rows.length, rows[0]);
}

/** What an array of rows looked like at some time: its length and a sample of rows with their values. */
export interface IRowsFingerprint {
    length: number;
    sample: any[];
}

/** Rows spread evenly from the first to the last. */
function sampleRows(rows: readonly IRow[]): any[] {
    const count = Math.min(SAMPLED_ROWS, rows.length);
    const step = count > 1 ? (rows.length - 1) / (count - 1) : 0;
    const sample: any[] = [];
    for (let i = 0; i < count; i++) {
        const row = rows[Math.round(i * step)];
        sample.push(row);
        for (const key in row) sample.push(key, row[key]);
    }
    return sample;
}

export function fingerprintRows(rows: readonly IRow[]): IRowsFingerprint {
    return { length: rows.length, sample: sampleRows(rows) };
}

/** Whether the rows still look the same. A change to a row outside the sample goes unnoticed. */
export function matchesFingerprint(rows: readonly IRow[], { length, sample }: IRowsFingerprint): boolean {
    if (rows.length !== length) return false;
    const current = sampleRows(rows);
    return current.length === sample.length && current.every((value, i) => Object.is(value, sample[i]));
}
