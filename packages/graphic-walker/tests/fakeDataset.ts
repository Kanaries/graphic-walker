import type { IColumnarDataset, IMutField, IRow } from '../src/interfaces';

export const testMeta: IMutField[] = [
    { fid: 'gwc_0', name: 'City', analyticType: 'dimension', semanticType: 'nominal' },
    { fid: 'gwc_1', name: 'Sales', analyticType: 'measure', semanticType: 'quantitative' },
];

export const testRows = (count: number): IRow[] => Array.from({ length: count }, (_, i) => ({ gwc_0: `c "${i}"`, gwc_1: i }));

export interface IFakeDataset extends IColumnarDataset {
    computation: jest.Mock;
    readRows: jest.Mock;
    dispose: jest.Mock;
    readAs?: jest.Mock;
}

/** Behaves like a dataset of the engine, which refuses to work once it was disposed. */
export function fakeDataset(rows = testRows(3), meta = testMeta): IFakeDataset {
    let isOpen = true;
    const ifOpen = <T>(value: T): T => {
        if (!isOpen) throw new Error('disposed');
        return value;
    };
    return {
        rowCount: rows.length,
        meta,
        computation: jest.fn(async () => ifOpen(rows)),
        readRows: jest.fn(async (offset: number, limit: number) => ifOpen(rows.slice(offset, offset + limit))),
        dispose: jest.fn(() => {
            isOpen = false;
        }),
    };
}
