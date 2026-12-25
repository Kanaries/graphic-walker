import type { IDataSourceProvider } from '../interfaces';
import { fakeDataset, testMeta, testRows } from '../../tests/fakeDataset';
import { CommonStore } from './commonStore';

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
