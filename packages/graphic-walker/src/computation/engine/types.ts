import type { IMutField } from '../../interfaces';
import type { IColumnNotice } from '../../lib/inferColumn';
import type { IColumnChunk } from './column';

/** A table as the executor sees it: columns cut into runs of `chunkRows` rows (the last run may be shorter). */
export interface IChunkSource {
    /** In the order the keys of a row object would have. */
    readonly columns: readonly string[];
    readonly rowCount: number;
    readonly chunkRows: number;
    /** The returned chunk is shared: callers must not change it. */
    read(column: string, chunk: number): Promise<IColumnChunk>;
}

/** A query result, column by column. `rowCount` is explicit because a result may have rows but no columns. */
export interface IQueryResult {
    rowCount: number;
    columns: { name: string; data: IColumnChunk }[];
}

/** Where ingest puts the chunks of one table. */
export interface IChunkSink {
    /** Settles once the storage can take more, so awaiting it is what keeps ingest within the memory budget. Overwrites. */
    put(column: string, chunk: number, data: IColumnChunk): Promise<void>;
    get(column: string, chunk: number): Promise<IColumnChunk>;
    /** Forgets everything stored so far. */
    clear(): void;
    /** Share of the input read so far, 0 to 1. */
    progress(done: number): void;
    /** Throws when the caller no longer wants the table. Call it once per chunk. */
    checkAborted(): void;
}

export interface IIngestedTable {
    columns: string[];
    rowCount: number;
    chunkRows: number;
    /** Characters of source text that the rows were read from, give or take a few. */
    textLength: number;
    meta: IMutField[];
    /** What the user should know about a column, by fid. Only tables whose types were inferred have them. */
    notices?: Record<string, IColumnNotice[]>;
}
