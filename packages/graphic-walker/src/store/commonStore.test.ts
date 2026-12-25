import type { IDataSourceProvider, IMutField, IRow } from '../interfaces';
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
