import { FileReader } from '@kanaries/web-data-loader';
import { openFileDataset } from '../../computation/engine';
import type { IDataSourceProvider, IRow } from '../../interfaces';
import type { CommonStore } from '../../store/commonStore';
import { LARGE_FILE_SIZE, openInColumns } from '../largeFile';
import { dropBlankTail } from '../utils';
import { jsonReader } from './utils';

export interface ILoadFileOptions {
    format: 'csv' | 'json' | 'parquet';
    encoding: string;
    signal: AbortSignal;
    /** Called for large files with the share read so far, 0 to 1. */
    onProgress: (done: number) => void;
}

export const goesToColumns = (file: File, provider: IDataSourceProvider) => file.size >= LARGE_FILE_SIZE && Boolean(provider.addDataset);

const datasetName = (file: File) => file.name.replace(/\.(csv|tsv|txt|json|parquet)$/i, '');

async function readRows(file: File, { format, encoding }: ILoadFileOptions): Promise<IRow[]> {
    const data: unknown =
        format === 'json'
            ? await jsonReader(file)
            : format === 'parquet'
            ? (await FileReader.parquetReader({
                  file,
              }))
            : dropBlankTail(
                  (await FileReader.csvReader({
                      file,
                      config: { type: 'reservoirSampling', size: Infinity },
                      onLoading: () => {},
                      encoding,
                  })) as IRow[],
              );
    if (!Array.isArray(data) || data.length === 0) {
        throw new Error('empty data');
    }
    return data;
}

/** Reads a file and puts it into the store for preview. Once the signal is aborted the store is left alone. */
export async function loadFileInto(store: CommonStore, file: File, options: ILoadFileOptions): Promise<void> {
    const { signal } = options;
    const dataset = goesToColumns(file, store.provider) ? await openInColumns(() => openFileDataset(file, options)) : null;
    if (dataset) {
        if (signal.aborted) {
            dataset.dispose();
        } else {
            store.updateTempDataset(dataset, datasetName(file));
        }
        return;
    }
    if (signal.aborted) return;
    const rows = await readRows(file, options);
    if (signal.aborted) return;
    store.updateTempDS(rows);
    if (store.tmpDSRawFields.length === 0) {
        throw new Error('no fields');
    }
    store.updateTempName(datasetName(file));
}