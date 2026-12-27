import { chunkLength, valueAt, type IColumnChunk } from '../src/computation/engine/column';
import type { IChunkSink, IIngestedTable } from '../src/computation/engine/types';
import type { IImportedDataset } from '../src/dataSource/utils';
import type { IRow } from '../src/interfaces';

export function createMemorySink() {
    const chunks = new Map<string, IColumnChunk>();
    const progress: number[] = [];
    let puts = 0;
    const sink: IChunkSink = {
        async put(column, chunk, data) {
            // A second put before the first has settled would mean that ingest does not wait for the storage.
            expect(++puts).toBe(1);
            if (data.kind === 'number') expect(data.values.buffer.byteLength).toBe(data.values.byteLength);
            if (data.kind === 'dict') expect(data.codes.buffer.byteLength).toBe(data.codes.byteLength);
            await null;
            puts--;
            chunks.set(`${chunk}:${column}`, data);
        },
        async get(column, chunk) {
            return chunks.get(`${chunk}:${column}`)!;
        },
        clear: () => chunks.clear(),
        progress: (done) => progress.push(done),
        checkAborted: () => {},
    };
    return { sink, chunks, progress };
}

/** The rows of a table as objects, after checking that its chunks have the lengths they should have. */
export function readTable({ columns, rowCount, chunkRows }: Omit<IIngestedTable, 'meta'>, chunks: Map<string, IColumnChunk>): IRow[] {
    const filled = [...chunks.values()].filter((chunk) => chunkLength(chunk) > 0);
    expect(filled.length).toBe(columns.length * Math.ceil(rowCount / chunkRows));
    const rows: IRow[] = Array.from({ length: rowCount }, () => ({}));
    for (const column of columns) {
        for (let start = 0; start < rowCount; start += chunkRows) {
            const chunk = chunks.get(`${start / chunkRows}:${column}`)!;
            expect(chunkLength(chunk)).toBe(Math.min(chunkRows, rowCount - start));
            for (let i = 0; i < chunkLength(chunk); i++) rows[start + i][column] = valueAt(chunk, i);
        }
    }
    return rows;
}

/** Like `toEqual`, but tells -0 from 0 and a missing key from undefined, minds the order of keys, and is quick on many rows. */
export function expectSameRows(actual: IRow[], expected: IRow[]) {
    expect(actual.length).toBe(expected.length);
    const isSame = (a: any, b: any) => Object.is(a, b) || (typeof a === 'object' && JSON.stringify(a) === JSON.stringify(b));
    const differs = (row: IRow, i: number) => {
        const keys = Object.keys(expected[i]);
        return Object.keys(row).join() !== keys.join() || keys.some((key) => !isSame(row[key], expected[i][key]));
    };
    const at = actual.findIndex(differs);
    if (at >= 0) expect({ at, row: actual[at] }).toStrictEqual({ at, row: expected[at] });
}

export function expectSameTable(table: IIngestedTable, chunks: Map<string, IColumnChunk>, expected: IImportedDataset) {
    expect(table.notices).toEqual(expected.notices);
    expect(table.meta).toEqual(expected.fields);
    expect(table.columns).toEqual(expected.fields.map((field) => field.fid));
    expectSameRows(readTable(table, chunks), expected.dataSource);
}
