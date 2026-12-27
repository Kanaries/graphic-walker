import { createMemorySink, expectSameRows, readTable } from '../../../tests/ingestHelpers';
import { Random } from '../../../tests/random';
import { transData } from '../../dataSource/utils';
import { IStoInfoV2SchemaUrl, type IRow } from '../../interfaces';
import { DataStore } from '../../store/dataStore';
import { chunkBytes } from './column';
import { ingestCsv, ingestJson, readGWFile } from './ingest';
import type { IChunkSink } from './types';

async function read(text: string, size?: number) {
    const sinks = new Map<number, ReturnType<typeof createMemorySink>>();
    const createSink = (index: number) => {
        expect(sinks.has(index)).toBe(false);
        sinks.set(index, createMemorySink());
        return sinks.get(index)!.sink;
    };
    const result = await readGWFile(new Blob([text]), createSink, size ? { first: size, rest: size } : undefined);
    const rows = result.tables.map((table, i) => table && readTable(table, sinks.get(i)!.chunks));
    return { ...result, rows, sinks };
}

/** Compares with `JSON.parse` for slices of several sizes. */
async function expectParity(text: string, sizes = [1, 5, 50, 1e6]) {
    const expected = JSON.parse(text);
    for (const size of sizes) {
        const { info, tables, rows, sinks } = await read(text, size);
        expect(Object.keys(info)).toEqual(Object.keys(expected));
        expect(info).toEqual({ ...expected, datasets: expected.datasets.map((dataset) => ({ ...dataset, data: [] })) });
        expect(tables.length).toBe(expected.datasets.length);
        expected.datasets.forEach(({ data, metaId }, i: number) => {
            if (data.length === 0) {
                expect(tables[i]).toBeNull();
                expect(sinks.has(i)).toBe(false);
                return;
            }
            const columns = [...new Set((data as IRow[]).flatMap((row) => Object.keys(row)))];
            expect(tables[i]!.columns).toEqual(columns);
            expect(tables[i]!.meta).toEqual(expected.metaDict[metaId]);
            expectSameRows(
                rows[i]!,
                data.map((row: IRow) => Object.fromEntries(columns.map((column) => [column, row[column]]))),
            );
        });
    }
}

function createStore() {
    const store = new DataStore();
    const add = (name: string, rows: IRow[]) => {
        const { dataSource, fields } = transData(rows);
        store.addDataSource({ data: dataSource, fields, name });
    };
    add('cars "2024"', [
        { name: 'a{"data":[', price: 1.5, 'made on': '2020-01-02', tags: ['x', { y: [1, 2] }] },
        { name: '\\"]}', price: '2', 'made on': '2020-01-03', tags: null },
        { name: '漢字\n😀', price: null, 'made on': '2020-01-04', tags: {} },
    ]);
    add('"datasets":[{"data":[1]}]', [
        { data: 1, datasets: 'x' },
        { data: 2, datasets: 'y' },
    ]);
    add('empty', []);
    return store;
}

test('a file exported by the memory provider', async () => {
    const exported = createStore().exportData();
    await expectParity(JSON.stringify(exported));
    await expectParity(JSON.stringify(exported, null, 2));
});

test('keys in any order, unknown keys, and null in place of values', async () => {
    const random = new Random(5);
    const { $schema, datasets, metaDict, specDict } = createStore().exportData();
    const shuffle = (value: object) =>
        Object.fromEntries(
            Object.entries(value)
                .map((entry) => ({ entry, rank: random.int(1000) }))
                .sort((a, b) => a.rank - b.rank)
                .map(({ entry }) => entry),
        );
    for (let round = 0; round < 30; round++) {
        const file = { $schema, metaDict, specDict, data: [1, 2], extra: { datasets: [{ data: [{ a: 1 }] }] }, none: null };
        const sources = datasets.map((dataset) => shuffle({ ...dataset, extra: { data: [{ a: 1 }] }, note: null }));
        await expectParity(JSON.stringify(shuffle({ ...file, datasets: sources })), [1 + random.int(9), 500]);
    }
});

test('rows with different keys', async () => {
    const data = [{ a: 1 }, { b: 'x', a: 2 }, {}, { c: null }];
    await expectParity(
        JSON.stringify({ $schema: IStoInfoV2SchemaUrl, datasets: [{ id: '1', metaId: 'm', name: 'n', data }], metaDict: { m: [] }, specDict: {} }),
    );
});

test('a dataset without a known meta has none', async () => {
    const { tables } = await read(JSON.stringify({ datasets: [{ metaId: 'gone', data: [{ a: 1 }] }] }));
    expect(tables[0]!.meta).toEqual([]);
});

test('a file of the first version comes back whole', async () => {
    const file = {
        datasets: [{ id: 'gws-1', name: 'cars', rawFields: [{ fid: 'a', name: 'a' }], dsId: 'dse-1' }],
        specList: [{ visId: 'v', name: 'Chart 1', encodings: {}, config: {} }],
        dataSources: [{ id: 'dse-1', data: [{ a: 1 }, { a: 2 }] }],
    };
    for (const size of [1, 30, 1e6]) {
        const { info, tables, sinks } = await read(JSON.stringify(file), size);
        expect(info).toEqual(file);
        expect(tables).toEqual([null]);
        expect(sinks.size).toBe(0);
    }
});

test('data and datasets that are not arrays are left as they are', async () => {
    const values = [
        { datasets: null },
        { datasets: { data: [1] } },
        { datasets: [null, 1, 'x', [{ data: [1] }], {}, { data: null }, { data: { a: [1] } }] },
        {},
    ];
    for (const file of values) {
        const { info, tables } = await read(JSON.stringify(file), 3);
        expect(info).toEqual(file);
        expect(tables.every((table) => table === null)).toBe(true);
    }
});

test.each([
    '',
    '[]',
    '1',
    '{',
    '{"a":1',
    '{"a":1}}',
    '{"a":1} x',
    '{"a":1,}',
    '{,}',
    '{"a" 1}',
    '{"a"}',
    '{a:1}',
    '{1:1}',
    '{"a":}',
    '{"a":1 "b":2}',
    '{"a":1]',
    '{"datasets":[}',
    '{"datasets":[{]}',
    '{"datasets":[{}',
    '{"datasets":[{},]}',
    '{"datasets":[{"data":[{},]}]}',
    '{"datasets":[{"data":[{"a":1}}]}',
    '{"datasets":[{"data":[{"a":1}]]}',
    '{"datasets":[{"data":[{"a":1}] "id":1}]}',
])('%j is an error', async (text) => {
    for (const size of [1, 4, 1e6]) await expect(read(text, size)).rejects.toThrow();
});

test('each table has the length of its own text', async () => {
    const [small, large] = [10, 5000].map((count) => Array.from({ length: count }, (_, i) => ({ a: `text ${i}` })));
    const { tables } = await read(JSON.stringify({ datasets: [{ data: small }, { data: large }, { data: [] }] }), 1000);
    [small, large].forEach((data, i) => {
        const { length } = JSON.stringify(data);
        expect(tables[i]!.textLength).toBeGreaterThan(length * 0.95);
        expect(tables[i]!.textLength).toBeLessThanOrEqual(length);
    });
});

test('progress and abort reach the sink of the dataset', async () => {
    const data = Array.from({ length: 200 }, (_, i) => ({ a: i }));
    const text = JSON.stringify({ datasets: [{ data }, { data }] });
    const { sinks } = await read(text, 300);
    const [first, second] = [sinks.get(0)!.progress, sinks.get(1)!.progress];
    expect(first.length).toBeGreaterThan(3);
    expect(second[second.length - 1]).toBeGreaterThan(first[first.length - 1]);
    const checkAborted = () => {
        throw new Error('cancelled');
    };
    await expect(readGWFile(new Blob([text]), () => ({ ...createMemorySink().sink, checkAborted }))).rejects.toThrow('cancelled');
});

test.each(['first', 'last'])('a few notes of many megabytes do not cut the other rows into tiny chunks: %s', async (place) => {
    const shortCount = 150_000;
    const short = Array.from({ length: shortCount }, (_, i) => `${i},ok\n`).join('');
    const notes = Array.from({ length: 5 }, (_, i) => `${i},${'long text '.repeat(2_000_000)}\n`);
    const { sink, chunks } = createMemorySink();
    const file = new Blob(['id,note\n', ...(place === 'first' ? [...notes, short] : [short, ...notes])]);
    const { rowCount, chunkRows } = await ingestCsv(file, {}, sink);
    expect(rowCount).toBe(shortCount + 5);
    expect(rowCount / chunkRows).toBeLessThanOrEqual(2048);
    expect(chunks.size).toBeLessThanOrEqual(2 * 2049);
});

describe('no chunk gets large when long rows follow many short ones', () => {
    const [shortCount, longCount] = [70_000, 4000];
    const long = 'long text '.repeat(2000);
    const createFile = (line: (i: number, text: string) => string, separator: string, start: string, end: string) => {
        const repeat = (from: number, count: number, text: string) => Array.from({ length: count }, (_, i) => line(from + i, `${text}${i}`)).join(separator);
        const parts = Array.from({ length: 10 }, (_, i) => separator + repeat(shortCount + (i * longCount) / 10, longCount / 10, long));
        return new Blob([start, repeat(0, shortCount, 'ok'), ...parts, end]);
    };
    const record = (id: number, note: string) => `{"id":${id},"note":"${note}"}`;

    test.each<[string, (sink: IChunkSink) => Promise<{ rowCount: number }>]>([
        [
            'CSV',
            (sink) =>
                ingestCsv(
                    createFile((i, text) => `${i},${text}`, '\n', 'id,note\n', ''),
                    {},
                    sink,
                ),
        ],
        ['JSON', (sink) => ingestJson(createFile(record, ',', '[', ']'), sink)],
        ['an exported file', async (sink) => (await readGWFile(createFile(record, ',', '{"datasets":[{"data":[', ']}]}'), () => sink)).tables[0]!],
    ])('%s', async (_name, ingest) => {
        const { sink } = createMemorySink();
        let largest = 0;
        const put: IChunkSink['put'] = (column, chunk, data) => {
            largest = Math.max(largest, chunkBytes(data));
            return sink.put(column, chunk, data);
        };
        const { rowCount } = await ingest({ ...sink, put });
        expect(rowCount).toBe(shortCount + longCount);
        expect(largest).toBeLessThan(64 * 1024 * 1024);
    });
});
