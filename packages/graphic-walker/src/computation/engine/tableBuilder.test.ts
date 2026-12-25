import { createMemorySink, expectSameRows, expectSameTable, readTable } from '../../../tests/ingestHelpers';
import { Random } from '../../../tests/random';
import { transData } from '../../dataSource/utils';
import type { IRow } from '../../interfaces';
import { chunkLength, decodeColumn } from './column';
import { InferredTable, RowTable, type IChunkLimits } from './tableBuilder';

const NO_LIMITS = { chars: Infinity, chunks: Infinity };

async function build(values: any[], chunkRows: number) {
    const { sink, chunks } = createMemorySink();
    const table = new InferredTable([['v']], (value) => value, sink, { ...NO_LIMITS, rows: chunkRows });
    await table.append(values, 0);
    return { table: await table.finish(), chunks };
}

const pools = {
    'number texts': ['1', '2.5', '-3', '1e21', '0.000001', '0.0000001', '123456789012345', '1234567890123456'],
    'numbers in any form': ['1', '007', '1.50', '-0', '', ' 4 ', '0x10', '1e3', '.5'],
    'texts and numbers in any form': ['1', '2', '3', '007', '1.50', '-0', 'NaN', 'Infinity', 'x'],
    dates: ['2020-01-02', '1/2/2020', '2020-01-02T03:04:05'],
    'days that fit one order or both': ['01/02/2020', '03/04/2020', '13/02/2020', '02/13/2020', ''],
    'days as numbers': ['20200102', '20201231', '2020-01-02', ''],
    'numbers that lose something as such': ['02139', '10001', '7', '12345678901234567890'],
    'numbers with signs around them': ['$1,200', '$5', '15%', '(3)', '-4', '1,000'],
    'numbers and few texts': ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'unknown'],
    'flags and missing words': ['0', '1', 'NA', '-', ''],
    'dates and texts': ['2020-01-02', '2020-01-03', 'x', ''],
    'numbers and empty values': [1, 2.5, -0, NaN, Infinity, null],
    'numbers and missing values': [1, 2, undefined],
    'anything numeric': [1, '2', '03', true, false, null, [7], [], ['8']],
    anything: [1, 1, 1, '2', '03', true, null, undefined, [7], 'x', [{ a: 1 }], '2020-01-02'],
};

test.each(Object.entries<any[]>(pools))('columns of %s are the same as from transData for any chunk size', async (_name, pool) => {
    const random = new Random(7);
    for (let round = 0; round < 60; round++) {
        const values = Array.from({ length: 1 + random.int(20) }, () => random.pick(pool));
        const { table, chunks } = await build(values, 1 + random.int(8));
        expectSameTable(table, chunks, transData(values.map((v) => ({ v }))));
    }
});

test.each(Object.entries<any[]>(pools))('columns of %s stay the same when their chunks get shorter and longer again', async (_name, pool) => {
    const random = new Random(13);
    let lengthened = 0;
    for (let round = 0; round < 60; round++) {
        const values = Array.from({ length: 1 + random.int(80) }, () => random.pick(pool));
        const { sink, chunks } = createMemorySink();
        const table = new InferredTable([['v']], (value) => value, sink, { rows: 32, chars: 100, chunks: random.pick([2, 4, 8]) });
        const longUntil = random.int(20);
        let shortest = 32;
        for (const [i, value] of values.entries()) {
            await table.append([value], i < longUntil ? 70 : 0);
            if (chunks.size > 0) shortest = Math.min(shortest, chunkLength(chunks.get('0:gwc_0')!));
        }
        const result = await table.finish();
        expectSameTable(result, chunks, transData(values.map((v) => ({ v }))));
        if (result.chunkRows > shortest) lengthened++;
    }
    expect(lengthened).toBeGreaterThan(20);
});

test('numbers in decimal and exponent form keep their text next to a word', async () => {
    const random = new Random(11);
    const values = Array.from(
        { length: 20_000 },
        () => (random.chance(0.5) ? '-' : '') + ((1 + random.int(1e9)) / 10 ** random.int(18)).toFixed(random.int(18)),
    );
    for (const chunkRows of [1, 1024]) {
        const { table, chunks } = await build([...values, 'word'], chunkRows);
        const rows = readTable(table, chunks);
        expect(rows.map((row) => row.gwc_0)).toEqual([...values, 'word']);
    }
});

test('rows without columns are counted', async () => {
    const { sink, chunks } = createMemorySink();
    const table = new InferredTable([], () => undefined, sink, { ...NO_LIMITS, rows: 2 });
    await table.append([1, 2, 3], 0);
    expect(await table.finish()).toEqual({ columns: [], rowCount: 3, chunkRows: 2, textLength: 0, meta: [], notices: {} });
    expect(chunks.size).toBe(0);
});

test('a row table has the keys of all rows', async () => {
    const random = new Random(3);
    for (let round = 0; round < 100; round++) {
        const rows: IRow[] = Array.from({ length: random.int(12) }, () =>
            Object.fromEntries(['a', 'b', 'c d', 'constructor'].filter(() => random.chance(0.4)).map((key) => [key, random.pick([1, null, 'x', [1]])])),
        );
        const { sink, chunks } = createMemorySink();
        const table = new RowTable(4, sink, { ...NO_LIMITS, rows: 1 + random.int(5) });
        await table.append(rows, 0);
        const result = await table.finish();
        const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
        expect(result.columns).toEqual(keys);
        const filled = rows.map((row) => Object.fromEntries(keys.map((key) => [key, Object.hasOwn(row, key) ? row[key] : undefined])));
        expectSameRows(readTable(result, chunks), filled);
    }
});

describe('rows that get longer on the way give shorter chunks', () => {
    /** Appends the rows in small batches. */
    async function append<R>(table: { append(rows: IRow[], chars: number): Promise<void>; finish(): Promise<R> }, rows: IRow[], random: Random) {
        for (let from = 0; from < rows.length;) {
            const batch = rows.slice(from, from + 1 + random.int(6));
            await table.append(batch, JSON.stringify(batch).length);
            from += batch.length;
        }
        return table.finish();
    }

    /** Runs of short and of long rows. The last value of `n` decides on the type of the column. */
    const createRows = (random: Random, count: number): IRow[] => {
        let length = 1;
        return Array.from({ length: count }, (_, i) => {
            if (random.chance(0.05)) length = random.pick([1, 5, 40, 300]);
            return { n: i === count - 1 ? random.pick(['1', 'x']) : random.pick(['1', '007', '2.5']), t: `${i}`.padEnd(length, 'x') };
        });
    };

    test('and the rows stay the same', async () => {
        const random = new Random(23);
        let shortened = 0;
        for (let round = 0; round < 200; round++) {
            const rows = createRows(random, 1 + random.int(150));
            const limits: IChunkLimits = { rows: random.pick([1, 4, 32, 64]), chars: random.pick([100, 1000, 5000]), chunks: random.pick([2, 8, 1024]) };
            const keys = ['n', 't'];

            const inferred = createMemorySink();
            const table = await append(new InferredTable<IRow>([['n'], ['t']], (row, column) => row[keys[column]], inferred.sink, limits), rows, random);
            expectSameTable(table, inferred.chunks, transData(rows));

            // The column `late` appears only halfway.
            const sparse = rows.map((row, i) => (i > rows.length / 2 ? { ...row, late: i } : row));
            const plain = createMemorySink();
            const rowTable = await append(new RowTable(2, plain.sink, limits), sparse, random);
            const filled = sparse.map((row) => Object.fromEntries(rowTable.columns.map((key) => [key, row[key]])));
            expectSameRows(readTable(rowTable, plain.chunks), filled);

            if (table.chunkRows < limits.rows) shortened++;
        }
        expect(shortened).toBeGreaterThan(50);
    });

    test('as short as needed', async () => {
        const rows = Array.from({ length: 3000 }, (_, i) => ({ t: (i < 2000 ? 'x' : 'x'.repeat(1000)) + i }));
        const { sink, chunks } = createMemorySink();
        const table = new InferredTable<IRow>([['t']], (row) => row.t, sink, { rows: 1024, chars: 64_000, chunks: 1024 });
        const { chunkRows } = await append(table, rows, new Random(1));
        expect(chunkRows).toBeGreaterThanOrEqual(16);
        for (const chunk of chunks.values()) expect(decodeColumn(chunk).join('').length).toBeLessThan(64_000);
    });

    test.each([
        ['first', 0],
        ['in the middle', 10_000],
        ['last', 19_990],
    ])('but a few very long ones do not cut the others into tiny chunks: %s', async (_name, firstLong) => {
        const rows = Array.from({ length: 20_000 }, (_, i) => ({ t: 'x'.repeat(i >= firstLong && i < firstLong + 5 ? 40_000 : 1) + i, n: `${i}` }));
        const limits = { rows: 4096, chars: 64_000, chunks: 64 };
        const inferred = createMemorySink();
        const table = await append(new InferredTable<IRow>([['t'], ['n']], (row, i) => (i ? row.n : row.t), inferred.sink, limits), rows, new Random(1));
        expectSameTable(table, inferred.chunks, transData(rows));
        const plain = createMemorySink();
        const rowTable = await append(new RowTable(2, plain.sink, limits), rows, new Random(1));
        expectSameRows(readTable(rowTable, plain.chunks), rows);
        for (const { chunks } of [inferred, plain]) expect(chunks.size).toBeLessThanOrEqual(2 * 64);
    });

    test.each([
        ['first', 0],
        ['last', 19_700],
    ])('and many very long ones do not end up in one chunk: %s', async (_name, firstLong) => {
        const rows = Array.from({ length: 20_000 }, (_, i) => ({ t: 'x'.repeat(i >= firstLong && i < firstLong + 300 ? 20_000 : 1) + i }));
        const { sink, chunks } = createMemorySink();
        const limits = { rows: 4096, chars: 64_000, chunks: 256 };
        const table = await append(new InferredTable<IRow>([['t']], (row) => row.t, sink, limits), rows, new Random(1));
        expectSameTable(table, chunks, transData(rows));
        expect(chunks.size).toBeLessThanOrEqual(4 * 256);
        // With 256 chunks, 128 or more of the long rows would share one.
        for (const chunk of chunks.values()) expect(decodeColumn(chunk).join('').length).toBeLessThan(70 * 20_000);
    });
});
