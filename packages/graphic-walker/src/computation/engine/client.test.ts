import type { IDataQueryPayload, IDataQueryWorkflowStep, IRow } from '../../interfaces';
import { fakeEnvironment, FakeIndexedDB } from '../../../tests/fakeIndexedDB';
import { InProcessWorker } from '../../../tests/inProcessWorker';
import { runInNewContext } from 'node:vm';
import { setFlagsFromString } from 'node:v8';
import { computeWithin } from './activity';
import { DatasetClosedError, EngineClient, type IEngineClientOptions } from './client';
import { openExportedFile, openFile } from './files';
import type { IEngineRequest } from './protocol';
import { createRowsEngine } from './rows';
import type { IStorageOptions } from './storage';

const makeRows = (count: number): IRow[] => Array.from({ length: count }, (_, i) => ({ g: `g${i % 3}`, v: i }));
const raw: IDataQueryPayload = { workflow: [] };
const sumStep: IDataQueryWorkflowStep = {
    type: 'view',
    query: [{ op: 'aggregate', groupBy: ['g'], measures: [{ field: 'v', agg: 'sum', asFieldKey: 'total' }] }],
};
const sum: IDataQueryPayload = { workflow: [sumStep] };
const page = (offset: number, tag?: string): IDataQueryPayload => ({ workflow: [], offset, limit: 1, tag });
const stopped = 'The data engine stopped unexpectedly';

function setup(options: Partial<IEngineClientOptions> = {}, storageOptions?: Partial<IStorageOptions>) {
    const workers: InProcessWorker[] = [];
    let onRequest: InProcessWorker['onRequest'];
    const createWorker = () => {
        const worker = new InProcessWorker(storageOptions);
        worker.onRequest = (request) => onRequest?.(request);
        workers.push(worker);
        return worker as unknown as Worker;
    };
    const client = new EngineClient({ createWorker, ...options });
    return {
        client,
        workers,
        compute: createRowsEngine(client),
        /** Runs when a request of the type reaches the worker. */
        when: (type: IEngineRequest['type'], run: (worker: InProcessWorker) => void) => {
            onRequest = (request) => request.type === type && run(workers[workers.length - 1]);
        },
    };
}

const offsetsOf = (worker: InProcessWorker) => worker.requests.flatMap((request) => (request.type === 'query' ? [request.payload.offset] : []));

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const oneOf = (...value: any[]): IDataQueryPayload => ({ workflow: [{ type: 'filter', filters: [{ fid: 'v', rule: { type: 'one of', value } }] }] });

setFlagsFromString('--expose-gc');
const collectGarbage: () => void = runInNewContext('gc');

const csv = (count: number) => new Blob(['a,b\n', ...Array.from({ length: count }, (_, i) => `x${i},${i}\n`)]);

describe('queries on rows', () => {
    test('give the rows back and load them once', async () => {
        const { compute, workers } = setup();
        const rows = makeRows(70_000);
        expect(await compute(rows)(raw)).toEqual(rows);
        expect(await compute(rows)(raw)).toEqual(rows);
        const totalOf = (group: number) => rows.reduce((total, { v }) => (v % 3 === group ? total + v : total), 0);
        expect(await compute(rows)(sum)).toEqual([0, 1, 2].map((group) => ({ g: `g${group}`, total: totalOf(group) })));
        expect(workers[0].countOf('finishRows')).toBe(1);
        expect(workers[0].countOf('putRows')).toBe(2);
    });

    test('keep every kind of value and the keys of all rows', async () => {
        const { compute } = setup();
        const date = new Date(0);
        const rows = [{ a: 1 }, { a: '1', b: null }, { b: NaN, c: { nested: [1] } }, { a: date, d: -0 }, { a: undefined, b: true }];
        const result = await compute(rows)(raw);
        expect(result).toEqual(rows);
        expect(Object.keys(result[0])).toEqual(['a', 'b', 'c', 'd']);
        expect(await compute([])(raw)).toEqual([]);
    });

    test('see changes made to the array in place', async () => {
        const { compute, workers } = setup();
        const rows = makeRows(2000);
        const query = compute(rows);
        await query(raw);
        rows[0].v = -1;
        expect((await query(page(0)))[0].v).toBe(-1);
        rows.push({ g: 'new', v: 5 });
        expect(await query(page(2000))).toEqual([{ g: 'new', v: 5 }]);
        rows.reverse();
        expect((await query(page(0)))[0].g).toBe('new');
        expect(workers[0].tables.size).toBe(1);
    });

    test('know the rows as they were loaded, not as they were when the query was issued', async () => {
        const { compute } = setup();
        const rows = makeRows(5);
        const query = compute(rows);
        const first = query(raw);
        rows.push({ g: 'late', v: 5 });
        expect(await first).toHaveLength(6);
        rows.pop();
        expect(await query(raw)).toEqual(makeRows(5));
    });

    test('keep at most four arrays in the worker and load a dropped one again', async () => {
        const { compute, workers } = setup();
        const arrays = Array.from({ length: 50 }, (_, i) => [{ g: 'a', v: i }]);
        const results = await Promise.all(arrays.map((rows) => compute(rows)(raw)));
        expect(results).toEqual(arrays);
        expect(workers[0].maxTables).toBe(4);
        expect(await compute(arrays[0])(raw)).toEqual(arrays[0]);
        expect(workers[0].countOf('finishRows')).toBe(51);
        expect(workers[0].maxTables).toBe(4);
    });

    test('report what is wrong with a query and go on', async () => {
        const { compute } = setup();
        const rows = makeRows(10);
        const broken: IDataQueryPayload = { workflow: [{ type: 'view', query: [{ op: 'nonsense' } as any] }] };
        await Promise.allSettled([compute(rows)(broken)]);
        await expect(compute([{ f: () => {} }])(raw)).rejects.toThrow(/could not be cloned/);
        expect(await compute(rows)(raw)).toEqual(rows);
    });
});

describe('order of the queries', () => {
    test('charts and pages go before column profiles', async () => {
        const { compute, workers } = setup();
        const query = compute(makeRows(10));
        await Promise.all([query(page(1, 'profiling')), query(page(2, 'profiling')), query(page(3, 'profiling')), query(page(4)), query(page(5))]);
        expect(offsetsOf(workers[0])).toEqual([1, 4, 5, 2, 3]);
    });

    test('equal queries are computed once, but share no rows', async () => {
        const { compute, workers } = setup();
        const query = compute(makeRows(10));
        const [a, b] = await Promise.all([query(raw), query({ ...raw })]);
        expect(workers[0].countOf('query')).toBe(1);
        expect(a).toEqual(b);
        expect(a[0]).not.toBe(b[0]);
        await query(raw);
        expect(workers[0].countOf('query')).toBe(2);
    });

    test('a profile that a chart asks for as well moves ahead', async () => {
        const { compute, workers } = setup();
        const query = compute(makeRows(10));
        await Promise.all([query(page(1, 'profiling')), query(page(2, 'profiling')), query(page(3, 'profiling')), query(page(3))]);
        expect(offsetsOf(workers[0])).toEqual([1, 3, 2]);
    });

    test.each<[string, any, any]>([
        ['NaN and null', NaN, null],
        ['undefined and null', undefined, null],
        ['a date and its text', new Date(0), new Date(0).toISOString()],
        ['a bigint and its text', BigInt(1), '1'],
    ])('filters on %s are different queries', async (_, a, b) => {
        const { compute, workers } = setup();
        const query = compute([{ v: null }, { v: undefined }, { v: new Date(0).toISOString() }, { v: 1 }, { v: '1' }]);
        const alone = [await query(oneOf(a)), await query(oneOf(b))];
        expect(alone[0]).not.toStrictEqual(alone[1]);
        expect(await Promise.all([query(oneOf(a)), query(oneOf(b))])).toStrictEqual(alone);
        expect(await Promise.all([query(oneOf(b)), query(oneOf(a))])).toStrictEqual([alone[1], alone[0]]);
        expect(workers[0].countOf('query')).toBe(6);
    });
});

describe('a worker that stops', () => {
    test('fails everything that waits, and the next query starts a new one', async () => {
        const { compute, workers, when } = setup();
        const rows = makeRows(10);
        const query = compute(rows);
        when('query', (worker) => workers.length === 1 && worker.crash());
        const results = await Promise.allSettled([query(page(1)), query(page(2)), compute(makeRows(5))(raw)]);
        results.forEach((result) => expect(result).toMatchObject({ status: 'rejected', reason: { message: expect.stringContaining(stopped) } }));
        expect(workers[0].terminated).toBe(true);
        expect(workers).toHaveLength(1);
        expect(await query(raw)).toEqual(rows);
        expect(workers).toHaveLength(2);
        expect(workers[1].countOf('finishRows')).toBe(1);
    });

    test('is not started for ever by data it cannot take', async () => {
        const { compute, workers, when } = setup();
        const query = compute(makeRows(10));
        when('putRows', (worker) => worker.crash());
        for (let i = 0; i < 5; i++) await expect(query(raw)).rejects.toThrow(stopped);
        expect(workers.length).toBeLessThanOrEqual(3);
        when('putRows', () => {});
        expect(await compute([{ a: 1 }])(raw)).toEqual([{ a: 1 }]);
    });

    test('makes a file be read again', async () => {
        const { client, workers } = setup();
        const dataset = await openFile(client, csv(100), { format: 'csv' });
        workers[0].crash();
        expect(await dataset.readRows(98, 10)).toEqual([
            { gwc_0: 'x98', gwc_1: 98 },
            { gwc_0: 'x99', gwc_1: 99 },
        ]);
        expect(workers[1].countOf('openFile')).toBe(1);
    });
});

describe('a worker that never starts', () => {
    const noWorker = () => {
        throw new Error('Worker is not defined');
    };
    const silentWorker = () => ({ postMessage() {}, terminate() {} }) as unknown as Worker;
    const blockedWorker = () => {
        const worker: any = silentWorker();
        setTimeout(() => worker.onerror({ type: 'error' }), 0);
        return worker as Worker;
    };

    test.each<[string, () => Worker]>([
        ['because there are no workers', noWorker],
        ['because the page blocks it', blockedWorker],
        ['and says nothing', silentWorker],
    ])('%s: queries and files fail with an error that callers can tell apart', async (_, createWorker) => {
        const { client, compute } = setup({ createWorker, startTimeout: 50 });
        const unavailable = { name: 'EngineUnavailableError' };
        const queries = [compute(makeRows(3))(raw), compute(makeRows(3))(raw), openFile(client, csv(1), { format: 'csv' })];
        for (const result of await Promise.allSettled(queries)) expect(result).toMatchObject({ status: 'rejected', reason: unavailable });
        await expect(compute(makeRows(3))(raw)).rejects.toMatchObject(unavailable);
    });
});

describe('a worker that starts late', () => {
    /** The first `count` workers after the first `offset` get their messages only after `delay` ms. */
    const delayed = (offset: number, count: number, delay: number) => {
        const created: InProcessWorker[] = [];
        const createWorker = () => {
            const worker = new InProcessWorker();
            const position = created.push(worker) - 1 - offset;
            if (position >= 0 && position < count) {
                const post = worker.postMessage.bind(worker);
                worker.postMessage = (message, transfer) => void setTimeout(() => post(message, transfer), delay);
            }
            return worker as unknown as Worker;
        };
        return { created, createWorker };
    };
    const unavailable = { name: 'EngineUnavailableError' };

    test('is tried again by the next query', async () => {
        const { created, createWorker } = delayed(0, 1, 500);
        const { compute } = setup({ createWorker, startTimeout: 100 });
        const query = compute(makeRows(3));
        const results = await Promise.allSettled([query(page(1)), query(page(2))]);
        results.forEach((result) => expect(result).toMatchObject({ status: 'rejected', reason: unavailable }));
        expect(created).toHaveLength(1);
        expect(await query(raw)).toEqual(makeRows(3));
    });

    test('does not close the files that are open', async () => {
        const { created, createWorker } = delayed(1, 1, 500);
        const { client } = setup({ createWorker, startTimeout: 100 });
        const dataset = await openFile(client, csv(3), { format: 'csv' });
        created[0].crash();
        await expect(dataset.readRows(0, 1)).rejects.toMatchObject(unavailable);
        expect(await dataset.readRows(2, 1)).toEqual([{ gwc_0: 'x2', gwc_1: 2 }]);
        expect(created).toHaveLength(3);
    });

    test('is tried again after an error if one could run here before', async () => {
        const created: InProcessWorker[] = [];
        const createWorker = () => {
            if (created.push(new InProcessWorker()) === 2) throw new Error('Out of memory');
            return created[created.length - 1] as unknown as Worker;
        };
        const { compute } = setup({ createWorker });
        const query = compute(makeRows(3));
        await query(raw);
        created[0].crash();
        await expect(query(raw)).rejects.toMatchObject(unavailable);
        expect(await query(raw)).toEqual(makeRows(3));
    });

    test('is not tried for ever', async () => {
        const { created, createWorker } = delayed(0, Infinity, 1000);
        const { compute } = setup({ createWorker, startTimeout: 20 });
        for (let i = 0; i < 6; i++) await expect(compute(makeRows(3))(raw)).rejects.toMatchObject(unavailable);
        expect(created).toHaveLength(3);
    });

    test('is waited for when it was the page that had no time', async () => {
        const { compute, workers } = setup({ startTimeout: 200 });
        const result = compute(makeRows(3))(raw);
        for (const start = Date.now(); Date.now() - start < 300;);
        expect(await result).toEqual(makeRows(3));
        expect(workers).toHaveLength(1);
    });
});

describe('files', () => {
    test('become datasets that answer queries', async () => {
        const { client } = setup();
        const progress: number[] = [];
        const dataset = await openFile(client, csv(3000), { format: 'csv', onProgress: (done) => progress.push(done) });
        expect(dataset.rowCount).toBe(3000);
        expect(dataset.meta.map(({ fid, name, semanticType }) => [fid, name, semanticType])).toEqual([
            ['gwc_0', 'a', 'nominal'],
            ['gwc_1', 'b', 'quantitative'],
        ]);
        expect(await dataset.computation({ workflow: [], offset: 7, limit: 1 })).toEqual([{ gwc_0: 'x7', gwc_1: 7 }]);
        expect(await dataset.readRows(0, 0)).toEqual([]);
        expect(await dataset.readRows(2999, 10)).toHaveLength(1);
        progress.forEach((done) => expect(done).toBeLessThanOrEqual(1));
    });

    test('report why they cannot be read', async () => {
        const { client, workers } = setup();
        await expect(openFile(client, new Blob(['[1, 2']), { format: 'json' })).rejects.toThrow();
        await wait(10);
        expect(workers[0].tables.size).toBe(0);
    });

    test('are not read any further once the caller gives up', async () => {
        const { client, workers, when } = setup();
        const controller = new AbortController();
        when('openFile', () => controller.abort());
        await expect(openFile(client, csv(100_000), { format: 'csv', signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
        const waiting = new AbortController();
        const first = openFile(client, csv(10), { format: 'csv' });
        const second = openFile(client, csv(10), { format: 'csv', signal: waiting.signal });
        waiting.abort(new Error('changed my mind'));
        await expect(second).rejects.toThrow('changed my mind');
        await expect(openFile(client, csv(10), { format: 'csv', signal: waiting.signal })).rejects.toThrow('changed my mind');
        await first;
        expect(workers[0].countOf('openFile')).toBe(2);
        expect(workers[0].tables.size).toBe(1);
    });

    test('can be closed while they are queried, and more than once', async () => {
        const { client, workers } = setup();
        const dataset = await openFile(client, csv(100), { format: 'csv' });
        const other = await openFile(client, csv(5), { format: 'csv' });
        const queries = [dataset.computation(page(1)), dataset.computation(page(2))];
        dataset.dispose();
        dataset.dispose();
        queries.push(dataset.computation(raw), dataset.readRows(0, 1));
        for (const result of await Promise.allSettled(queries)) {
            expect(result).toMatchObject({ status: 'rejected', reason: expect.any(DatasetClosedError) });
        }
        expect(await other.readRows(4, 1)).toEqual([{ gwc_0: 'x4', gwc_1: 4 }]);
        expect(workers[0].tables.size).toBe(1);
        expect(workers[0].countOf('openFile')).toBe(2);
    });

    test('are closed when nobody can use them any more, but not before', async () => {
        const { client, workers } = setup();
        const open = () => openFile(client, csv(10), { format: 'csv' });
        const collect = async () => {
            for (let i = 0; i < 5; i++) {
                collectGarbage();
                await wait(5);
            }
        };
        await (async () => void (await Promise.all([open(), open()])))();
        const { computation } = await open();
        const waiting = open().then((dataset) => dataset.readRows(9, 1));
        await collect();
        expect(await waiting).toEqual([{ gwc_0: 'x9', gwc_1: 9 }]);
        expect(await computation(page(1))).toEqual([{ gwc_0: 'x1', gwc_1: 1 }]);
        await collect();
        expect(workers[0].countOf('openFile')).toBe(4);
        expect(workers[0].tables.size).toBe(1);
        expect(await computation(page(2))).toEqual([{ gwc_0: 'x2', gwc_1: 2 }]);
    });

    test('are read again when their data on disk is lost', async () => {
        const indexedDB = new FakeIndexedDB();
        const { client, workers } = setup({}, { budget: 0, environment: fakeEnvironment(indexedDB) });
        const dataset = await openFile(client, csv(10), { format: 'csv' });
        indexedDB.databasesByName.forEach((values) => values.clear());
        expect(await dataset.readRows(9, 1)).toEqual([{ gwc_0: 'x9', gwc_1: 9 }]);
        expect(workers[0].countOf('openFile')).toBe(2);
    });

    test('exported by Graphic Walker give all their datasets', async () => {
        const { client, workers } = setup();
        const meta = [{ fid: 'v', semanticType: 'quantitative', analyticType: 'measure' }];
        const content = {
            datasets: [
                { id: '1', name: 'one', metaId: 'm', data: [{ v: 1 }, { v: 2 }] },
                { id: '2', name: 'none', metaId: 'm', data: [] },
                { id: '3', name: 'three', metaId: 'm', data: [{ v: 3 }] },
            ],
            metaDict: { m: meta },
            specDict: {},
        };
        const { info, datasets } = await openExportedFile(client, new Blob([JSON.stringify(content)]));
        expect(info.datasets.map((dataset: any) => [dataset.name, dataset.data])).toEqual([
            ['one', []],
            ['none', []],
            ['three', []],
        ]);
        expect(datasets.map(({ rowCount }) => rowCount)).toEqual([2, 0, 1]);
        expect(datasets[0].meta).toEqual(meta);
        expect(await datasets[1].computation(raw)).toEqual([]);
        datasets[0].dispose();
        await expect(datasets[0].computation(raw)).rejects.toThrow('closed');
        expect(await datasets[2].computation(raw)).toEqual([{ v: 3 }]);
        workers[0].crash();
        expect(await datasets[2].computation(raw)).toEqual([{ v: 3 }]);
        datasets.forEach((dataset) => dataset.dispose());
    });
});

describe('computeWithin', () => {
    /** Runs queries for about 500 ms. */
    const keepBusy = async (query: (payload: IDataQueryPayload) => Promise<unknown>) => {
        for (let i = 0; i < 12; i++) {
            await query(page(i));
            await wait(40);
        }
    };

    test('waits for a query as long as the engine makes progress', async () => {
        const { compute, when } = setup();
        const query = compute(makeRows(10));
        const timedOut = jest.fn();
        // A profile gives way to all other queries, so it is the last to run.
        const queries = Array.from({ length: 12 }, (_, i) => query(page(i)));
        when('query', () => {
            for (const start = Date.now(); Date.now() - start < 30;);
        });
        const last = computeWithin(150, () => query(page(20, 'profiling')), 'too slow');
        last.catch(timedOut);
        await Promise.all(queries);
        expect(await last).toEqual([]);
        expect(timedOut).not.toHaveBeenCalled();
    });

    test('does not give more time to a computation without the engine while others use it', async () => {
        const { compute } = setup();
        let isBusy = true;
        const busy = keepBusy(compute(makeRows(10))).then(() => (isBusy = false));
        await expect(computeWithin(100, () => new Promise(() => {}), 'too slow')).rejects.toThrow('too slow');
        expect(isBusy).toBe(true);
        await busy;
    });

    test('never fails without a limit', async () => {
        const timedOut = jest.fn();
        computeWithin(Infinity, () => new Promise(() => {}), 'too slow').catch(timedOut);
        await wait(30);
        expect(timedOut).not.toHaveBeenCalled();
    });
});
