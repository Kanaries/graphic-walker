const MAX_CHUNK_ROWS = 65536;
const MIN_CHUNK_ROWS = 1024;
/** Cells of all columns that ingest may hold before it can hand a run of rows over. */
const MAX_OPEN_CELLS = 2_000_000;

/** Rows per chunk of a table: fewer for wide tables, so that one run of rows over all columns stays small. */
export function chunkRowsFor(columnCount: number): number {
    return Math.max(MIN_CHUNK_ROWS, Math.min(MAX_CHUNK_ROWS, Math.floor(MAX_OPEN_CELLS / Math.max(1, columnCount))));
}

/** Marks in `nulls`: the slot holds a number, `null` or `undefined`. */
export const IS_NULL = 1;
export const IS_UNDEFINED = 2;

/** Every value is a JS number, `null` or `undefined`. `nulls` is present only when the chunk has empty slots. */
export interface INumberChunk {
    kind: 'number';
    values: Float64Array;
    nulls?: Uint8Array;
}

/** Few distinct primitives: each is stored once per chunk and rows refer to it by position. */
export interface IDictChunk {
    kind: 'dict';
    dict: any[];
    codes: Uint8Array | Uint16Array;
}

/** Anything else: many distinct strings, dates, objects. */
export interface IRawChunk {
    kind: 'raw';
    values: any[];
}

/** The values of one column over one run of rows. Reading a chunk back gives exactly the values it was made from. */
export type IColumnChunk = INumberChunk | IDictChunk | IRawChunk;

const isPrimitive = (value: unknown) => value === null || (typeof value !== 'object' && typeof value !== 'function');

function encodeNumbers(values: ArrayLike<any>): INumberChunk | null {
    const length = values.length;
    const numbers = new Float64Array(length);
    let nulls: Uint8Array | undefined;
    let hasNumber = false;
    for (let i = 0; i < length; i++) {
        const value = values[i];
        if (typeof value === 'number') {
            numbers[i] = value;
            hasNumber = true;
        } else if (value === null || value === undefined) {
            nulls ??= new Uint8Array(length);
            nulls[i] = value === null ? IS_NULL : IS_UNDEFINED;
        } else {
            return null;
        }
    }
    return hasNumber ? { kind: 'number', values: numbers, nulls } : null;
}

function encodeDict(values: ArrayLike<any>): IDictChunk | null {
    const length = values.length;
    // Past half the rows a dictionary costs more than it saves, and codes have two bytes at most.
    const maxSize = Math.min(65536, Math.max(16, length >> 1));
    const index = new Map<any, number>();
    const dict: any[] = [];
    const codes = new Uint16Array(length);
    for (let i = 0; i < length; i++) {
        const value = values[i];
        // A Map takes -0 and 0 for the same key, so -0 cannot be kept in a dictionary.
        if (!isPrimitive(value) || Object.is(value, -0)) return null;
        let code = index.get(value);
        if (code === undefined) {
            code = dict.length;
            if (code >= maxSize) return null;
            index.set(value, code);
            dict.push(value);
        }
        codes[i] = code;
    }
    return { kind: 'dict', dict, codes: dict.length <= 256 ? Uint8Array.from(codes) : codes };
}

export function encodeColumn(values: ArrayLike<any>): IColumnChunk {
    return encodeNumbers(values) ?? encodeDict(values) ?? { kind: 'raw', values: Array.from(values) };
}

export function chunkLength(chunk: IColumnChunk): number {
    return chunk.kind === 'dict' ? chunk.codes.length : chunk.values.length;
}

export function valueAt(chunk: IColumnChunk, row: number): any {
    switch (chunk.kind) {
        case 'number': {
            const mark = chunk.nulls ? chunk.nulls[row] : 0;
            return mark === 0 ? chunk.values[row] : mark === IS_NULL ? null : undefined;
        }
        case 'dict':
            return chunk.dict[chunk.codes[row]];
        default:
            return chunk.values[row];
    }
}

/** The values of the selected rows, or of all rows. */
export function decodeColumn(chunk: IColumnChunk, selection?: Uint32Array | null): any[] {
    const length = selection ? selection.length : chunkLength(chunk);
    const result = new Array(length);
    for (let i = 0; i < length; i++) result[i] = valueAt(chunk, selection ? selection[i] : i);
    return result;
}

/** Rough size in memory, for the storage budget. Strings are taken as one byte per character plus their header. */
export function chunkBytes(chunk: IColumnChunk): number {
    if (chunk.kind === 'number') return chunk.values.byteLength + (chunk.nulls?.byteLength ?? 0);
    const list = chunk.kind === 'dict' ? chunk.dict : chunk.values;
    let bytes = chunk.kind === 'dict' ? chunk.codes.byteLength : 0;
    for (let i = 0; i < list.length; i++) bytes += valueBytes(list[i]);
    return bytes;
}

function valueBytes(value: any): number {
    if (typeof value === 'string') return 24 + value.length;
    return value !== null && typeof value === 'object' ? nestedBytes(value) : 12;
}

function nestedBytes(cell: object): number {
    let bytes = 0;
    // A cell may contain itself.
    const seen = new Set<object>([cell]);
    for (const value of seen) {
        const isArray = Array.isArray(value);
        const members = isArray ? value : Object.values(value);
        bytes += isArray ? 64 : 64 + 32 * members.length;
        for (const member of members) {
            if (member !== null && typeof member === 'object') seen.add(member);
            else bytes += valueBytes(member);
        }
    }
    return bytes;
}

/** Buffers that can be moved to another thread instead of copied. */
export function chunkBuffers(chunk: IColumnChunk): ArrayBuffer[] {
    if (chunk.kind === 'raw') return [];
    if (chunk.kind === 'dict') return [chunk.codes.buffer as ArrayBuffer];
    return chunk.nulls ? [chunk.values.buffer as ArrayBuffer, chunk.nulls.buffer as ArrayBuffer] : [chunk.values.buffer as ArrayBuffer];
}
