import { DEFAULT_SLICES } from './fileText';
import { JsonStream } from './json';
import { RowTable } from './tableBuilder';
import type { IChunkSink, IIngestedTable } from './types';

export { ingestCsv } from './csv';
export { ingestJson } from './json';

type IStoredRows = Omit<IIngestedTable, 'meta' | 'notices'>;

async function readRows(json: JsonStream, createSink: () => IChunkSink): Promise<IStoredRows | null> {
    let sink: IChunkSink | undefined;
    let table: RowTable | undefined;
    for await (const { records, chars } of json.batches()) {
        sink ??= createSink();
        sink.checkAborted();
        table ??= new RowTable(Object.keys(records[0]).length, sink);
        await table.append(records, chars);
        sink.progress(json.done);
    }
    return table ? table.finish() : null;
}

/**
 * Reads a file exported by Graphic Walker without holding its rows. `tables[i]` has the rows of `info.datasets[i]`, whose `data` is left as an
 * empty array; it is null if the dataset has no rows. Files of the first version keep their rows in `info.dataSources` and give no tables.
 * After an error, chunks may be left in the sinks created so far.
 */
export async function readGWFile(
    file: Blob,
    createSink: (index: number) => IChunkSink,
    slices = DEFAULT_SLICES,
): Promise<{ info: any; tables: (IIngestedTable | null)[] }> {
    const json = new JsonStream(file, slices);
    const info: any = {};
    let stored: (IStoredRows | null)[] = [];

    const readDataset = async () => {
        if ((await json.peek()) !== '{') return json.value();
        const index = stored.length;
        const dataset: any = {};
        for await (const key of json.keys()) {
            if (key === 'data' && (await json.peek()) === '[') {
                stored[index] = await readRows(json, () => createSink(index));
                dataset.data = [];
            } else {
                dataset[key] = await json.value();
            }
        }
        return dataset;
    };

    for await (const key of json.keys()) {
        if (key === 'datasets' && (await json.peek()) === '[') {
            info.datasets = [];
            stored = [];
            for await (const _ of json.elements()) {
                info.datasets.push(await readDataset());
                stored.length = info.datasets.length;
            }
        } else {
            info[key] = await json.value();
        }
    }
    await json.end();
    const tables = Array.from(stored, (rows, i) => (rows ? { ...rows, meta: info.metaDict?.[info.datasets[i].metaId] ?? [] } : null));
    return { info, tables };
}
