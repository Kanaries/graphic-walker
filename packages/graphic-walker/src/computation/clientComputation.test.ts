import type { IDataQueryPayload, IRow } from '../interfaces';
import { InProcessWorker } from '../../tests/inProcessWorker';
import { getComputation } from './clientComputation';

const mockWorkers: InProcessWorker[] = [];
const mockApplySort = jest.fn((rows: IRow[]) => Promise.resolve(rows));
let mockCanStart = true;

jest.mock('../services', () => ({
    applySort: (rows: IRow[]) => mockApplySort(rows),
    createEngineWorker: () => {
        if (!mockCanStart) throw new Error('Worker is not defined');
        const worker = new InProcessWorker();
        mockWorkers.push(worker);
        return worker;
    },
}));

const payload: IDataQueryPayload = { workflow: [{ type: 'sort', by: ['a'], sort: 'ascending' }], limit: 2 };
const firstRows = [
    { a: 0, b: 0 },
    { a: 1, b: 1 },
];
const makeRows = (count: number) => Array.from({ length: count }, (_, i) => ({ a: i, b: i }));

describe('getComputation', () => {
    beforeEach(() => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
        mockApplySort.mockClear();
    });
    afterEach(() => jest.restoreAllMocks());

    test('leaves small data on the row path', async () => {
        expect(await getComputation(makeRows(1000))(payload)).toEqual(firstRows);
        expect(await getComputation([])(payload)).toEqual([]);
        expect(mockApplySort).toHaveBeenCalledTimes(2);
        expect(mockWorkers).toHaveLength(0);
    });

    test('takes large data to the engine, also when it grew large later', async () => {
        const rows = makeRows(1000);
        const computation = getComputation(rows);
        rows.push(...makeRows(99_000));
        rows.sort((x, y) => x.a - y.a);
        expect(await computation({ workflow: [], offset: 99_000 })).toHaveLength(1000);
        expect(mockWorkers).toHaveLength(1);
        expect(mockApplySort).not.toHaveBeenCalled();
    });

    test('goes where the caller says', async () => {
        expect(await getComputation(makeRows(100_000), { engine: 'rows' })(payload)).toEqual(firstRows);
        expect(mockApplySort).toHaveBeenCalledTimes(1);
        expect(await getComputation(makeRows(10), { engine: 'columnar' })({ workflow: [], limit: 2 })).toEqual(firstRows);
        expect(mockWorkers[0].countOf('query')).toBeGreaterThan(0);
        expect(mockApplySort).toHaveBeenCalledTimes(1);
    });

    test('goes back to the row path where the engine cannot start', async () => {
        mockCanStart = false;
        await jest.isolateModulesAsync(async () => {
            const { getComputation: isolated } = await import('./clientComputation');
            expect(await isolated(makeRows(100_000))(payload)).toEqual(firstRows);
            expect(await isolated(makeRows(100_000))(payload)).toEqual(firstRows);
        });
        expect(mockApplySort).toHaveBeenCalledTimes(2);
    });
});
