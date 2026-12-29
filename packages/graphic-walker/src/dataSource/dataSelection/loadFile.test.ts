import { EngineUnavailableError } from '../../computation/engine/client';
import type { IDataSourceProvider } from '../../interfaces';
import { CommonStore } from '../../store/commonStore';
import { fakeDataset, testMeta } from '../../../tests/fakeDataset';
import { LARGE_FILE_SIZE } from '../largeFile';
import { loadFileInto, type ILoadFileOptions } from './loadFile';

const mockOpenFileDataset = jest.fn();
const mockCsvReader = jest.fn();
const mockParquetReader = jest.fn();
jest.mock('../../computation/engine', () => ({ openFileDataset: (...args: unknown[]) => mockOpenFileDataset(...args) }));
jest.mock('@kanaries/web-data-loader', () => ({ FileReader: { csvReader: (...args: unknown[]) => mockCsvReader(...args), parquetReader: (...args: unknown[]) => mockParquetReader(...args) } }));

const fileOf = (size: number, name = 'sales.csv') => ({ name, size }) as File;
const large = fileOf(LARGE_FILE_SIZE);

function setup(provider: Partial<IDataSourceProvider> = { addDataset: async () => 'id' }) {
    const store = new CommonStore(provider as IDataSourceProvider, () => {}, {});
    store.startDSBuildingTask();
    const options: ILoadFileOptions = { format: 'csv', encoding: 'gbk', signal: store.startLoading(), onProgress: jest.fn() };
    return { store, options };
}

describe('loadFileInto', () => {
    beforeEach(() => {
        mockOpenFileDataset.mockReset();
        mockCsvReader.mockReset().mockResolvedValue([{ City: 'a', Sales: '1' }]);
        mockParquetReader.mockReset().mockResolvedValue([{ City: 'a', Sales: '1' }]);
    });

    test('reads a large file into columns', async () => {
        const { store, options } = setup();
        const dataset = fakeDataset();
        mockOpenFileDataset.mockResolvedValue(dataset);
        await loadFileInto(store, large, options);
        expect(mockOpenFileDataset).toHaveBeenCalledWith(
            large,
            expect.objectContaining({ format: 'csv', encoding: 'gbk', signal: options.signal, onProgress: options.onProgress }),
        );
        expect(mockCsvReader).not.toHaveBeenCalled();
        expect(store.tmpDataset).toBe(dataset);
        expect(store.tmpDSName).toBe('sales');
        expect(store.tmpDSRawFields).toEqual(testMeta);
    });

    test.each([
        ['a smaller file', fileOf(LARGE_FILE_SIZE - 1), undefined],
        ['a provider that takes rows only', large, {}],
    ])('reads rows for %s', async (_, file, provider) => {
        const { store, options } = setup(provider);
        await loadFileInto(store, file, options);
        expect(mockOpenFileDataset).not.toHaveBeenCalled();
        expect(store.tmpDataset).toBeNull();
        expect(store.tmpDataSource).toEqual([{ gwc_0: 'a', gwc_1: 1 }]);
        expect(store.tmpDSName).toBe('sales');
    });

    test('reads rows when the engine cannot run', async () => {
        const { store, options } = setup();
        mockOpenFileDataset.mockRejectedValue(new EngineUnavailableError());
        await loadFileInto(store, large, options);
        expect(store.tmpRowCount).toBe(1);
    });

    test('passes other errors on and does not try again with rows', async () => {
        const { store, options } = setup();
        mockOpenFileDataset.mockRejectedValue(new Error('a quote is never closed'));
        await expect(loadFileInto(store, large, options)).rejects.toThrow('a quote is never closed');
        expect(mockCsvReader).not.toHaveBeenCalled();
    });

    test('frees a dataset that arrives after the dialog was closed', async () => {
        const { store, options } = setup();
        const dataset = fakeDataset();
        mockOpenFileDataset.mockImplementation(async () => {
            store.setShowDSPanel(false);
            return dataset;
        });
        await loadFileInto(store, large, options);
        expect(dataset.dispose).toHaveBeenCalledTimes(1);
        expect(store.tmpDataset).toBeNull();
    });

    test('drops rows that arrive after a second file was chosen', async () => {
        const { store, options } = setup();
        mockCsvReader.mockImplementation(async () => {
            store.startLoading();
            return [{ City: 'a' }];
        });
        await loadFileInto(store, fileOf(10), options);
        expect(store.tmpRowCount).toBe(0);
    });

    test('an empty file is an error', async () => {
        const { store, options } = setup();
        mockCsvReader.mockResolvedValue([]);
        await expect(loadFileInto(store, fileOf(10), options)).rejects.toThrow('empty data');
    });

    test('supports parquet format', async () => {
        const { store, options } = setup({});
        const parquetOptions = { ...options, format: 'parquet' as const };
        const file = fileOf(10, 'data.parquet');
        await loadFileInto(store, file, parquetOptions);
        expect(mockParquetReader).toHaveBeenCalledWith({ file });
        expect(store.tmpDataSource).toEqual([{ City: 'a', Sales: '1' }]);
        expect(store.tmpDSName).toBe('data');
    });
});