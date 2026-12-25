import type { IDataQueryWorkflowStep, IRow } from '../interfaces';
import { compareValues, sortBy } from '../lib/sort';
import { expr } from '../lib/sql';
import { toValuePredicate } from '../lib/filter';
import { executeWorkflow } from './executeWorkflow';

const sorted = (values: any[], direction: 'ascending' | 'descending' = 'ascending') =>
    sortBy(
        values.map((v, id) => ({ v, id })),
        ['v'],
        direction,
    );
const transform = (...sql: string[]): IDataQueryWorkflowStep => ({
    type: 'transform',
    transform: sql.map((value, i) => ({ key: `t${i}`, expression: { op: 'expr', as: `t${i}`, params: [{ type: 'sql', value }] } })),
});

describe('sorting', () => {
    test('zeros and empty text sort by their value', () => {
        expect(sorted([3, 0, -1, 0, 2]).map(({ v }) => v)).toEqual([-1, 0, 0, 2, 3]);
        expect(sorted(['b', '', 'a']).map(({ v }) => v)).toEqual(['', 'a', 'b']);
    });

    test('equal rows keep their order in both directions', () => {
        expect(sorted([0, 1, 0, 1, 0]).map(({ id }) => id)).toEqual([0, 2, 4, 1, 3]);
        expect(sorted([0, 1, 0, 1, 0], 'descending').map(({ id }) => id)).toEqual([1, 3, 0, 2, 4]);
    });

    test('NaN, null and undefined come last in both directions and keep their order', () => {
        const values = [undefined, NaN, Infinity, null, -5, NaN, 0];
        expect(sorted(values).map(({ v }) => v)).toEqual([-5, 0, Infinity, undefined, NaN, null, NaN]);
        expect(sorted(values, 'descending').map(({ v }) => v)).toEqual([Infinity, 0, -5, undefined, NaN, null, NaN]);
        expect(sorted(['z', null, 'a', undefined]).map(({ v }) => v)).toEqual(['a', 'z', null, undefined]);
        expect(sorted(['z', null, 'a', undefined], 'descending').map(({ v }) => v)).toEqual(['z', 'a', null, undefined]);
    });

    test('rows without the first key are ordered by the next one', () => {
        const rows = [{ a: null, b: 1 }, { a: 1, b: 1 }, { a: NaN, b: 3 }, { b: 2 }];
        expect(sortBy(rows, ['a', 'b'], 'descending')).toEqual([rows[1], rows[2], rows[3], rows[0]]);
    });

    test('comparing the other way round gives the opposite', () => {
        const values = [0, -0, 1, NaN, null, undefined, '', 'a', 'B', Infinity, true];
        for (const direction of [1, -1] as const) {
            for (const a of values) {
                for (const b of values) expect(Math.sign(compareValues(a, b, direction)) === -Math.sign(compareValues(b, a, direction))).toBe(true);
            }
        }
    });
});

test('a transform keeps columns that the first row does not have', async () => {
    const rows: IRow[] = [{ a: 1 }, { a: 2, b: 5 }, { a: 3, b: 6 }];
    const one: IDataQueryWorkflowStep = { type: 'transform', transform: [{ key: 'n', expression: { op: 'one', as: 'n', params: [] } }] };
    expect(await executeWorkflow(rows, { workflow: [one] })).toEqual([
        { a: 1, b: undefined, n: 1 },
        { a: 2, b: 5, n: 1 },
        { a: 3, b: 6, n: 1 },
    ]);
});

test('the median in an expression leaves the values in their rows', async () => {
    const rows = [{ v: 9 }, { v: 1 }, { v: 5 }];
    expect(await executeWorkflow(rows, { workflow: [transform('v - median(v)')] })).toEqual([
        { v: 9, t0: 4 },
        { v: 1, t0: -4 },
        { v: 5, t0: 0 },
    ]);
});

test('signs and negation work in expressions', () => {
    expect(expr('-a', { a: [1, -2] })).toEqual([-1, 2]);
    expect(expr('+a', { a: ['1', 2] })).toEqual([1, 2]);
    expect(expr('not a > 1', { a: [1, 2] })).toEqual([true, false]);
});

test('count(*) is the number of rows, and any other use of the star is the first column', () => {
    const rows = [{ v: 2 }, { note: null, v: 3 }, { note: undefined, v: 4 }];
    expect(expr('count(*)', rows)).toBe(3);
    expect(expr('count(*)', [{}, {}])).toBe(2);
    expect(expr('v / count(*)', { note: [undefined, null, 'x'], v: [3, 6, 9] })).toEqual([1, 2, 3]);
    expect(expr('count(*)', {})).toBe(0);
    expect(expr('count(note)', { note: [undefined, null, 'x'] })).toBe(1);
    expect(expr('sum(*)', { v: [3, 6, 9], w: [1, 1, 1] })).toBe(18);
});

test('a constant column falls in the first bin, and a missing value in none', async () => {
    const rows = [{ v: 2 }, { v: null }, { v: 2 }];
    const expected = [[2, 2], null, [2, 2]];
    const bin: IDataQueryWorkflowStep = {
        type: 'transform',
        transform: [{ key: 'b', expression: { op: 'bin', as: 'b', params: [{ type: 'field', value: 'v' }] } }],
    };
    expect((await executeWorkflow(rows, { workflow: [bin] })).map(({ b }) => b)).toEqual(expected);
    const viewBin: IDataQueryWorkflowStep = { type: 'view', query: [{ op: 'bin', binBy: 'v', newBinCol: 'b', binSize: 10 }] };
    expect((await executeWorkflow(rows, { workflow: [viewBin] })).map(({ b }) => b)).toEqual(expected);
});

test('no rows pass through every step', async () => {
    const workflow: IDataQueryWorkflowStep[] = [
        transform('missing + 1'),
        { type: 'view', query: [{ op: 'aggregate', groupBy: [], measures: [{ field: '*', agg: 'count', asFieldKey: 'n' }] }] },
    ];
    expect(await executeWorkflow([], { workflow })).toEqual([]);
});

test('an unknown step is skipped with a warning', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await executeWorkflow([{ a: 1 }], { workflow: [{ type: 'other' } as any] })).toEqual([{ a: 1 }]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
});

test.each([
    [undefined, undefined, [0, 1, 2, 3]],
    [1, 2, [1, 2]],
    [0, -1, [0, 1, 2, 3]],
    [2, 0, [2, 3]],
])('offset %s and limit %s', async (offset, limit, expected) => {
    const rows = [0, 1, 2, 3].map((v) => ({ v }));
    expect((await executeWorkflow(rows, { workflow: [], offset, limit })).map(({ v }) => v)).toEqual(expected);
});

test('a filter without a rule lets every value pass', () => {
    expect(toValuePredicate(null)(undefined)).toBe(true);
});

test('a conditional sum works for groups of any size', async () => {
    const rows = [
        { g: 'one', v: 3 },
        { g: 'two', v: 1 },
        { g: 'two', v: 5 },
    ];
    const measure = { field: 'sum(case when v > 2 then v else 0 end)', agg: 'expr' as const, asFieldKey: 's' };
    const workflow: IDataQueryWorkflowStep[] = [{ type: 'view', query: [{ op: 'aggregate', groupBy: ['g'], measures: [measure] }] }];
    expect(await executeWorkflow(rows, { workflow })).toEqual([
        { g: 'one', s: 3 },
        { g: 'two', s: 5 },
    ]);
});
