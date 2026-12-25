import type { IColumnarDataset, IDataQueryPayload } from '../../interfaces';
import { DatasetClosedError, type EngineClient, type IEngineSource, type ILoadSource } from './client';
import { gwTableName, type IFileFormat } from './protocol';
import type { IColumnChoices } from './tableBuilder';
import type { IIngestedTable } from './types';

/** A result becomes rows on the main thread. More cells than this would freeze the page. */
const MAX_RESULT_CELLS = 5_000_000;

export interface IOpenFileOptions {
    /** Called with the share of the file read so far, from 0 to 1. */
    onProgress?: (done: number) => void;
    /** Stops the reading. The returned promise then rejects with the reason of the signal. */
    signal?: AbortSignal;
}

export interface IFileDatasetOptions extends IOpenFileOptions {
    format: IFileFormat;
    /** Encoding of a CSV file, UTF-8 by default. */
    encoding?: string;
}

/** What the functions of a dataset have in common. The dataset is in use for as long as one of them is, or a query. */
interface IDatasetHandle {
    source: IEngineSource;
    table: string;
    load: ILoadSource;
}

/** Closes datasets that nobody can use any more, for owners that do not dispose them. */
const unused =
    typeof FinalizationRegistry === 'function'
        ? new FinalizationRegistry<{ client: EngineClient; source: IEngineSource; table: string }>(({ client, source, table }) =>
              client.closeTable(source, table),
          )
        : null;

const textLengths = new WeakMap<IColumnarDataset, number>();

/** Length of the text a dataset was read from, which tells what its rows would cost. 0 for a dataset made elsewhere. */
export function textLengthOf(dataset: IColumnarDataset): number {
    return textLengths.get(dataset) ?? 0;
}

function createDataset(client: EngineClient, handle: IDatasetHandle, { rowCount, meta, notices, textLength }: IIngestedTable): IColumnarDataset {
    const { source, table } = handle;
    const query = async (payload: IDataQueryPayload, maxResultCells?: number) => {
        if (!source.tables.has(table)) throw new DatasetClosedError();
        // Reached through the handle, so that a waiting query keeps the dataset in use.
        const load: ILoadSource = (connection) => handle.load(connection);
        return client.query({ source, table, load, payload, limits: { maxResultCells } });
    };
    unused?.register(handle, { client, source, table });
    const dataset: IColumnarDataset = {
        rowCount,
        meta,
        notices,
        computation: (payload) => query(payload, MAX_RESULT_CELLS),
        readRows: async (offset, limit) => (limit > 0 ? query({ workflow: [], offset, limit }) : []),
        dispose: () => client.closeTable(source, table),
    };
    textLengths.set(dataset, textLength);
    return dataset;
}

/**
 * Reads a CSV or JSON file into the engine. The file is kept, to read it again if the engine has to be restarted or the user wants other types.
 * `choices` has the types that the user has chosen.
 */
export async function openFile(client: EngineClient, file: File | Blob, options: IFileDatasetOptions, choices?: IColumnChoices): Promise<IColumnarDataset> {
    const { format, encoding, onProgress, signal } = options;
    const source = client.createSource(false);
    let ingested!: IIngestedTable;
    const load: ILoadSource = async (connection) => {
        ingested = await connection.request<'openFile'>({ type: 'openFile', table: source.id, file, format, encoding, choices }, { onProgress });
    };
    await client.open(source, load, signal);
    const dataset = createDataset(client, { source, table: source.id, load }, ingested);
    const readAs: IColumnarDataset['readAs'] = (more, readOptions) => openFile(client, file, { format, encoding, ...readOptions }, { ...choices, ...more });
    return Object.assign(dataset, { readAs });
}

/** Reads a file exported by Graphic Walker. `info` is its content without the rows, `datasets` has one entry for each of `info.datasets`. */
export async function openExportedFile(
    client: EngineClient,
    file: File | Blob,
    { onProgress, signal }: IOpenFileOptions = {},
): Promise<{ info: any; datasets: IColumnarDataset[] }> {
    const source = client.createSource(false);
    let opened: { info: any; tables: IIngestedTable[] } | undefined;
    const load: ILoadSource = async (connection) => {
        const answer = await connection.request<'openGWFile'>({ type: 'openGWFile', table: source.id, file }, { onProgress });
        const names = answer.tables.map((_, index) => gwTableName(source.id, index));
        if (opened) {
            // Read again after a restart: some of the datasets may be closed by now.
            names.filter((name) => !source.tables.has(name)).forEach((name) => connection.release(name));
            return;
        }
        opened = answer;
        if (source.tables.delete(source.id)) names.forEach((name) => source.tables.add(name));
    };
    await client.open(source, load, signal);
    const { info, tables } = opened!;
    return { info, datasets: tables.map((table, index) => createDataset(client, { source, table: gwTableName(source.id, index), load }, table)) };
}
