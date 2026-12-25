import type { IDataQueryPayload, IRow } from '../src/interfaces';
import { encodeColumn, valueAt } from '../src/computation/engine/column';
import type { IChunkSource, IQueryResult } from '../src/computation/engine/types';

export interface ISpiedSource extends IChunkSource {
    /** Every read so far, as `column#chunk`. */
    readonly reads: string[];
}

/** A table held as rows, cut into chunks on demand. */
export function sourceOf(rows: IRow[], columns: string[], chunkRows: number): ISpiedSource {
    const reads: string[] = [];
    return {
        columns: Object.keys(Object.fromEntries(columns.map((name) => [name, true]))),
        rowCount: rows.length,
        chunkRows,
        reads,
        async read(column, chunk) {
            reads.push(`${column}#${chunk}`);
            return encodeColumn(rows.slice(chunk * chunkRows, (chunk + 1) * chunkRows).map((row) => row[column]));
        },
    };
}

export function rowsOf({ rowCount, columns }: IQueryResult): IRow[] {
    return Array.from({ length: rowCount }, (_, i) => Object.fromEntries(columns.map(({ name, data }) => [name, valueAt(data, i)])));
}

/** Leaves out of rows made by the row operators what a raw view does not list. Columns made after the view are kept. */
export function project(rows: IRow[], workflow: IDataQueryPayload['workflow']): IRow[] {
    let shown: string[] | null = null;
    for (const step of workflow) {
        if (step.type === 'transform') shown?.push(...step.transform.map(({ expression }) => expression.as));
        if (step.type !== 'view') continue;
        for (const query of step.query) {
            if (query.op === 'aggregate') shown = null;
            else if (query.op === 'bin') shown?.push(query.newBinCol);
            else if (query.op === 'fold') shown?.push(query.newFoldKeyCol, query.newFoldValueCol);
            else if (!query.fields.includes('*')) shown = [...query.fields];
        }
    }
    if (!shown) return rows;
    const names = shown;
    return rows.map((row) => Object.fromEntries(names.filter((name) => name in row).map((name) => [name, row[name]])));
}

/** Equality to the last bit: NaN equals NaN, 0 differs from -0. A missing key counts as undefined. */
export function isSame(a: any, b: any): boolean {
    if (Object.is(a, b)) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    if (a instanceof Date) return b instanceof Date && Object.is(a.getTime(), b.getTime());
    if (Array.isArray(a) !== Array.isArray(b) || (Array.isArray(a) && a.length !== b.length)) return false;
    return Object.keys({ ...a, ...b }).every((key) => isSame(a[key], b[key]));
}
