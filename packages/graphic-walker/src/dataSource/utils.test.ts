import { columnPaths, dropBlankTail, transData } from './utils';

/** The imported rows by column name, since the stored ids say nothing. */
const importRows = (rows: unknown[]) => {
    const { dataSource, fields } = transData(rows);
    return dataSource.map((row) => Object.fromEntries(fields.map((f) => [f.name, row[f.fid]])));
};

test('fields get a safe id and keep their name', () => {
    const { fields } = transData([{ 'a.b "c"': '1', 日期: '2024/1/5' }]);
    expect(fields).toEqual([
        expect.objectContaining({ fid: 'gwc_0', key: 'gwc_0', name: 'a.b "c"', basename: 'a.b "c"', path: ['a.b "c"'], offset: undefined }),
        expect.objectContaining({ fid: 'gwc_1', name: '日期', semanticType: 'temporal', offset: new Date().getTimezoneOffset() }),
    ]);
    expect(fields.some((f) => 'geoRole' in f)).toBe(false);
});

test('empty cells are not zeros', () => {
    expect(importRows([{ v: '10' }, { v: '' }, { v: '20' }])).toEqual([{ v: 10 }, { v: null }, { v: 20 }]);
});

test('a column that the first record leaves out is imported', () => {
    expect(importRows([{ a: 1 }, { a: 2, b: 3 }])).toEqual([
        { a: 1, b: null },
        { a: 2, b: 3 },
    ]);
});

describe('nested records', () => {
    test('may be missing in some rows, first or later', () => {
        expect(importRows([{ a: { b: 1, c: 'x' } }, { a: null }, {}])).toEqual([
            { 'a.b': 1, 'a.c': 'x' },
            { 'a.b': null, 'a.c': null },
            { 'a.b': null, 'a.c': null },
        ]);
        expect(importRows([{ a: null }, { a: { b: 1 } }])).toEqual([{ 'a.b': null }, { 'a.b': 1 }]);
    });
    test('next to plain values in the same place lose neither', () => {
        expect(importRows([{ a: 'text' }, { a: { b: 1 } }])).toEqual([
            { a: 'text', 'a.b': null },
            { a: null, 'a.b': 1 },
        ]);
    });
    test('columns of one record stay together', () => {
        expect(columnPaths([{ a: { b: 1 }, z: 1 }, { a: { c: 1 } }])).toEqual([['a', 'b'], ['a', 'c'], ['z']]);
    });
});

test('lists are kept as they are', () => {
    expect(importRows([{ a: [1] }, { a: [2, 3] }])).toEqual([{ a: [1] }, { a: [2, 3] }]);
});

test('nothing to import', () => {
    expect(transData([])).toEqual({ dataSource: [], fields: [], notices: {} });
    expect(transData([1, null, 'x']).fields).toEqual([]);
});

test('a file may use the names that JavaScript objects have', () => {
    const rows: unknown[] = [
        { driver: 'Hamilton', constructor: 'Mercedes' },
        { driver: 'Max', constructor: null, toString: 'x' },
    ];
    expect(importRows(rows)).toEqual([
        { driver: 'Hamilton', constructor: 'Mercedes', toString: null },
        { driver: 'Max', constructor: null, toString: 'x' },
    ]);
    expect(importRows([{ d: { length: 10 } }, { d: [] }, { d: 'N/A' }]).map((r) => r['d.length'])).toEqual([10, null, null]);
});

test('rows can be lists of cells', () => {
    expect(importRows([['a', 1], ['b', 2]])).toEqual([
        { 0: 'a', 1: 1 },
        { 0: 'b', 1: 2 },
    ]);
});

test('records keyed by ids stay one column', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: i, reactions: { [`u${i}`]: 1 } }));
    const imported = importRows(rows);
    expect(Object.keys(imported[0])).toEqual(['id', 'reactions']);
    expect(imported[7].reactions).toBe('{"u7":1}');
    const wide = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`k${i}`, i]));
    expect(columnPaths([{ wide }, { wide }])).toHaveLength(150);
});

test('questions about a column are reported by its id', () => {
    expect(transData([{ n: 1, d: '01/02/2024' }]).notices).toEqual({ gwc_1: [{ type: 'ambiguous_date', order: 'mdy', sample: '01/02/2024' }] });
});

test('only the line break at the end of a single-column file is dropped, not its missing values', () => {
    expect(dropBlankTail([{ v: '1' }, { v: '' }, { v: '' }, { v: '' }])).toEqual([{ v: '1' }, { v: '' }, { v: '' }]);
    expect(dropBlankTail([])).toEqual([]);
    const wide = [{ a: '1', b: '2' }, { a: '', b: '' }];
    expect(dropBlankTail(wide)).toBe(wide);
});
