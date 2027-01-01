import { IDataSourceEventType, IStoInfoV2SchemaUrl, type IDataQueryPayload, type IDataSourceProvider } from '../interfaces';
import { EngineClient, EngineUnavailableError } from '../computation/engine/client';
import { openExportedFile } from '../computation/engine/files';
import { fakeDataset, testMeta, testRows } from '../../tests/fakeDataset';
import { InProcessWorker } from '../../tests/inProcessWorker';
import { LARGE_FILE_SIZE } from '../dataSource/largeFile';
import { CommonStore } from '../store/commonStore';
import { exportFullRaw, fromFields, importFull, newChart } from '../models/visSpecHistory';
import { initVisualConfig } from '../utils/save';
import { createListenerRegistry } from './listeners';
import { createLocalStorageProvider } from './localStorage';
import { createMemoryProvider } from './memory';

const mockOpenGWFile = jest.fn();
jest.mock('../computation/engine', () => ({ openGWFile: (...args: unknown[]) => mockOpenGWFile(...args) }));
jest.mock('../computation/clientComputation', () => ({ getComputation: (rows: unknown) => async () => rows }));

const query: IDataQueryPayload = { workflow: [] };
const jsonFile = (content: unknown) => new File([typeof content === 'string' ? content : JSON.stringify(content)], 'export.json');
const largeFile = (content: unknown) => Object.defineProperty(jsonFile(content), 'size', { value: LARGE_FILE_SIZE });
const nextTask = () => new Promise((resolve) => setTimeout(resolve));
const otherMeta = testMeta.map((field) => ({ ...field, name: `${field.name} 2` }));

describe('memory data source provider listeners', () => {
    test('a disposed listener is not called again', () => {
        const listeners = createListenerRegistry<(event: number) => void>();
        const callback = jest.fn();
        const dispose = listeners.add(callback);

        listeners.emit(1);
        dispose();
        listeners.emit(2);

        expect(callback).toHaveBeenCalledTimes(1);
    });
});

describe('memory provider renderer choices', () => {
    test('an unopened chart still inherits from its host after a notebook or file export', async () => {
        const provider = createMemoryProvider();
        const fresh = await provider.addDataSource([], testMeta, 'Fresh');
        const edited = await provider.addDataSource([], otherMeta, 'Edited');
        const saved = JSON.stringify([exportFullRaw(fromFields(otherMeta, 'Explicit native'))]);
        await provider.saveSpecs(edited, saved);
        for (const exported of [provider.exportData(), await (await provider.onExportFile!()).text()]) {
            const restored = createMemoryProvider(exported);
            const [raw] = JSON.parse(await restored.getSpecs(fresh));
            expect(importFull(raw, { renderer: 'vega-lite' }).now.layout.renderer).toBe('vega-lite');
            expect(importFull(raw).now.layout.renderer).toBe('native');
            expect(await restored.getSpecs(edited)).toEqual(saved);
        }
    });

    test('a legacy dataset with no charts opens with its own placeholder, including after sharing its fields', async () => {
        const provider = createMemoryProvider();
        await provider.onImportFile!(jsonFile({
            datasets: [
                { id: 'a', name: 'First', rawFields: testMeta, dsId: 'first' },
                { id: 'b', name: 'Second', rawFields: otherMeta, dsId: 'second' },
            ],
            dataSources: [{ id: 'first', data: [] }, { id: 'second', data: [] }],
            specList: [{ visId: 'legacy', encodings: newChart(otherMeta, 'Old').encodings, config: initVisualConfig() }],
        }));
        const first = JSON.parse(await provider.getSpecs('first'));
        const second = JSON.parse(await provider.getSpecs('second'));
        expect(first).toHaveLength(1);
        expect(second).toHaveLength(1);
        const placeholder = importFull(first[0], { renderer: 'vega-lite' }).now;
        expect(placeholder.name).toBe('Chart 1');
        expect(placeholder.layout.renderer).toBe('vega-lite');
        expect(placeholder.encodings.dimensions[0].name).toBe(testMeta[0].name);
        expect(importFull(second[0]).now.visId).toBe('legacy');
        const shared = await provider.addDataSource([], testMeta, 'Third');
        expect(JSON.parse(await provider.getSpecs(shared))).toEqual(first);
    });

    test('a reordered CSV cannot overwrite positional ids or reuse a legacy chart from another column', async () => {
        const fields = (names: string[]) => names.map((name, i) => ({
            name, fid: 'gwc_' + i, semanticType: 'nominal' as const, analyticType: 'dimension' as const,
        }));
        const cityFirst = fields(['City', 'Region']), regionFirst = fields(['Region', 'City']);
        const provider = createMemoryProvider(JSON.stringify({
            datasets: [{ id: 'a', name: 'Cities', rawFields: cityFirst, dsId: 'old' }],
            dataSources: [{ id: 'old', data: [] }],
            specList: [{ visId: 'legacy', encodings: newChart(cityFirst, 'Old').encodings, config: initVisualConfig() }],
        }));
        const added = await provider.addDataSource([], regionFirst, 'Regions');
        expect(await provider.getMeta('old')).toEqual(cityFirst);
        expect(await provider.getMeta(added)).toEqual(regionFirst);
        expect(importFull(JSON.parse(await provider.getSpecs('old'))[0]).now.visId).toBe('legacy');
        expect(importFull(JSON.parse(await provider.getSpecs(added))[0]).now.visId).not.toBe('legacy');
        const same = await provider.addDataSource([], [...cityFirst].reverse(), 'Same ids');
        expect(await provider.getSpecs(same)).toEqual(await provider.getSpecs('old'));
    });

    test('v2 empty chart lists are initialized when opened or shared with a new dataset', async () => {
        const original = createMemoryProvider();
        const id = await original.addDataSource([], testMeta, 'First');
        await original.saveSpecs(id, '[]');
        const saved = original.exportData();
        const opened = createMemoryProvider(saved);
        expect(JSON.parse(await opened.getSpecs(id))).toHaveLength(1);
        const shared = createMemoryProvider(saved);
        const other = await shared.addDataSource([], testMeta, 'Second');
        const specs = JSON.parse(await shared.getSpecs(other));
        expect(specs).toHaveLength(1);
        expect(JSON.parse(specs[0]).base.layout).not.toHaveProperty('renderer');
        expect(JSON.parse(await shared.getSpecs(id))).toEqual(specs);
    });

    test('legacy notebooks preserve the chart and implicit choice for every dataset', async () => {
        const metas = [testMeta, otherMeta];
        const provider = createMemoryProvider(JSON.stringify({
            datasets: metas.map((rawFields, i) => ({ id: 'meta' + i, name: 'Table ' + i, rawFields, dsId: 'rows' + i })),
            dataSources: metas.map((_, i) => ({ id: 'rows' + i, data: [] })),
            specList: metas.map((fields, i) => ({ visId: 'old' + i, encodings: newChart(fields, 'Old').encodings, config: initVisualConfig() })),
        }));
        const restored = createMemoryProvider(provider.exportData());
        for (const i of [0, 1]) {
            const specs = JSON.parse(await restored.getSpecs('rows' + i));
            expect(specs).toHaveLength(1);
            expect(importFull(specs[0], { renderer: 'vega-lite' }).now).toMatchObject({ visId: 'old' + i, layout: { renderer: 'vega-lite' } });
        }
    });
});

describe('memory provider with datasets in columns', () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
        mockOpenGWFile.mockReset();
        warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => warn.mockRestore());

    test('lists, describes and queries a dataset without reading its rows', async () => {
        const provider = createMemoryProvider();
        const listener = jest.fn();
        provider.registerCallback(listener);
        const dataset = fakeDataset();
        const id = await provider.addDataset!(dataset, testMeta, 'sales');
        expect(listener).toHaveBeenCalledWith(IDataSourceEventType.updateList, '');
        expect(await provider.getDataSourceList()).toEqual([{ id, name: 'sales' }]);
        expect(await provider.getMeta(id)).toEqual(testMeta);
        const specs = JSON.parse(await provider.getSpecs(id));
        expect(specs).toHaveLength(1);
        expect(JSON.parse(specs[0]).base.layout).not.toHaveProperty('renderer');
        expect(await provider.queryData(query, [id])).toEqual(testRows(3));
        expect(dataset.computation).toHaveBeenCalledWith(query);
        expect(dataset.readRows).not.toHaveBeenCalled();
    });

    test('takes a dataset committed in the dialog', async () => {
        const provider = createMemoryProvider();
        const store = new CommonStore(provider, () => {}, {});
        const dataset = fakeDataset();
        store.updateTempDataset(dataset, 'sales');
        await store.commitTempDS();
        expect(await provider.getDataSourceList()).toHaveLength(1);
        expect(dataset.readRows).not.toHaveBeenCalled();
        expect(dataset.dispose).not.toHaveBeenCalled();
    });

    test('exports the file that rows would give, reading them in batches', async () => {
        const rows = testRows(600_000);
        const dataset = fakeDataset(rows);
        const provider = createMemoryProvider();
        const rowsId = await provider.addDataSource(testRows(2), testMeta, 'small');
        const id = await provider.addDataset!(dataset, otherMeta, 'large "one"');
        const emptyId = await provider.addDataset!(fakeDataset([]), otherMeta, 'empty');

        const exported = JSON.parse(await (await provider.onExportFile!()).text());
        expect(dataset.readRows.mock.calls).toEqual([
            [0, 250_000],
            [250_000, 250_000],
            [500_000, 100_000],
        ]);
        expect(exported.$schema).toBe(IStoInfoV2SchemaUrl);
        expect(exported.datasets.map((x) => [x.id, x.name, x.data.length])).toEqual([
            [rowsId, 'small', 2],
            [id, 'large "one"', 600_000],
            [emptyId, 'empty', 0],
        ]);
        expect(exported.datasets[1].data[599_999]).toEqual(rows[599_999]);
        expect(Object.values(exported.metaDict)).toEqual([testMeta, otherMeta]);
        expect(Object.keys(exported.specDict)).toEqual(Object.keys(exported.metaDict));
    });

    test('exports rows that are too long for one string together', async () => {
        const rows = testRows(1000);
        const provider = createMemoryProvider();
        await provider.addDataset!(fakeDataset(rows), testMeta, 'long');
        const { stringify } = JSON;
        const spy = jest.spyOn(JSON, 'stringify').mockImplementation((value: any, ...rest: any[]) => {
            if (Array.isArray(value) && value.length > 300) throw new RangeError('Invalid string length');
            return stringify(value, ...rest);
        });
        const file = await provider.onExportFile!().finally(() => spy.mockRestore());
        expect(JSON.parse(await file.text()).datasets[0].data).toEqual(rows);
    });

    test('an exported file can be imported again, and what it replaces is freed', async () => {
        const provider = createMemoryProvider();
        const replaced = fakeDataset();
        const id = await provider.addDataset!(replaced, testMeta, 'sales');
        const file = await (await provider.onExportFile!()).text();
        await provider.onImportFile!(jsonFile(file));
        expect(mockOpenGWFile).not.toHaveBeenCalled();
        await nextTask();
        expect(replaced.dispose).toHaveBeenCalledTimes(1);
        expect(await provider.getDataSourceList()).toEqual([{ id, name: 'sales' }]);
        expect(await provider.queryData(query, [id])).toEqual(testRows(3));
    });

    test('a large file is imported into columns', async () => {
        const provider = createMemoryProvider();
        await provider.addDataset!(fakeDataset(), testMeta, 'sales');
        const info = JSON.parse(await (await provider.onExportFile!()).text());
        const [{ id }] = info.datasets;
        info.datasets[0].data = [];
        const dataset = fakeDataset(testRows(100_000));
        mockOpenGWFile.mockResolvedValue({ info, datasets: [dataset] });
        await provider.onImportFile!(largeFile('not read'));
        expect(await provider.queryData(query, [id])).toHaveLength(100_000);
        expect(await provider.getMeta(id)).toEqual(testMeta);
        expect(dataset.dispose).not.toHaveBeenCalled();
    });

    test('small datasets of a large file become rows, so that exportData has them', async () => {
        const source = createMemoryProvider();
        const sizes = { first: 3, large: 100_000, none: 0, almost: 99_999 };
        for (const name of Object.keys(sizes)) await source.addDataSource([], name === 'large' ? otherMeta : testMeta, name);
        const datasets = Object.values(sizes).map((size) => fakeDataset(testRows(size)));
        mockOpenGWFile.mockResolvedValue({ info: JSON.parse(source.exportData()), datasets });
        const provider = createMemoryProvider();
        await provider.onImportFile!(largeFile('not read'));

        const list = await provider.getDataSourceList();
        expect(list.map((x) => x.name)).toEqual(Object.keys(sizes));
        for (const [i, size] of Object.values(sizes).entries()) expect(await provider.queryData(query, [list[i].id])).toEqual(testRows(size));
        expect(datasets.map((x) => x.dispose.mock.calls.length)).toEqual([1, 0, 1, 1]);
        const exported = JSON.parse(provider.exportData());
        expect(exported.datasets.map((x) => [x.name, x.data.length])).toEqual([['first', 3], ['none', 0], ['almost', 99_999]]);
    });

    test('few rows with long texts stay in columns', async () => {
        const source = createMemoryProvider();
        const longRows = Array.from({ length: 8 }, (_, i) => ({ gwc_0: `${i}`.repeat(LARGE_FILE_SIZE / 8), gwc_1: i }));
        await source.addDataSource(testRows(2), testMeta, 'short');
        await source.addDataSource(longRows, otherMeta, 'long');
        const client = new EngineClient({ createWorker: () => new InProcessWorker() as unknown as Worker });
        mockOpenGWFile.mockImplementation((file: File) => openExportedFile(client, file));
        const provider = createMemoryProvider();
        await provider.onImportFile!(new File([source.exportData()], 'export.json'));

        expect(JSON.parse(provider.exportData()).datasets.map((x) => [x.name, x.data])).toEqual([['short', testRows(2)]]);
        const [, long] = await provider.getDataSourceList();
        expect(long.name).toBe('long');
        expect((await provider.queryData(query, [long.id])).map((row) => row.gwc_0 === longRows[row.gwc_1].gwc_0)).toEqual(Array(8).fill(true));
        provider.dispose();
    });

    test('an import that fails while it reads rows back frees what it opened', async () => {
        const provider = createMemoryProvider();
        const id = await provider.addDataSource(testRows(2), testMeta, 'small');
        const datasets = [fakeDataset(testRows(100_000)), fakeDataset()];
        datasets[1].readRows.mockRejectedValue(new Error('The stored data is gone.'));
        mockOpenGWFile.mockResolvedValue({ info: { $schema: IStoInfoV2SchemaUrl, datasets: [{}, {}], metaDict: {}, specDict: {} }, datasets });
        await expect(provider.onImportFile!(largeFile('not read'))).rejects.toThrow('The stored data is gone.');
        for (const { dispose } of datasets) expect(dispose).toHaveBeenCalled();
        expect(await provider.getDataSourceList()).toEqual([{ id, name: 'small' }]);
    });

    test('a query that runs during an import ends before its dataset is freed', async () => {
        const provider = createMemoryProvider();
        const replaced = fakeDataset();
        const id = await provider.addDataset!(replaced, testMeta, 'sales');
        const file = await (await provider.onExportFile!()).text();
        let finish!: (rows: unknown[]) => void;
        replaced.computation.mockReturnValue(new Promise((resolve) => (finish = resolve)));
        const running = provider.queryData(query, [id]);
        await nextTask();

        await provider.onImportFile!(jsonFile(file));
        await nextTask();
        expect(replaced.dispose).not.toHaveBeenCalled();
        finish([]);
        await expect(running).resolves.toEqual([]);
        await nextTask();
        expect(replaced.dispose).toHaveBeenCalledTimes(1);
    });

    test('dispose frees the datasets, whose charts can still be saved', async () => {
        const provider = createMemoryProvider();
        const datasets = [fakeDataset(), fakeDataset()];
        const id = await provider.addDataset!(datasets[0], testMeta, 'one');
        await provider.addDataset!(datasets[1], otherMeta, 'two');
        const rowsId = await provider.addDataSource(testRows(2), testMeta, 'small');
        provider.dispose();
        await nextTask();
        for (const { dispose } of datasets) expect(dispose).toHaveBeenCalledTimes(1);
        await expect(provider.queryData(query, [id])).rejects.toThrow('disposed');
        await provider.saveSpecs(id, '["chart"]');
        expect(Object.values(JSON.parse(provider.exportData()).specDict)).toContainEqual(['chart']);
        expect(await provider.queryData(query, [rowsId])).toHaveLength(2);
    });

    test('a large file is read the usual way when the engine cannot run', async () => {
        const source = createMemoryProvider();
        await source.addDataSource(testRows(2), testMeta, 'small');
        mockOpenGWFile.mockRejectedValue(new EngineUnavailableError());
        const provider = createMemoryProvider();
        await provider.onImportFile!(largeFile(source.exportData()));
        expect(await provider.getDataSourceList()).toEqual([{ id: expect.any(String), name: 'small' }]);
    });

    test('a file that cannot be imported leaves everything as it was', async () => {
        const provider = createMemoryProvider();
        const kept = fakeDataset();
        const id = await provider.addDataset!(kept, testMeta, 'sales');
        const opened = fakeDataset();
        mockOpenGWFile.mockResolvedValue({ info: { $schema: IStoInfoV2SchemaUrl }, datasets: [opened] });
        await expect(provider.onImportFile!(largeFile('not read'))).rejects.toThrow();
        await expect(provider.onImportFile!(jsonFile('{"broken'))).rejects.toThrow();
        await expect(provider.onImportFile!(jsonFile([{ City: 'a' }]))).rejects.toThrow('This is not a file exported by Graphic Walker.');
        expect(opened.dispose).toHaveBeenCalledTimes(1);
        expect(kept.dispose).not.toHaveBeenCalled();
        expect(await provider.getMeta(id)).toEqual(testMeta);
        expect(await provider.queryData(query, [id])).toHaveLength(3);
    });

    test('exportData leaves out its rows but not its fields and charts, and says so once', async () => {
        const provider = createMemoryProvider();
        await provider.addDataSource(testRows(2), testMeta, 'small');
        const id = await provider.addDataset!(fakeDataset(), otherMeta, 'large');
        await provider.saveSpecs(id, '["chart"]');
        const saved = provider.exportData();
        const exported = JSON.parse(saved);
        expect(exported.datasets.map((x) => x.name)).toEqual(['small']);
        expect(Object.values(exported.metaDict)).toEqual([testMeta, otherMeta]);
        expect(Object.values(exported.specDict)).toEqual([expect.any(Array), ['chart']]);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain('large');

        const next = createMemoryProvider(saved);
        const loadedAgain = await next.addDataset!(fakeDataset(), otherMeta, 'large');
        expect(JSON.parse(await next.getSpecs(loadedAgain))).toEqual(['chart']);
    });
});

describe('a host with an addDataSource of its own', () => {
    test('gets the rows of large files too', async () => {
        const base = createMemoryProvider();
        const addDataSource = jest.fn<ReturnType<IDataSourceProvider['addDataSource']>, Parameters<IDataSourceProvider['addDataSource']>>(
            async () => 'host-id',
        );
        const provider: IDataSourceProvider = { ...base, addDataSource };
        const dataset = fakeDataset();
        const onCommit = jest.fn();
        const store = new CommonStore(provider, onCommit, {});
        store.updateTempDataset(dataset, 'sales');
        await store.commitTempDS();
        expect(addDataSource).toHaveBeenCalledWith(testRows(3), testMeta, 'sales');
        expect(onCommit).toHaveBeenCalledWith('host-id');
        expect(dataset.dispose).toHaveBeenCalledTimes(1);
        expect(await base.getDataSourceList()).toEqual([]);
    });
});

describe('localStorage provider', () => {
    let stored: Record<string, string>;
    let warn: jest.SpyInstance;
    beforeEach(() => {
        stored = {};
        const storage = { getItem: (key: string) => stored[key] ?? null, setItem: (key: string, value: string) => void (stored[key] = value) };
        Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
        warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => {
        warn.mockRestore();
        Reflect.deleteProperty(globalThis, 'localStorage');
    });

    test('keeps rows for the next visit and datasets in columns for this one', async () => {
        const provider = createLocalStorageProvider();
        const smallId = await provider.addDataSource(testRows(2), testMeta, 'small');
        const largeId = await provider.addDataset!(fakeDataset(), otherMeta, 'large');
        await provider.saveSpecs(largeId, '[]');
        expect(await provider.queryData(query, [largeId])).toHaveLength(3);

        const next = createLocalStorageProvider();
        expect(await next.getDataSourceList()).toEqual([{ id: smallId, name: 'small' }]);
        expect(await next.getMeta(smallId)).toEqual(testMeta);
        const file = JSON.parse(await (await provider.onExportFile!()).text());
        expect(file.datasets.map((x) => x.name)).toEqual(['small', 'large']);
    });

    test('data over the quota stays usable until the page is closed', async () => {
        localStorage.setItem = () => {
            throw new Error('QuotaExceededError');
        };
        const provider = createLocalStorageProvider();
        const id = await provider.addDataSource(testRows(2), testMeta, 'small');
        expect(await provider.queryData(query, [id])).toHaveLength(2);
        expect(warn).toHaveBeenCalled();
    });
});
