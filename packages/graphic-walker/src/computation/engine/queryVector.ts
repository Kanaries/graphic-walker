import { chunkLength, decodeColumn, encodeColumn, IS_NULL, IS_UNDEFINED, valueAt, type IColumnChunk, type INumberChunk } from './column';

/**
 * The values of one column for the rows at hand. `fresh` says that an object in it stands for a new object in every row,
 * as when each row gets its own bin interval: rows share it here only to save work, so it must not be counted as one value.
 */
export type IVector = IColumnChunk & { fresh?: boolean };

export function constantVector(value: any, length: number): IVector {
    if (typeof value === 'number') return { kind: 'number', values: new Float64Array(length).fill(value) };
    return { kind: 'dict', dict: [value], codes: new Uint8Array(length) };
}

function pick<T extends Float64Array | Uint8Array | Uint16Array>(from: T, to: T, rows: Uint32Array): T {
    for (let i = 0; i < rows.length; i++) to[i] = from[rows[i]];
    return to;
}

/** The vector at the given rows, in the order they are given. */
export function gather(vector: IVector, rows: Uint32Array): IVector {
    const { length } = rows;
    if (vector.kind === 'number') {
        const { values, nulls } = vector;
        return { kind: 'number', values: pick(values, new Float64Array(length), rows), nulls: nulls && pick(nulls, new Uint8Array(length), rows) };
    }
    if (vector.kind === 'dict') {
        const { dict, codes, fresh } = vector;
        return { kind: 'dict', dict, codes: pick(codes, codes instanceof Uint8Array ? new Uint8Array(length) : new Uint16Array(length), rows), fresh };
    }
    const picked = new Array(length);
    for (let i = 0; i < length; i++) picked[i] = vector.values[rows[i]];
    return { kind: 'raw', values: picked, fresh: vector.fresh };
}

const ownCopy = (value: any) => (Array.isArray(value) ? value.slice() : value);

/** The value of a row as the row itself would hold it: a fresh object is copied. */
export function ownValueAt(vector: IVector, row: number): any {
    const value = valueAt(vector, row);
    return vector.fresh ? ownCopy(value) : value;
}

export function ownValues(vector: IVector): any[] {
    const length = chunkLength(vector);
    const values = new Array(length);
    for (let i = 0; i < length; i++) values[i] = ownValueAt(vector, i);
    return values;
}

/** Applies a function of a single value to all rows, calling it once per distinct value where the vector makes that cheap or `memoize` asks for it. */
export async function mapVector(vector: IVector, compute: (values: any[]) => any[] | Promise<any[]>, memoize: boolean): Promise<IVector> {
    const { fresh } = vector;
    const distinct = vector.kind === 'dict' ? usedEntries(vector) : memoize ? distinctValues(vector) : null;
    if (distinct) return { kind: 'dict', dict: await compute(distinct.dict), codes: distinct.codes, fresh };
    return { ...encodeColumn(await compute(ownValues(vector))), fresh };
}

type ICoded = { dict: any[]; codes: Uint8Array | Uint16Array };

/** After a filter a dictionary may hold values that no row has any more. */
function usedEntries({ dict, codes }: ICoded): ICoded {
    const newCodes = new Int32Array(dict.length).fill(-1);
    const used: any[] = [];
    const mapped = codes.slice();
    for (let i = 0; i < codes.length; i++) {
        const code = codes[i];
        if (newCodes[code] < 0) newCodes[code] = used.push(dict[code]) - 1;
        mapped[i] = newCodes[code];
    }
    return { dict: used, codes: mapped };
}

function distinctValues(vector: IVector): ICoded | null {
    const length = chunkLength(vector);
    if (length > 65536) return null;
    const index = new Map<any, number>();
    const codes = new Uint16Array(length);
    for (let i = 0; i < length; i++) {
        const value = valueAt(vector, i);
        let code = index.get(value);
        if (code === undefined) index.set(value, (code = index.size));
        codes[i] = code;
    }
    return { dict: Array.from(index.keys()), codes };
}

export interface INumbers {
    /** 0 for `null` and NaN for `undefined`, which is what arithmetic makes of them. */
    values: Float64Array;
    /** Not 0 where the row holds `null` or `undefined`, as in a number chunk. */
    nulls?: Uint8Array;
}

/** The vector as plain numbers, or null if it holds anything besides numbers, `null` and `undefined`. */
export function numbersOf(vector: IVector): INumbers | null {
    const chunk = numberChunkOf(vector);
    if (!chunk?.nulls) return chunk;
    const { nulls } = chunk;
    const values = chunk.values.slice();
    for (let i = 0; i < values.length; i++) {
        if (nulls[i] === IS_UNDEFINED) values[i] = NaN;
    }
    return { values, nulls };
}

const fitsNumberChunk = (value: any) => typeof value === 'number' || value === null || value === undefined;

function numberChunkOf(vector: IVector): INumberChunk | null {
    if (vector.kind === 'number') return vector;
    const content = vector.kind === 'dict' ? vector.dict : vector.values;
    if (!content.every(fitsNumberChunk)) return null;
    const length = chunkLength(vector);
    const values = new Float64Array(length);
    let nulls: Uint8Array | undefined;
    for (let i = 0; i < length; i++) {
        const value = valueAt(vector, i);
        if (typeof value === 'number') values[i] = value;
        else (nulls ??= new Uint8Array(length))[i] = value === null ? IS_NULL : IS_UNDEFINED;
    }
    return { kind: 'number', values, nulls };
}

/** A copy of a typed array with room for at least `length` items, or the array itself if it has the room. */
export function grown<T extends Float64Array | Uint32Array | Uint8Array>(array: T, length: number): T {
    if (length <= array.length) return array;
    const larger = new (array.constructor as new (length: number) => T)(Math.max(length, array.length * 2, 64));
    larger.set(array as any);
    return larger;
}

/** Collects a column piece by piece. Numbers stay in typed arrays; the first other value turns the column into an array of values. */
export class ColumnWriter {
    private numbers = new Float64Array(0);
    private nulls: Uint8Array | null = null;
    private boxed: any[] | null = null;

    /** Writes the vector to consecutive rows from `at` on. */
    append(vector: IVector, at: number) {
        const length = chunkLength(vector);
        const chunk = this.reserve(vector, at + length);
        if (chunk) {
            this.numbers.set(chunk.values, at);
            if (chunk.nulls) this.marks().set(chunk.nulls, at);
        } else {
            for (let i = 0; i < length; i++) this.boxed![at + i] = valueAt(vector, i);
        }
    }

    /** Writes the vector to the given rows of a column that will have `total` rows. */
    scatter(vector: IVector, rows: Uint32Array, total: number) {
        const chunk = this.reserve(vector, total);
        if (chunk) {
            for (let i = 0; i < rows.length; i++) this.numbers[rows[i]] = chunk.values[i];
            const marks = chunk.nulls && this.marks();
            for (let i = 0; marks && i < rows.length; i++) marks[rows[i]] = chunk.nulls![i];
        } else {
            for (let i = 0; i < rows.length; i++) this.boxed![rows[i]] = valueAt(vector, i);
        }
    }

    finish(length: number): IColumnChunk {
        if (this.boxed) return encodeColumn(this.boxed.slice(0, length));
        const nulls = this.nulls && grown(this.nulls, length).slice(0, length);
        return { kind: 'number', values: this.numbers.slice(0, length), nulls: nulls ?? undefined };
    }

    /** Makes room for `length` rows. Returns the vector as numbers if the column takes numbers, or null once it takes any value. */
    private reserve(vector: IVector, length: number): INumberChunk | null {
        const chunk = this.boxed ? null : numberChunkOf(vector);
        if (chunk) {
            this.numbers = grown(this.numbers, length);
            return chunk;
        }
        this.boxed ??= decodeColumn({ kind: 'number', values: this.numbers, nulls: this.nulls ? this.marks() : undefined });
        while (this.boxed.length < length) this.boxed.push(undefined);
        return null;
    }

    private marks(): Uint8Array {
        return (this.nulls = grown(this.nulls ?? new Uint8Array(0), this.numbers.length));
    }
}

export function toColumn(values: any[]): IColumnChunk {
    return numberChunkOf({ kind: 'raw', values }) ?? encodeColumn(values);
}
