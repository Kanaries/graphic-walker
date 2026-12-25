import type { IColumnChunk } from './column';
import { constantVector, gather, type IVector } from './queryVector';
import type { IChunkSource } from './types';

/** Names of the columns that are still read later on, or null when all of them are. */
export type ILive = ReadonlySet<string> | null;

export const isLive = (live: ILive, column: string) => live === null || live.has(column);

/** The rows of one chunk that are still in the query, with their columns loaded as they are asked for. */
export class Frame {
    private readonly vectors = new Map<string, IVector>();

    /** `rows` are the rows of the chunk to keep, in the order to keep them; null stands for all of them. */
    constructor(
        private readonly source: IChunkSource,
        readonly chunk: number,
        private rows: Uint32Array | null,
        public length: number,
    ) {}

    async column(name: string): Promise<IVector> {
        const known = this.vectors.get(name);
        if (known) return known;
        const vector = await this.load(name);
        this.vectors.set(name, vector);
        return vector;
    }

    private async load(name: string): Promise<IVector> {
        if (!this.source.columns.includes(name)) return constantVector(undefined, this.length);
        const chunk = await this.source.read(name, this.chunk);
        return this.rows ? gather(chunk, this.rows) : chunk;
    }

    async columns(names: readonly string[]): Promise<IVector[]> {
        const vectors: IVector[] = [];
        for (const name of names) vectors.push(await this.column(name));
        return vectors;
    }

    set(name: string, vector: IVector) {
        this.vectors.set(name, vector);
    }

    /** Position of a row of the frame in the whole table. */
    rowId(row: number): number {
        return this.chunk * this.source.chunkRows + (this.rows ? this.rows[row] : row);
    }

    /** Keeps only the given rows of the frame, and of its loaded columns only the live ones. */
    select(rows: Uint32Array, live: ILive) {
        const { rows: before } = this;
        this.rows = before ? rows.map((row) => before[row]) : rows;
        this.length = rows.length;
        for (const [name, vector] of this.vectors) {
            if (isLive(live, name)) this.vectors.set(name, gather(vector, rows));
            else this.vectors.delete(name);
        }
    }
}

/** A filter or a transform that looks at one row at a time, once it is prepared. */
export interface IRowStep {
    reads: readonly string[];
    /** The column a transform writes. A filter has none. */
    as?: string;
    /** Runs even if nobody reads the result, because it may reject the query. */
    mayFail?: boolean;
    /** Work over all rows that reach the step, needed before it can run. Returns false if the step cannot be done row by row after all. */
    prepare?(scan: (needed: readonly string[], visit: IVisitor) => Promise<void>, source: IChunkSource): Promise<boolean>;
    run(frame: Frame, live: ILive): Promise<void>;
}

/** Return false to stop the scan. Frames without rows are not visited. */
export type IVisitor = (frame: Frame) => Promise<boolean | void> | boolean | void;

/** The columns that are read after each step, given those that are read at the end. */
export function liveAfterSteps(steps: readonly IRowStep[], needed: ILive): ILive[] {
    const result: ILive[] = new Array(steps.length);
    let live = needed;
    for (let i = steps.length - 1; i >= 0; i--) {
        const { as, reads, mayFail } = steps[i];
        result[i] = live;
        if (live === null || (as !== undefined && !live.has(as) && !mayFail)) continue;
        const before = new Set(live);
        if (as !== undefined) before.delete(as);
        reads.forEach((name) => before.add(name));
        live = before;
    }
    return result;
}

export interface IRowsQuery {
    source: IChunkSource;
    steps: readonly IRowStep[];
    onProgress?: () => void;
}

async function runSteps(frame: Frame, steps: readonly IRowStep[], liveAfter: readonly ILive[]): Promise<void> {
    for (let i = 0; i < steps.length && frame.length > 0; i++) {
        const { as, mayFail } = steps[i];
        if (as === undefined || mayFail || isLive(liveAfter[i], as)) await steps[i].run(frame, liveAfter[i]);
    }
}

/** Takes the table chunk by chunk through the steps. Only the columns needed by the steps and at the end are read. */
export async function scan({ source, steps, onProgress }: IRowsQuery, needed: ILive, visit: IVisitor, firstChunk = 0): Promise<void> {
    const { rowCount, chunkRows } = source;
    const liveAfter = liveAfterSteps(steps, needed);
    for (let chunk = firstChunk; chunk * chunkRows < rowCount; chunk++) {
        const frame = new Frame(source, chunk, null, Math.min(chunkRows, rowCount - chunk * chunkRows));
        await runSteps(frame, steps, liveAfter);
        onProgress?.();
        if (frame.length > 0 && (await visit(frame)) === false) return;
    }
}

/** Visits the given rows of the table. Row `i` of a frame is number `positions[i]` in `ids`. The rows must be known to pass the filters. */
export async function scanRows(
    { source, steps, onProgress }: IRowsQuery,
    ids: Uint32Array,
    needed: ILive,
    visit: (frame: Frame, positions: Uint32Array) => Promise<void>,
): Promise<void> {
    const { chunkRows } = source;
    const transforms = steps.filter((step) => step.as !== undefined);
    const liveAfter = liveAfterSteps(transforms, needed);
    const byChunk = new Map<number, number[]>();
    ids.forEach((id, position) => {
        const chunk = Math.floor(id / chunkRows);
        const positions = byChunk.get(chunk);
        if (positions) positions.push(position);
        else byChunk.set(chunk, [position]);
    });
    for (const [chunk, positions] of byChunk) {
        const rows = Uint32Array.from(positions, (position) => ids[position] - chunk * chunkRows);
        const frame = new Frame(source, chunk, rows, rows.length);
        await runSteps(frame, transforms, liveAfter);
        onProgress?.();
        await visit(frame, Uint32Array.from(positions));
    }
}

const MEMORY_CHUNK_ROWS = 65536;

function part(chunk: IColumnChunk, from: number, to: number): IColumnChunk {
    if (chunk.kind === 'number') return { kind: 'number', values: chunk.values.subarray(from, to), nulls: chunk.nulls?.subarray(from, to) };
    if (chunk.kind === 'dict') return { kind: 'dict', dict: chunk.dict, codes: chunk.codes.subarray(from, to) };
    return { kind: 'raw', values: chunk.values.slice(from, to) };
}

/** A table that exists only during a query, such as the groups of an aggregate. */
export function memorySource(columns: ReadonlyMap<string, IColumnChunk>, rowCount: number): IChunkSource {
    return {
        columns: Array.from(columns.keys()),
        rowCount,
        chunkRows: MEMORY_CHUNK_ROWS,
        async read(column, chunk) {
            return part(columns.get(column)!, chunk * MEMORY_CHUNK_ROWS, (chunk + 1) * MEMORY_CHUNK_ROWS);
        },
    };
}
