import { textLengthOf } from '../computation/engine/files';
import { type IColumnarDataset, type IRow, IStoInfoV2SchemaUrl } from '../interfaces';
import { type DataStore, type IStoredColumnarDataset, isColumnar } from '../store/dataStore';

const BATCH_CELLS = 500_000;
const BATCH_CHARS = 32 * 1024 * 1024;

/** Reads a dataset in runs of rows small enough to be turned into text one at a time. */
export async function* readBatches(dataset: IColumnarDataset): AsyncGenerator<IRow[]> {
    const rowsOfCells = BATCH_CELLS / Math.max(1, dataset.meta.length);
    const rowsOfChars = (BATCH_CHARS * dataset.rowCount) / Math.max(1, textLengthOf(dataset));
    const batchRows = Math.max(1, Math.floor(Math.min(rowsOfCells, rowsOfChars)));
    for (let offset = 0; offset < dataset.rowCount; offset += batchRows) {
        yield await dataset.readRows(offset, Math.min(batchRows, dataset.rowCount - offset));
    }
}

/** The rows as the inner text of a JSON array. Rows much longer than the others may not fit in one string together. */
function rowTexts(rows: IRow[]): string[] {
    try {
        return [JSON.stringify(rows).slice(1, -1)];
    } catch (error) {
        if (!(error instanceof RangeError) || rows.length === 1) throw error;
        const middle = rows.length >> 1;
        return [...rowTexts(rows.slice(0, middle)), ',', ...rowTexts(rows.slice(middle))];
    }
}

async function columnarDatasetParts({ dataset, id, metaId, name }: IStoredColumnarDataset): Promise<Blob[]> {
    const parts = [new Blob(['{"data":['])];
    for await (const rows of readBatches(dataset)) {
        const separator = parts.length > 1 ? ',' : '';
        // A Blob for every batch: the browser may keep it on disk, while a string would stay in memory until the end.
        parts.push(new Blob([separator, ...rowTexts(rows)]));
    }
    // The rest of the object, without its opening brace.
    parts.push(new Blob(['],', JSON.stringify({ id, metaId, name }).slice(1)]));
    return parts;
}

/** The same file `JSON.stringify` would give if all datasets were rows, which may be too long for a string. */
export async function exportFile(store: DataStore): Promise<Blob> {
    const dicts = `"metaDict":${JSON.stringify(store.metaDict)},"specDict":${JSON.stringify(store.visDict)}`;
    const parts: BlobPart[] = [`{"$schema":${JSON.stringify(IStoInfoV2SchemaUrl)},"datasets":[`];
    for (const [i, stored] of [...store.dataSources].entries()) {
        if (i > 0) parts.push(',');
        parts.push(...(isColumnar(stored) ? await columnarDatasetParts(stored) : [JSON.stringify(stored)]));
    }
    parts.push(`],${dicts}}`);
    return new Blob(parts, { type: 'text/plain' });
}
