import { getComputation } from '../computation/clientComputation';
import { openGWFile } from '../computation/engine';
import { textLengthOf } from '../computation/engine/files';
import { LARGE_FILE_SIZE, openInColumns } from '../dataSource/largeFile';
import { IColumnarDataset, IDataQueryPayload, IDataSourceEventType, IDataSourceListener, IDataSourceProvider, IRow } from '../interfaces';
import { DataStore, isColumnar } from '../store/dataStore';
import { isLargeTable } from '../utils/largeRows';
import { exportFile, readBatches } from './exportFile';
import { createListenerRegistry } from './listeners';

async function readAllRows(dataset: IColumnarDataset): Promise<IRow[]> {
    const rows: IRow[] = [];
    for await (const batch of readBatches(dataset)) {
        for (const row of batch) rows.push(row);
    }
    return rows;
}

/** Whether a dataset may be copied to the page as rows: it needs few cells, and little text in them. */
async function fitsInRows(dataset: IColumnarDataset): Promise<boolean> {
    if (textLengthOf(dataset) >= LARGE_FILE_SIZE) return false;
    const [firstRow] = await dataset.readRows(0, 1);
    return !isLargeTable(dataset.rowCount, firstRow);
}

/**
 * Replaces what is in the store by a large file. Only the large datasets of the file stay in columns, the others become rows as in any file.
 * Gives the datasets that were replaced, or null if the file has to be read the usual way.
 */
async function importLargeFile(store: DataStore, file: File): Promise<IColumnarDataset[] | null> {
    const opened = await openInColumns(() => openGWFile(file));
    if (!opened) return null;
    const { info, datasets } = opened;
    try {
        const columnar: (IColumnarDataset | undefined)[] = [];
        for (const [i, dataset] of datasets.entries()) {
            if (await fitsInRows(dataset)) {
                info.datasets[i].data = await readAllRows(dataset);
                dataset.dispose();
            } else {
                columnar[i] = dataset;
            }
        }
        return store.importData(info, columnar);
    } catch (error) {
        datasets.forEach((dataset) => dataset.dispose());
        throw error;
    }
}

export interface IMemoryDataSourceProvider extends IDataSourceProvider {
    /**
     * The content of the provider as text, to be passed to `createMemoryProvider`. It leaves out the rows of large datasets, those kept in
     * columns, and has only their fields and charts. `onExportFile()` contains everything.
     */
    exportData(): string;
    /** Frees the datasets kept in columns, which can no longer be queried. Call it when the provider is no longer used. */
    dispose(): void;
}

export function createMemoryProvider(initData?: string | null): IMemoryDataSourceProvider {
    const store = new DataStore({ deferRenderer: true });
    const listeners = createListenerRegistry<IDataSourceListener>();
    /** Datasets the console has already been told about. */
    const reportedOmissions = new Set<string>();
    const runningQueries = new WeakMap<IColumnarDataset, Set<Promise<IRow[]>>>();

    const queryDataset = (dataset: IColumnarDataset, query: IDataQueryPayload) => {
        const running = runningQueries.get(dataset) ?? new Set();
        runningQueries.set(dataset, running);
        const result = dataset.computation(query);
        const forget = () => running.delete(result);
        running.add(result);
        result.then(forget, forget);
        return result;
    };

    /** Lets the running queries end first: an editor that has just moved on would show an error for each one that fails. */
    const disposeWhenIdle = async (dataset: IColumnarDataset) => {
        await Promise.allSettled(runningQueries.get(dataset) ?? []);
        dataset.dispose();
    };

    initData && store.importData(JSON.parse(initData));

    const addDataSource: IDataSourceProvider['addDataSource'] = async (data, meta, name) => {
        const id = store.addDataSource({
            data,
            fields: meta,
            name,
        });
        listeners.emit(IDataSourceEventType.updateList, '');
        return id;
    };

    return {
        async getDataSourceList() {
            return store.dataSources.map((x) => ({
                id: x.id,
                name: x.name,
            }));
        },
        addDataSource,
        async addDataset(dataset, meta, name) {
            // A host may build its provider from this one with an `addDataSource` of its own, which then has to get large files too.
            if (this.addDataSource !== addDataSource) {
                const id = await this.addDataSource(await readAllRows(dataset), meta, name);
                dataset.dispose();
                return id;
            }
            const id = store.addDataset({ dataset, fields: meta, name });
            listeners.emit(IDataSourceEventType.updateList, '');
            return id;
        },
        async getMeta(datasetId) {
            const dataSet = store.dataSources.find((x) => x.id === datasetId);
            if (!dataSet) {
                throw new Error('cannot find dataset');
            }
            const metaId = dataSet.metaId;
            const meta = store.metaDict[metaId];
            if (!meta) {
                throw new Error('cannot find meta');
            }
            return meta;
        },
        async setMeta(datasetId, meta) {
            const dataSet = store.dataSources.find((x) => x.id === datasetId);
            if (!dataSet) {
                throw new Error('cannot find dataset');
            }
            const metaId = dataSet.metaId;
            store.metaDict[metaId] = meta;
            listeners.emit(IDataSourceEventType.updateMeta, dataSet.id);
        },
        async getSpecs(datasetId) {
            const dataSet = store.dataSources.find((x) => x.id === datasetId);
            if (!dataSet) {
                throw new Error('cannot find dataset');
            }
            const metaId = dataSet.metaId;
            const specs = store.ensureSpecs(metaId);
            if (!specs) {
                throw new Error('cannot find specs');
            }
            return JSON.stringify(specs);
        },
        async saveSpecs(datasetId, value) {
            const dataSet = store.dataSources.find((x) => x.id === datasetId);
            if (!dataSet) {
                throw new Error('cannot find dataset');
            }
            const metaId = dataSet.metaId;
            store.visDict[metaId] = JSON.parse(value);
            listeners.emit(IDataSourceEventType.updateSpec, dataSet.id);
        },
        async queryData(query, datasetIds) {
            // TODO: add support for querying multi datasource
            const dataSet = store.dataSources.find((x) => x.id === datasetIds[0]);
            if (!dataSet) {
                throw new Error('cannot find dataset');
            }
            return isColumnar(dataSet) ? queryDataset(dataSet.dataset, query) : getComputation(dataSet.data)(query);
        },
        async onExportFile() {
            return exportFile(store);
        },
        async onImportFile(file) {
            const replaced = (file.size >= LARGE_FILE_SIZE && (await importLargeFile(store, file))) || store.importData(JSON.parse(await file.text()));
            listeners.emit(IDataSourceEventType.updateList, '');
            replaced.forEach(disposeWhenIdle);
        },
        registerCallback(cb) {
            return listeners.add(cb);
        },
        exportData() {
            const omitted = store.dataSources.filter(isColumnar).filter((x) => !reportedOmissions.has(x.id));
            if (omitted.length > 0) {
                omitted.forEach((x) => reportedOmissions.add(x.id));
                console.warn(`Not part of the exported data because of their size: ${omitted.map((x) => x.name).join(', ')}. Use onExportFile to export them.`);
            }
            return JSON.stringify(store.exportData());
        },
        dispose() {
            store.dataSources.filter(isColumnar).forEach(({ dataset }) => disposeWhenIdle(dataset));
        },
    };
}
