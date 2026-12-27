import { getGroupKey } from '../../lib/op/aggregate';
import { chunkLength, valueAt } from './column';
import type { Frame } from './queryFrame';
import { grown, ownValueAt, type IVector } from './queryVector';

/** Well below the 16.7 million entries at which a Map gives up. */
const MAX_MAP_SIZE = 2 ** 23;

/** Numbers distinct keys from 0 in the order they are added, any number of them. */
export class KeyIndex<K> {
    private readonly maps = [new Map<K, number>()];
    size = 0;

    get(key: K): number | undefined {
        for (const map of this.maps) {
            const id = map.get(key);
            if (id !== undefined) return id;
        }
        return undefined;
    }

    add(key: K): number {
        if (this.maps[this.maps.length - 1].size >= MAX_MAP_SIZE) this.maps.push(new Map());
        this.maps[this.maps.length - 1].set(key, this.size);
        return this.size++;
    }
}

type ICodes = Uint8Array | Uint16Array | Uint32Array | Float64Array;

/** Small numbers in place of values: rows with the same code hold the same value, or the same combination of values. */
interface ICoded {
    codes: ICodes;
    /** All codes are below this. */
    size: number;
}

/** A lookup by array is much faster than one by Map, as long as the array stays small. */
const MAX_TABLE_SIZE = 2 ** 18;

/** Renumbers the codes without gaps in the order they appear, and tells in which row each one appears first. */
function compact({ codes, size }: ICoded): { codes: Uint32Array; firstRows: number[] } {
    const firstRows: number[] = [];
    const result = new Uint32Array(codes.length);
    if (size <= MAX_TABLE_SIZE) {
        const table = new Int32Array(size).fill(-1);
        for (let i = 0; i < codes.length; i++) {
            const code = codes[i];
            if (table[code] < 0) table[code] = firstRows.push(i) - 1;
            result[i] = table[code];
        }
        return { codes: result, firstRows };
    }
    const table = new Map<number, number>();
    for (let i = 0; i < codes.length; i++) {
        let id = table.get(codes[i]);
        if (id === undefined) table.set(codes[i], (id = firstRows.push(i) - 1));
        result[i] = id;
    }
    return { codes: result, firstRows };
}

function codesOf(vector: IVector): ICoded | null {
    if (vector.kind === 'dict') return { codes: vector.codes, size: vector.dict.length };
    if (vector.kind === 'raw') return null;
    const codes = new Uint32Array(vector.values.length);
    const index = new Map<any, number>();
    for (let i = 0; i < codes.length; i++) {
        const value = valueAt(vector, i);
        let code = index.get(value);
        if (code === undefined) index.set(value, (code = index.size));
        codes[i] = code;
    }
    return { codes, size: index.size };
}

function combine(a: ICoded, b: ICoded): ICoded {
    const size = a.size * b.size;
    const codes = size > 2 ** 32 ? new Float64Array(a.codes.length) : new Uint32Array(a.codes.length);
    for (let i = 0; i < codes.length; i++) codes[i] = a.codes[i] * b.size + b.codes[i];
    return { codes, size };
}

/** The distinct combinations of values within one frame. */
export interface ICombos {
    /** Which combination each row has, or null if each row counts as one of its own. */
    codes: Uint32Array | null;
    count: number;
    firstRow(combo: number): number;
}

export function combosOf(vectors: readonly IVector[], length: number): ICombos {
    let coded: ICoded = { codes: new Uint8Array(length), size: 1 };
    for (const vector of vectors) {
        const next = codesOf(vector);
        // A raw vector is one that was not worth a dictionary, so nearly every row differs anyway.
        if (!next) return { codes: null, count: length, firstRow: (combo) => combo };
        if (coded.size * next.size > MAX_TABLE_SIZE) {
            const { codes, firstRows } = compact(coded);
            coded = { codes, size: firstRows.length };
        }
        coded = combine(coded, next);
    }
    const { codes, firstRows } = compact(coded);
    return { codes, count: firstRows.length, firstRow: (combo) => firstRows[combo] };
}

export const NO_GROUP = 0xffffffff;

/** The groups found so far, numbered in the order they appear. */
export class GroupTable {
    private readonly index = new KeyIndex<string>();
    /** For each group-by column the value of each group, taken from its first row. */
    readonly keys: any[][];
    /** Position in the table of the first row of each group. */
    readonly firstRowIds: number[] = [];
    rowCounts = new Float64Array(0);

    /** Rows that would start a group beyond `maxGroups` belong to `NO_GROUP`. */
    constructor(
        readonly groupBy: readonly string[],
        private readonly maxGroups = Infinity,
    ) {
        this.keys = groupBy.map(() => []);
    }

    get size(): number {
        return this.firstRowIds.length;
    }

    async assign(frame: Frame): Promise<{ groups: Uint32Array; createdBy: number[] }> {
        const vectors = await frame.columns(this.groupBy);
        const combos = combosOf(vectors, frame.length);
        const createdBy: number[] = [];
        const groupOf = new Uint32Array(combos.count);
        for (let combo = 0; combo < combos.count; combo++) {
            const row = combos.firstRow(combo);
            const key = getGroupKey(vectors.map((vector) => valueAt(vector, row)));
            let group = this.index.get(key);
            if (group === undefined) {
                group = this.size < this.maxGroups ? this.create(key, vectors, row, frame) : NO_GROUP;
                if (group !== NO_GROUP) createdBy.push(row);
            }
            groupOf[combo] = group;
        }
        const { codes } = combos;
        const groups = codes ? new Uint32Array(frame.length) : groupOf;
        for (let i = 0; codes && i < groups.length; i++) groups[i] = groupOf[codes[i]];
        return { groups, createdBy };
    }

    count(groups: Uint32Array) {
        this.rowCounts = grown(this.rowCounts, this.size);
        const { rowCounts } = this;
        for (let i = 0; i < groups.length; i++) rowCounts[groups[i]]++;
    }

    private create(key: string, vectors: readonly IVector[], row: number, frame: Frame): number {
        vectors.forEach((vector, i) => this.keys[i].push(ownValueAt(vector, row)));
        this.firstRowIds.push(frame.rowId(row));
        return this.index.add(key);
    }
}

function hashText(text: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    return (hash ^ (hash >>> 15)) >>> 0;
}

/** The keys of all groups with rows in the frame. */
export async function groupKeysIn(frame: Frame, groupBy: readonly string[]): Promise<{ combos: ICombos; keys: string[] }> {
    const vectors = await frame.columns(groupBy);
    const combos = combosOf(vectors, frame.length);
    const keys: string[] = [];
    for (let combo = 0; combo < combos.count; combo++) keys.push(getGroupKey(vectors.map((vector) => valueAt(vector, combos.firstRow(combo)))));
    return { combos, keys };
}

const PARTS = 256;

/**
 * Splits the groups of a table into batches of about `batchSize`. Rows of one group always share a batch,
 * so the batches can be worked on one after another and only one of them has to fit in memory.
 */
export class GroupBatches {
    /** For each chunk the part of each row that reaches the group-by. */
    private readonly parts: Uint8Array[] = [];
    private readonly sample = new Set<string>();

    constructor(private readonly batchSize: number) {}

    async add(frame: Frame, groupBy: readonly string[]) {
        const { combos, keys } = await groupKeysIn(frame, groupBy);
        const partOf = Uint8Array.from(keys, (key) => hashText(key) % PARTS);
        keys.forEach((key, combo) => {
            if (partOf[combo] === 0) this.sample.add(key);
        });
        const { codes } = combos;
        const parts = codes ? new Uint8Array(codes.length) : partOf;
        for (let i = 0; codes && i < parts.length; i++) parts[i] = partOf[codes[i]];
        this.parts[frame.chunk] = parts;
    }

    get count(): number {
        const groups = this.sample.size * PARTS;
        return Math.min(PARTS, Math.max(2, Math.ceil(groups / this.batchSize)));
    }

    rowsOf(batch: number, frame: Frame): Uint32Array {
        const parts = this.parts[frame.chunk];
        const { count } = this;
        const rows = new Uint32Array(parts.length);
        let size = 0;
        for (let i = 0; i < parts.length; i++) {
            if (parts[i] % count === batch) rows[size++] = i;
        }
        return rows.subarray(0, size);
    }
}
