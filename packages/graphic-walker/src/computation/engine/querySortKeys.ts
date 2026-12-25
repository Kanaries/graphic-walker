import { compareMulti, compareValues, isMissing, type ISortDirection } from '../../lib/sort';
import { chunkLength, valueAt } from './column';
import { numbersOf, type IVector } from './queryVector';

type ICompareRows = (a: number, b: number) => number;

/** The numbers 0 to `length` - 1 in sorted order. Equal ones keep their order. */
export function stableOrder(length: number, compare: ICompareRows): Uint32Array {
    let order = new Uint32Array(length);
    for (let i = 0; i < length; i++) order[i] = i;
    let target = new Uint32Array(length);
    for (let width = 1; width < length; width *= 2) {
        for (let from = 0; from < length; from += 2 * width) {
            merge(order, target, from, Math.min(from + width, length), Math.min(from + 2 * width, length), compare);
        }
        [order, target] = [target, order];
    }
    return order;
}

function merge(source: Uint32Array, target: Uint32Array, from: number, middle: number, to: number, compare: ICompareRows) {
    let left = from;
    let right = middle;
    if (middle === to || !(compare(source[middle - 1], source[middle]) > 0)) {
        target.set(source.subarray(from, to), from);
        return;
    }
    for (let i = from; i < to; i++) {
        const takeRight = right < to && (left === middle || compare(source[left], source[right]) > 0);
        target[i] = takeRight ? source[right++] : source[left++];
    }
}

const NUMBERS = 1;
const TEXT = 2;

/**
 * Tells which kinds of values a sort column has seen. Numbers compare by value and everything else as text,
 * so a column with both has no order that holds between any three values: the result depends on which pairs get compared.
 * Missing values are of neither kind.
 */
export class KindCheck {
    private readonly kinds: number[];

    constructor(columnCount: number) {
        this.kinds = new Array(columnCount).fill(0);
    }

    add(vectors: readonly IVector[]) {
        vectors.forEach((vector, i) => {
            if (this.kinds[i] !== (NUMBERS | TEXT)) this.kinds[i] |= kindsIn(vector);
        });
    }

    get hasOrder(): boolean {
        return !this.kinds.includes(NUMBERS | TEXT);
    }
}

function kindsIn(vector: IVector): number {
    if (vector.kind === 'number') return vector.values.some((value, i) => !vector.nulls?.[i] && !isMissing(value)) ? NUMBERS : 0;
    const values = vector.kind === 'dict' ? vector.dict : vector.values;
    let kinds = 0;
    for (const value of values) {
        if (!isMissing(value)) kinds |= typeof value === 'number' ? NUMBERS : TEXT;
    }
    return kinds;
}

/** Sorts rows whose keys are given piece by piece, one array of key columns per piece. Returns the positions of the rows in sorted order. */
export function sortPieces(pieces: readonly (readonly IVector[])[], keyCount: number, direction: ISortDirection): Uint32Array {
    const length = pieces.reduce((sum, vectors) => sum + chunkLength(vectors[0]), 0);
    const kinds = new KindCheck(keyCount);
    pieces.forEach((vectors) => kinds.add(vectors));
    const keys = Array.from({ length: keyCount }, (_, i) => pieces.map((vectors) => vectors[i]));
    if (!kinds.hasOrder) return sortLikeRows(keys.map(valuesOf), length, direction);
    const ranks = keys.map((vectors) => toRanks(vectors, length, direction));
    if (ranks.length === 1) return stableOrder(length, compareBy(ranks[0]));
    const comparers = ranks.map(compareBy);
    return stableOrder(length, (a, b) => {
        for (const compare of comparers) {
            const result = compare(a, b);
            if (result !== 0) return result;
        }
        return 0;
    });
}

const valuesOf = (vectors: readonly IVector[]): any[] =>
    vectors.flatMap((vector) => Array.from({ length: chunkLength(vector) }, (_, row) => valueAt(vector, row)));

/** Compares the same pairs of rows as sorting an array of rows does, which decides the result where there is no real order. */
function sortLikeRows(keys: readonly any[][], length: number, direction: ISortDirection): Uint32Array {
    const rows = Array.from({ length }, (_, row) => ({ row, key: keys.map((values) => values[row]) }));
    rows.sort((a, b) => compareMulti(a.key, b.key, direction));
    return Uint32Array.from(rows, ({ row }) => row);
}

/** Rows with smaller numbers come first, whichever way the sort goes. */
interface IRanks {
    values: Float64Array;
    /** Marks the rows that come after all others. Left out when there are none. */
    missing?: Uint8Array;
}

const compareBy = ({ values, missing }: IRanks): ICompareRows =>
    missing
        ? (a, b) => missing[a] - missing[b] || (values[a] < values[b] ? -1 : values[a] > values[b] ? 1 : 0)
        : (a, b) => (values[a] < values[b] ? -1 : values[a] > values[b] ? 1 : 0);

function toRanks(vectors: readonly IVector[], length: number, direction: ISortDirection): IRanks {
    const numbers = vectors.map(numbersOf);
    if (!numbers.every((part) => part !== null)) return textRanks(vectors, length, direction);
    const values = new Float64Array(length);
    let missing: Uint8Array | undefined;
    let at = 0;
    for (const part of numbers) {
        for (let i = 0; i < part!.values.length; i++, at++) {
            const value = part!.values[i];
            if (part!.nulls?.[i] || Number.isNaN(value)) (missing ??= new Uint8Array(length))[at] = 1;
            else values[at] = direction * value;
        }
    }
    return { values, missing };
}

/** Sorts what the dictionaries hold instead of the rows, then gives each row the place of its text. */
function textRanks(vectors: readonly IVector[], length: number, direction: ISortDirection): IRanks {
    const entries: any[] = [];
    const entryOf = new Uint32Array(length);
    let at = 0;
    for (const vector of vectors) {
        const base = entries.length;
        const rows = chunkLength(vector);
        const isDict = vector.kind === 'dict';
        const count = isDict ? vector.dict.length : rows;
        for (let i = 0; i < count; i++) entries.push(isDict ? vector.dict[i] : valueAt(vector, i));
        for (let i = 0; i < rows; i++) entryOf[at++] = base + (isDict ? vector.codes[i] : i);
    }
    const places = new Uint32Array(entries.length);
    const order = stableOrder(entries.length, (a, b) => compareValues(entries[a], entries[b], direction));
    for (let i = 1; i < order.length; i++) {
        const isNew = compareValues(entries[order[i - 1]], entries[order[i]], direction) !== 0;
        places[order[i]] = places[order[i - 1]] + Number(isNew);
    }
    return { values: Float64Array.from(entryOf, (entry) => places[entry]) };
}
