import { execExpression } from './execExp';
import { queryView } from './viewQuery';

test('transform bin excludes missing values from the bounds', async () => {
    const result = await execExpression(
        { op: 'bin', as: 'b', params: [{ type: 'field', value: 'x' }], num: 5 },
        { x: [10, null, 20, undefined] }
    );

    expect(result.b).toStrictEqual([[10, 12], null, [18, 20], null]);
});

test('view bin excludes missing values from negative bounds', () => {
    const result = queryView([{ x: -20 }, { x: null }, { x: -10 }, {}], {
        op: 'bin',
        binBy: 'x',
        newBinCol: 'b',
        binSize: 5,
    });

    expect(result).toStrictEqual([{ x: -20, b: [-20, -18] }, { x: null, b: null }, { x: -10, b: [-12, -10] }, { b: null }]);
});

test('view bin preserves a constant interval and missing bins', () => {
    const query = { op: 'bin' as const, binBy: 'x', newBinCol: 'b', binSize: 5 };

    expect(queryView([{ x: 2 }, { x: 2 }, { x: null }], query)).toStrictEqual([{ x: 2, b: [2, 2] }, { x: 2, b: [2, 2] }, { x: null, b: null }]);
    expect(queryView([{ x: null }, {}], query)).toStrictEqual([{ x: null, b: null }, { b: null }]);
});

test('aggregation preserves group value types and combines nullish keys', () => {
    const result = queryView(
        [{ c: null, v: 1 }, { c: '', v: 2 }, { c: 1, v: 4 }, { c: '1', v: 5 }, { v: 6 }],
        { op: 'aggregate', groupBy: ['c'], measures: [{ field: 'v', agg: 'sum', asFieldKey: 's' }] }
    );

    expect(result).toStrictEqual([{ c: null, s: 7 }, { c: '', s: 2 }, { c: 1, s: 4 }, { c: '1', s: 5 }]);
});

test('aggregation preserves compound group boundaries', () => {
    const result = queryView(
        [{ c: 'a___b', d: 'c', v: 6 }, { c: 'a', d: 'b___c', v: 7 }, { c: 'a___b', d: 'c', v: 2 }],
        { op: 'aggregate', groupBy: ['c', 'd'], measures: [{ field: 'v', agg: 'sum', asFieldKey: 's' }] }
    );

    expect(result).toStrictEqual([{ c: 'a___b', d: 'c', s: 8 }, { c: 'a', d: 'b___c', s: 7 }]);
});

test('aggregation groups equal bin intervals by value', () => {
    const bins = queryView([{ x: 0 }, { x: 1 }, { x: 4 }], { op: 'bin', binBy: 'x', newBinCol: 'b', binSize: 2 });
    const result = queryView(bins, { op: 'aggregate', groupBy: ['b'], measures: [{ field: 'x', agg: 'count', asFieldKey: 'count' }] });

    expect(result).toStrictEqual([{ b: [0, 2], count: 2 }, { b: [2, 4], count: 1 }]);
});

test('aggregation groups equal dates separately from their string representations', () => {
    const date = new Date('2026-01-01T00:00:00.000Z');
    const result = queryView(
        [{ c: date, v: 1 }, { c: new Date(date.getTime()), v: 2 }, { c: String(date), v: 3 }],
        { op: 'aggregate', groupBy: ['c'], measures: [{ field: 'v', agg: 'sum', asFieldKey: 's' }] }
    );

    expect(result).toStrictEqual([{ c: date, s: 3 }, { c: String(date), s: 3 }]);
});
