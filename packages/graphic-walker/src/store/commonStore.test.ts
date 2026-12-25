import type { IDataSourceProvider, IMutField, IRow } from '../interfaces';
import { fakeDataset, testMeta, testRows } from '../../tests/fakeDataset';
import { CommonStore } from './commonStore';

const newStore = () => {
    const added: { data: IRow[]; meta: IMutField[] }[] = [];
    const provider = {
        addDataSource: async (data: IRow[], meta: IMutField[]) => {
            added.push({ data, meta });
            return 'id';
        },
    } as unknown as IDataSourceProvider;
    return { store: new CommonStore(provider, () => {}, {}), added };
};
const column = (store: CommonStore, fid = 'gwc_0') => store.tmpDataSource.map((row) => row[fid]);
const field = (store: CommonStore, fid = 'gwc_0') => store.tmpDSRawFields.find((f) => f.fid === fid)!;

test('changing the type in the preview reads the values again, back and forth', () => {
    const { store } = newStore();
    store.updateTempDS([{ v: '1,200' }, { v: 'x' }, { v: '' }]);
    expect(column(store)).toEqual(['1,200', 'x', '']);

    store.updateTempDatasetMetas('gwc_0', { semanticType: 'quantitative' });
    expect(column(store)).toEqual([1200, null, null]);
    expect(field(store)).toMatchObject({ semanticType: 'quantitative', analyticType: 'measure' });
    expect(store.tmpDSNotices.gwc_0).toMatchObject([{ type: 'unreadable', invalid: 1, total: 2 }]);

    store.updateTempDatasetMetas('gwc_0', { semanticType: 'nominal' });
    expect(column(store)).toEqual(['1,200', 'x', '']);
    expect(field(store)).toMatchObject({ semanticType: 'nominal', analyticType: 'dimension' });
    expect(store.tmpDSNotices.gwc_0).toEqual([]);
    expect(store.tmpDSReads).toEqual({ gwc_0: 2 });
});

test('other fields are left alone, and the table sees new data', () => {
    const { store } = newStore();
    store.updateTempDS([{ a: '1', b: '02' }]);
    const before = store.tmpDataSource;
    store.updateTempDatasetMetas('gwc_1', { semanticType: 'quantitative' });
    expect(store.tmpDataSource).not.toBe(before);
    expect(store.tmpDataSource).toEqual([{ gwc_0: 1, gwc_1: 2 }]);
});

test('a change to temporal sets the time zone of the field, and a change away from it removes it', () => {
    const { store } = newStore();
    store.updateTempDS([{ year: '2019' }]);
    store.updateTempDatasetMetas('gwc_0', { semanticType: 'temporal' });
    expect(column(store)).toEqual(['2019-01-01']);
    expect(field(store).offset).toBe(new Date().getTimezoneOffset());
    store.updateTempDatasetMetas('gwc_0', { semanticType: 'ordinal' });
    expect(column(store)).toEqual([2019]);
    expect(field(store).offset).toBeUndefined();
});

test('the order of day and month can be switched', () => {
    const { store } = newStore();
    store.updateTempDS([{ d: '01/02/2024' }]);
    expect(column(store)).toEqual(['2024-01-02']);
    store.readTempField('gwc_0', { semanticType: 'temporal', dateOrder: 'dmy' });
    expect(column(store)).toEqual(['2024-02-01']);
    expect(store.tmpDSNotices.gwc_0).toMatchObject([{ type: 'ambiguous_date', order: 'dmy' }]);

    // and is remembered, whether the same type is picked again or another one in between
    store.updateTempDatasetMetas('gwc_0', { semanticType: 'temporal' });
    expect(column(store)).toEqual(['2024-02-01']);
    store.updateTempDatasetMetas('gwc_0', { semanticType: 'nominal' });
    store.updateTempDatasetMetas('gwc_0', { semanticType: 'temporal' });
    expect(column(store)).toEqual(['2024-02-01']);
});

test('demo data keeps its given types, with values that fit them', () => {
    const { store } = newStore();
    const dataSource = [{ age: '22', cls: '3' }, { age: '', cls: '1' }];
    store.updateTempSTDDS({
        name: 'demo',
        dataSource,
        rawFields: [
            { fid: 'age', name: 'Age', semanticType: 'quantitative', analyticType: 'dimension' },
            { fid: 'cls', name: 'Class', semanticType: 'ordinal', analyticType: 'dimension' },
        ],
    });
    expect(store.tmpDataSource).toEqual([{ age: 22, cls: 3 }, { age: null, cls: 1 }]);
    expect(field(store, 'age')).toMatchObject({ semanticType: 'quantitative', analyticType: 'dimension' });
    expect(dataSource[0].age).toBe('22');
});

test('the raw rows are let go once the data is used or dismissed', async () => {
    const { store, added } = newStore();
    store.updateTempDS([{ d: '01/02/2024' }]);
    store.commitTempDS();
    expect(added[0].data).toEqual([{ gwc_0: '2024-01-02' }]);
    expect(store.tmpDSNotices).toEqual({});
    expect((store as unknown as { tmpRawRows: IRow[] }).tmpRawRows).toEqual([]);
});

const fakeProvider = (methods: Partial<IDataSourceProvider> = {}) =>
    ({ addDataSource: jest.fn(async () => 'rows-id'), addDataset: jest.fn(async () => 'dataset-id'), ...methods }) as unknown as IDataSourceProvider;

function setup(provider = fakeProvider()) {
    const onCommit = jest.fn();
    const store = new CommonStore(provider, onCommit, {});
    store.startDSBuildingTask();
    return { store, provider, onCommit };
}

describe('CommonStore with a dataset in columns', () => {
    test('shows the size, the fields and the name of the dataset, and keeps the object itself', () => {
        const { store } = setup();
        const dataset = fakeDataset();
        store.updateTempDataset(dataset, 'sales');
        expect(store.tmpDataset).toBe(dataset);
        expect(store.tmpRowCount).toBe(3);
        expect(store.tmpDSRawFields).toEqual(testMeta);
        expect(store.tmpDSName).toBe('sales');
    });

    test('commit hands the dataset over with the edited fields and does not free it', async () => {
        const { store, provider, onCommit } = setup();
        const dataset = fakeDataset();
        store.updateTempDataset(dataset, 'sales');
        store.updateTempDatasetMetas('gwc_1', { semanticType: 'ordinal' });
        await store.commitTempDS();
        expect(provider.addDataset).toHaveBeenCalledWith(dataset, [testMeta[0], { ...testMeta[1], semanticType: 'ordinal' }], 'sales');
        expect((provider.addDataset as jest.Mock).mock.calls[0][0]).toBe(dataset);
        expect((provider.addDataset as jest.Mock).mock.contexts[0]).toBe(provider);
        expect(provider.addDataSource).not.toHaveBeenCalled();
        expect(onCommit).toHaveBeenCalledWith('dataset-id');
        expect(store.showDSPanel).toBe(false);
        expect(testMeta[1].semanticType).toBe('quantitative');

        store.startDSBuildingTask();
        store.releaseTempDataset();
        expect(dataset.dispose).not.toHaveBeenCalled();
    });

    test('a rejected commit frees the dataset and keeps the message until the next attempt', async () => {
        const { store, onCommit } = setup(fakeProvider({ addDataset: async () => Promise.reject(new Error('no space')) }));
        const dataset = fakeDataset();
        store.updateTempDataset(dataset, 'sales');
        await store.commitTempDS();
        expect(dataset.dispose).toHaveBeenCalledTimes(1);
        expect(onCommit).not.toHaveBeenCalled();
        expect(store.commitError).toBe('no space');
        store.startDSBuildingTask();
        expect(store.commitError).toBeNull();
    });

    test('a rejected commit of rows is reported too', async () => {
        const { store } = setup(fakeProvider({ addDataSource: async () => Promise.reject(new Error('read only')) }));
        store.updateTempDS(testRows(2));
        await store.commitTempDS();
        expect(store.commitError).toBe('read only');
    });

    test.each([
        ['going back', (store: CommonStore) => store.initTempDS()],
        ['closing the dialog', (store: CommonStore) => store.setShowDSPanel(false)],
        ['unmounting or changing the provider', (store: CommonStore) => store.releaseTempDataset()],
        ['a second large file', (store: CommonStore) => store.updateTempDataset(fakeDataset(), 'second')],
        ['a small file', (store: CommonStore) => store.updateTempDS(testRows(2))],
        ['a sample dataset', (store: CommonStore) => store.updateTempSTDDS({ dataSource: testRows(2), rawFields: testMeta, name: 'sample' })],
    ])('%s frees the dataset once', (_, leave) => {
        const { store } = setup();
        const dataset = fakeDataset();
        store.updateTempDataset(dataset, 'sales');
        leave(store);
        expect(store.tmpDataset).not.toBe(dataset);
        store.releaseTempDataset();
        expect(dataset.dispose).toHaveBeenCalledTimes(1);
    });

    test('the store can be used again after a release, as when an effect is run twice', () => {
        const { store } = setup();
        store.releaseTempDataset();
        store.updateTempDataset(fakeDataset(), 'sales');
        expect(store.tmpRowCount).toBe(3);
    });
});

describe('CommonStore while a file is being read', () => {
    test.each([
        ['cancelling', (store: CommonStore) => store.cancelLoading()],
        ['going back', (store: CommonStore) => store.initTempDS()],
        ['closing the dialog', (store: CommonStore) => store.setShowDSPanel(false)],
        ['unmounting or changing the provider', (store: CommonStore) => store.releaseTempDataset()],
        ['a second file', (store: CommonStore) => store.startLoading()],
    ])('%s aborts it', (_, leave) => {
        const { store } = setup();
        const signal = store.startLoading();
        expect(signal.aborted).toBe(false);
        leave(store);
        expect(signal.aborted).toBe(true);
    });

    test('a file that has been read is not aborted later on', async () => {
        const { store } = setup();
        const signal = store.startLoading();
        store.updateTempDataset(fakeDataset(), 'sales');
        await store.commitTempDS();
        expect(signal.aborted).toBe(false);
    });
});

describe('changing the type of a field of a large file', () => {
    const choose = (store: CommonStore) => store.updateTempDatasetMetas('gwc_0', { semanticType: 'temporal' });
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

    function open() {
        const { store, provider } = setup();
        const next = fakeDataset(testRows(3), [{ ...testMeta[0], semanticType: 'temporal', offset: 0 }, testMeta[1]]);
        const notice = { type: 'ambiguous_date' as const, order: 'mdy' as const, sample: '01/02/2024' };
        const dataset = Object.assign(fakeDataset(), { readAs: jest.fn(async () => Object.assign(next, { notices: { gwc_0: [notice] } })) });
        store.updateTempDataset(dataset, 'sales');
        return { store, provider, dataset, next, notice };
    }

    test('reads the file again and keeps what was changed about other fields', async () => {
        const { store, dataset, next, notice } = open();
        store.updateTempDatasetMetas('gwc_1', { analyticType: 'dimension' });
        choose(store);
        expect(store.tmpRereading).toEqual({ fid: 'gwc_0', done: 0 });
        expect(store.tmpDataset).toBe(dataset);
        await settled();
        expect(store.tmpRereading).toBeNull();
        expect(store.tmpDataset).toBe(next);
        expect(dataset.dispose).toHaveBeenCalledTimes(1);
        expect(store.tmpDSRawFields).toMatchObject([{ semanticType: 'temporal', offset: 0 }, { analyticType: 'dimension' }]);
        expect(store.tmpDSNotices.gwc_0).toEqual([notice]);
        expect(store.tmpDSReads).toEqual({ gwc_0: 1 });
        expect(testMeta[0].semanticType).toBe('nominal');
    });

    test.each([
        ['cancelling', (store: CommonStore) => store.cancelLoading(), 'keeps'],
        ['closing the dialog', (store: CommonStore) => store.setShowDSPanel(false), 'frees'],
    ])('%s frees the dataset that arrives late', async (_, leave, old) => {
        const { store, dataset, next } = open();
        choose(store);
        leave(store);
        await settled();
        expect(next.dispose).toHaveBeenCalledTimes(1);
        expect(store.tmpRereading).toBeNull();
        expect(store.tmpDataset).toBe(old === 'keeps' ? dataset : null);
        if (old === 'keeps') expect(field(store).semanticType).toBe('nominal');
    });

    test('a file that cannot be read any more leaves everything as it was', async () => {
        const { store, dataset } = open();
        dataset.readAs.mockRejectedValue(new Error('the file has changed'));
        choose(store);
        await settled();
        expect(store.tmpReadError).toBe('the file has changed');
        expect(store.tmpDataset).toBe(dataset);
        expect(field(store).semanticType).toBe('nominal');
        expect(dataset.dispose).not.toHaveBeenCalled();
    });

    test('a dataset that is not read from text only changes the type', () => {
        const { store } = setup();
        store.updateTempDataset(fakeDataset(), 'sales');
        choose(store);
        expect(field(store).semanticType).toBe('temporal');
    });
});
