import type { IColumnarDataset, IComputationFunction, IRow } from '../../interfaces';
import { createEngineWorker } from '../../services';
import { EngineClient } from './client';
import { openExportedFile, openFile, type IFileDatasetOptions, type IOpenFileOptions } from './files';
import { createRowsEngine } from './rows';

export { DatasetClosedError, EngineUnavailableError } from './client';
export type { IFileDatasetOptions, IOpenFileOptions } from './files';
export { sweepOrphanedStorage } from './storage';

let client: EngineClient | undefined;
let rowsEngine: ReturnType<typeof createRowsEngine> | undefined;

const getClient = () => (client ??= new EngineClient({ createWorker: () => createEngineWorker() }));

/** Queries on rows of the page, computed in the engine worker. They reject with `EngineUnavailableError` when it does not start. */
export function createRowsComputation(rows: IRow[]): IComputationFunction {
    rowsEngine ??= createRowsEngine(getClient());
    return rowsEngine(rows);
}

/**
 * Reads a large CSV or JSON file into a dataset that is kept in columns outside the main thread, and partly on disk while the page is open.
 * Its queries refuse results of more than 5 million cells. Call `dispose` when the dataset is no longer needed:
 * queries that still wait, and later ones, then reject with a `DatasetClosedError`.
 */
export function openFileDataset(file: File | Blob, options: IFileDatasetOptions): Promise<IColumnarDataset> {
    return openFile(getClient(), file, options);
}

/** Reads a file exported by Graphic Walker without building its rows. `info` is the parsed file with the data of every dataset left out. */
export function openGWFile(file: File | Blob, options?: IOpenFileOptions): Promise<{ info: any; datasets: IColumnarDataset[] }> {
    return openExportedFile(getClient(), file, options);
}
