import path from 'node:path';
import { vectorFromArray } from 'apache-arrow';
import { arrowToJSON } from '../../duckdb-wasm-computation/src/result';
import { transformData } from '../../duckdb-wasm-computation/src/result';
import { cleanupComputation, createInitializer, createListenerRegistry, getJSONColumns, loadJSONTable } from '../../duckdb-wasm-computation/src/runtime';
import { correctOpenRangeSQL } from '../../duckdb-wasm-computation/src/compile.cjs';
import { createDuckDBMemoryProvider } from '../../duckdb-wasm-computation/src/provider';

async function openDatabase() {
    const duckdb = require('@duckdb/duckdb-wasm/blocking');
    const dist = path.dirname(require.resolve('@duckdb/duckdb-wasm'));
    const database = await duckdb.createDuckDB(
        {
            mvp: { mainModule: path.resolve(dist, 'duckdb-mvp.wasm') },
            eh: { mainModule: path.resolve(dist, 'duckdb-eh.wasm') },
        },
        new duckdb.VoidLogger(),
        duckdb.NODE_RUNTIME,
    );
    await database.instantiate(() => {});
    return database;
}

async function loadAndRead(data: unknown[], sql = 'SELECT * FROM "data"') {
    const database = await openDatabase();
    const connection = database.connect();
    try {
        await loadJSONTable(connection, database, 'data.json', 'data', data, false);
        return transformData(connection.query(sql));
    } finally {
        connection.close();
    }
}

describe('DuckDB browser adapter regressions', () => {
    test('result conversion preserves null, dates, arrays, and plain objects', () => {
        const date = new Date('2024-01-02T03:04:05.000Z');

        expect(arrowToJSON(null)).toBeNull();
        expect(arrowToJSON(date)).toBe(date.getTime());
        expect(arrowToJSON([1, null, { nested: true }])).toEqual([1, null, { nested: true }]);
        expect(arrowToJSON({ label: 'value' })).toEqual({ label: 'value' });
        expect(arrowToJSON(9_007_199_254_740_993n)).toBe('9007199254740993');
        expect(arrowToJSON(vectorFromArray([1, null]))).toEqual([1, null]);
    });

    /** Renames the classes of the given values the way a minifier does, until the returned function is called. */
    function minifyClassNames(values: object[]) {
        const constructors = [...new Set(values.map((value) => value.constructor))];
        const names = constructors.map((constructor) => constructor.name);
        const rename = (constructor: Function, value: string) => Object.defineProperty(constructor, 'name', { value, configurable: true });
        constructors.forEach((constructor) => rename(constructor, 'a'));
        return () => constructors.forEach((constructor, i) => rename(constructor, names[i]));
    }

    test('result conversion does not depend on Arrow class names, which minifiers rename', async () => {
        const database = await openDatabase();
        const connection = database.connect();
        let restoreClassNames = () => {};
        try {
            const table = connection.query(`
                SELECT
                    sum(1) AS total,
                    sum(-qty) AS negative,
                    sum(9007199254740993::BIGINT) AS unsafe,
                    12.34::DECIMAL(10, 2) AS decimal_value,
                    ARRAY[min(price), max(price)] AS bin,
                    [sum(qty)] AS sums
                FROM (VALUES (1, 1.5::DOUBLE), (2, 10::DOUBLE)) AS t(qty, price)
            `);
            const row = table.toArray()[0].toJSON();
            restoreClassNames = minifyClassNames([row.total, row.bin]);
            expect([row.total.constructor.name, row.bin.constructor.name]).toEqual(['a', 'a']);

            expect(transformData(table)).toEqual([
                { total: 2, negative: -3, unsafe: '18014398509481986', decimal_value: 12.34, bin: [1.5, 10], sums: [3] },
            ]);
        } finally {
            restoreClassNames();
            connection.close();
        }
    });

    test('concurrent initialization callers await the same setup', async () => {
        let releaseSetup!: () => void;
        const setup = jest.fn(
            () =>
                new Promise<void>((resolve) => {
                    releaseSetup = resolve;
                }),
        );
        const initialize = createInitializer(setup);
        let secondFinished = false;

        const first = initialize();
        const second = initialize().then(() => {
            secondFinished = true;
        });
        await Promise.resolve();

        expect(setup).toHaveBeenCalledTimes(1);
        expect(secondFinished).toBe(false);

        releaseSetup();
        await Promise.all([first, second]);
    });

    test('failed initialization can be retried', async () => {
        const setup = jest.fn().mockRejectedValueOnce(new Error('load failed')).mockResolvedValueOnce(undefined);
        const initialize = createInitializer(setup);

        await expect(initialize()).rejects.toThrow('load failed');
        await expect(initialize()).resolves.toBeUndefined();
        expect(setup).toHaveBeenCalledTimes(2);
    });

    test('listener disposer removes the registered callback', () => {
        const listeners = createListenerRegistry<(event: number) => void>();
        const callback = jest.fn();
        const dispose = listeners.add(callback);

        listeners.emit(1);
        dispose();
        listeners.emit(2);

        expect(callback).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith(1);
    });

    test('computation cleanup drops the table before releasing the connection and input file', async () => {
        const calls: string[] = [];
        const connection = {
            async query(sql: string) {
                calls.push(sql);
            },
            async close() {
                calls.push('close');
            },
        };
        const database = {
            async dropFile(fileName: string) {
                calls.push(`dropFile:${fileName}`);
            },
        };

        await cleanupComputation(connection, database, 'input.json', 'table_name');

        expect(calls).toEqual(['DROP TABLE IF EXISTS "table_name"', 'close', 'dropFile:input.json']);
    });

    test('failed table loading rolls back the table, connection, and input file without masking the insert error', async () => {
        const calls: string[] = [];
        const connection = {
            async insertJSONFromPath() {
                calls.push('insert');
                throw new Error('insert failed');
            },
            async query(sql: string) {
                calls.push(sql);
            },
            async close() {
                calls.push('close');
            },
        };
        const database = {
            async registerFileText() {
                calls.push('register');
            },
            async dropFile(fileName: string) {
                calls.push(`dropFile:${fileName}`);
            },
        };

        await expect(loadJSONTable(connection, database, 'input.json', 'table_name', [{ value: 1 }], true)).rejects.toThrow('insert failed');
        expect(calls).toEqual(['register', 'insert', 'DROP TABLE IF EXISTS "table_name"', 'close', 'dropFile:input.json']);
    });

    test('DuckDB provider emits updateList after a data source is ready', async () => {
        const connection = {
            async insertJSONFromPath() {},
            async query() {
                throw new Error('not used');
            },
            async close() {},
        };
        const database = {
            async registerFileText() {},
            async dropFile() {},
        };
        const provider = createDuckDBMemoryProvider({
            database,
            connection,
            compileQuery: () => 'SELECT 1',
            createInitialSpecs: () => '[]',
            eventTypes: { updateList: 1, updateMeta: 2, updateSpec: 4 },
        });
        const callback = jest.fn();
        provider.registerCallback(callback);

        const id = await provider.addDataSource([{ value: 1 }], [], 'dataset');

        expect(callback).toHaveBeenCalledWith(1, '');
        await expect(provider.getDataSourceList()).resolves.toEqual([{ id, name: 'dataset' }]);
    });

    test('result conversion handles a real DuckDB Arrow table', async () => {
        const database = await openDatabase();
        const connection = database.connect();
        try {
            const table = connection.query(
                "SELECT NULL AS nullable, DATE '2024-01-02' AS date_value, [1, 2] AS list_value, struct_pack(label := 'value') AS struct_value, 12.34::DECIMAL(10, 2) AS decimal_value",
            );
            expect(transformData(table)).toEqual([
                {
                    nullable: null,
                    date_value: Date.UTC(2024, 0, 2),
                    list_value: [1, 2],
                    struct_value: { label: 'value' },
                    decimal_value: 12.34,
                },
            ]);
        } finally {
            connection.close();
        }
    });

    test('column types come from every row', () => {
        const nullable = true;
        expect(
            getJSONColumns([
                { int: 1, float: 1, big: 2 ** 60, flag: null, text: null, mixed: 1, at: new Date(0), empty: null },
                { int: null, float: 1.5, big: 1, flag: true, text: '2024-01-02', mixed: 'x', at: null, empty: undefined, late: NaN },
            ]),
        ).toEqual([
            { name: 'int', sqlType: 'int64', nullable },
            { name: 'float', sqlType: 'double', nullable },
            { name: 'big', sqlType: 'double', nullable },
            { name: 'flag', sqlType: 'bool', nullable },
            { name: 'text', sqlType: 'utf8', nullable },
            { name: 'mixed', sqlType: 'utf8', nullable },
            { name: 'at', sqlType: 'utf8', nullable },
            { name: 'empty', sqlType: 'int64', nullable },
            { name: 'late', sqlType: 'int64', nullable },
        ]);
    });

    test('integers whose sum a number cannot hold exactly are loaded as doubles, so that sums stay numbers', () => {
        const rows = Array.from({ length: 2000 }, (_, i) => ({ big: 5e12 + i, small: i }));
        expect(getJSONColumns(rows)).toMatchObject([
            { name: 'big', sqlType: 'double' },
            { name: 'small', sqlType: 'int64' },
        ]);
    });

    test('types are left to detection when a schema cannot describe the rows', async () => {
        expect(getJSONColumns([])).toBeUndefined();
        expect(getJSONColumns([{}])).toBeUndefined();
        expect(getJSONColumns([['a', 1]])).toBeUndefined();
        expect(getJSONColumns([{ '': 1, value: 2 }])).toBeUndefined();

        await expect(loadAndRead([{ '': 1, value: 2 }], 'SELECT "value" FROM "data"')).resolves.toEqual([{ value: 2 }]);
    });

    test.each(['abc', '007', '2024-01-02', '2024-01-02T03:04:05.678Z'])('a text column that starts with 2000 nulls loads: %s', async (text) => {
        const data = [...Array.from({ length: 2000 }, () => ({ text: null as string | null })), { text }];

        await expect(loadAndRead(data, 'SELECT "text" FROM "data" WHERE "text" IS NOT NULL')).resolves.toEqual([{ text }]);
    });

    test('numbers and booleans keep their values', async () => {
        const data = [
            { int: 2 ** 52, big: 2 ** 60, huge: 1e300, small: 1, flag: true },
            { int: -5, big: 3, huge: null, small: 0.1, flag: false },
            { int: null, big: 1e20, huge: 2, small: -1e-7, flag: null },
        ];

        await expect(loadAndRead(data)).resolves.toEqual(data);
        await expect(loadAndRead(data, 'SELECT "int" / 2 AS half, "int" || \'\' AS label FROM "data" WHERE "int" = -5')).resolves.toEqual([
            { half: -2.5, label: '-5' },
        ]);
    });

    test('dates, lists, objects, mixed values and absent keys load', async () => {
        const at = new Date('2024-01-02T03:04:05.678Z');
        const data = [
            { at, list: ['x', 'y'], numbers: [1, 2.5], object: { b: 1 }, mixed: 'x' },
            { list: [], object: { c: { d: ['2024-01-02'] } }, mixed: 1, late: 'text' },
            { at: null, numbers: null, mixed: { b: true } },
        ];

        await expect(loadAndRead(data)).resolves.toEqual([
            { at: at.toISOString(), list: ['x', 'y'], numbers: [1, 2.5], object: { b: 1, c: null }, mixed: 'x', late: null },
            { at: null, list: [], numbers: null, object: { b: null, c: { d: ['2024-01-02'] } }, mixed: '1', late: 'text' },
            { at: null, list: null, numbers: null, object: null, mixed: '{"b":true}', late: null },
        ]);
    });

    test('open-range correction only changes generated WHERE predicates', () => {
        const payload = {
            workflow: [
                { type: 'filter' as const, filters: [{ fid: 'value', rule: { type: 'range' as const, value: [2, null] as [number, null] } }] },
            ],
        };
        const sql = 'SELECT "value" > 2 AS "comparison" FROM "data" WHERE "value" > 2';

        expect(correctOpenRangeSQL(sql, payload)).toBe('SELECT "value" > 2 AS "comparison" FROM "data" WHERE "value" >= 2');
        expect(correctOpenRangeSQL('SELECT * FROM "data" WHERE ("value" > 2)', payload)).toBe('SELECT * FROM "data" WHERE ("value" >= 2)');
    });
});
