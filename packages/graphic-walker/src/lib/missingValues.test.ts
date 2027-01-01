import type { IComputationFunction, IExpression, IRow } from '../interfaces';
import { getRange, getSample, getTemporalRange, profileQuantitativeField } from '../computation';
import { execExpression } from './execExp';
import { filter } from './filter';
import { aggregate } from './op/aggregate';
import { sortBy } from './sort';
import { expr, getSQLItemAnalyticType, parseSQLExpr } from './sql';
import { transformData } from './transform';
import { queryView } from './viewQuery';

jest.mock('lodash-es', () => jest.requireActual('lodash'));

/** The client engine without its web workers. */
const serviceOf =
    (data: IRow[]): IComputationFunction =>
    async ({ workflow, limit, offset = 0 }) => {
        let rows = data;
        for (const step of workflow) {
            if (step.type === 'filter') rows = filter(rows, step.filters);
            if (step.type === 'transform') rows = await transformData(rows, step.transform);
            if (step.type === 'view') rows = step.query.reduce(queryView, rows);
            if (step.type === 'sort') rows = sortBy(rows, step.by, step.sort);
        }
        return rows.slice(offset, limit && limit > 0 ? offset + limit : undefined);
    };
const rowsOf = (values: unknown[]): IRow[] => values.map((x, id) => ({ id, x }));

const AGGREGATORS = ['sum', 'mean', 'median', 'min', 'max', 'variance', 'stdev', 'count', 'distinctCount'] as const;
const aggregateAll = (values: unknown[]) =>
    aggregate(rowsOf(values), { op: 'aggregate', groupBy: [], measures: AGGREGATORS.map((agg) => ({ field: 'x', agg, asFieldKey: agg })) })[0];

describe('aggregators', () => {
    test('skip missing values; count still counts rows', () => {
        expect(aggregateAll([10, null, 20, undefined, 30])).toMatchObject({ sum: 60, mean: 20, median: 20, min: 10, max: 30, count: 5 });
        expect(aggregateAll([-5, null, -2])).toMatchObject({ min: -5, max: -2 });
        expect(aggregateAll([1, null, 3])).toMatchObject({ variance: 1, stdev: 1, distinctCount: 3 });
    });
    test('have no result for a group without values', () => {
        expect(aggregateAll([null, null])).toEqual({
            sum: null,
            mean: null,
            median: null,
            min: null,
            max: null,
            variance: null,
            stdev: null,
            count: 2,
            distinctCount: 1,
        });
    });
    test('add digits held as text instead of joining them, and compare text', () => {
        expect(aggregateAll(['1', '2'])).toMatchObject({ sum: 3, mean: 1.5 });
        expect(aggregateAll(['N/A', 5, 10])).toMatchObject({ min: 5, max: 10 });
        expect(aggregateAll(['2024-02-01', '2024-01-01'])).toMatchObject({ min: '2024-01-01', max: '2024-02-01' });
    });
    test('group missing values together, apart from empty text', () => {
        const rows = [{ g: null, v: 1 }, { g: '', v: 2 }, { v: 4 }, { g: 'null', v: 8 }] as IRow[];
        const sums = (groupBy: string[]) =>
            aggregate(rows, { op: 'aggregate', groupBy, measures: [{ field: 'v', agg: 'sum', asFieldKey: 's' }] }).map((r) => r.s);
        expect(sums(['g'])).toEqual([5, 2, 8]);
        expect(sums(['g', 'none'])).toEqual([5, 2, 8]);
        const pairs = [{ a: 'x1:', b: 'y' }, { a: 'x', b: '1:y' }, { a: 'x', b: '1:y' }];
        expect(aggregate(pairs, { op: 'aggregate', groupBy: ['a', 'b'], measures: [{ field: '*', agg: 'count', asFieldKey: 'n' }] }).map((r) => r.n)).toEqual([1, 2]);
    });
});

test('sorting puts missing values last in both directions and orders zeros', () => {
    const sorted = (direction: 'ascending' | 'descending') => sortBy(rowsOf([3, null, 0, -1, 10, null, 2]), ['x'], direction).map((r) => r.x);
    expect(sorted('ascending')).toEqual([-1, 0, 2, 3, 10, null, null]);
    expect(sorted('descending')).toEqual([10, 3, 2, 0, -1, null, null]);
});

test('a missing value is in no range and matches no pattern', () => {
    const kept = (rule: any) => filter(rowsOf([1, null, 9]), [{ fid: 'x', rule }]).map((r) => r.x);
    expect(kept({ type: 'range', value: [-5, 5] })).toEqual([1]);
    expect(kept({ type: 'range', value: [null, 5] })).toEqual([1]);
    expect(kept({ type: 'temporal range', value: [null, 5], offset: 0 })).toEqual([1]);
    expect(kept({ type: 'regexp', value: 'null' })).toEqual([]);
    expect(kept({ type: 'one of', value: [null] })).toEqual([null]);
});

describe('expressions', () => {
    const run = async (op: IExpression['op'], values: unknown[], num?: number) =>
        (await execExpression({ op, as: 'y', num, params: [{ type: 'field', value: 'x' }] }, { x: values })).y;

    test('bins span the values that are present', async () => {
        expect(await run('bin', [10, null, 20, 30], 2)).toEqual([[10, 20], null, [20, 30], [20, 30]]);
        expect(await run('bin', [5, null, 5], 2)).toEqual([[5, 5], null, [5, 5]]);
        expect(await run('bin', [null, null], 2)).toEqual([null, null]);
    });
    test('ranks and logarithms leave them out', async () => {
        expect(await run('binCount', [10, null, 20, 30, null, -5], 2)).toEqual([1, null, 2, 2, null, 1]);
        expect(await run('log10', [10, null, 100])).toEqual([1, null, 2]);
    });
    test('calculating with a missing value gives a missing value', () => {
        const data = { x: [10, null, 20] };
        expect(expr('x + 1', data)).toEqual([11, null, 21]);
        expect(expr('-x', data)).toEqual([-10, null, -20]);
        expect(expr('case when x < 15 then 1 else 0 end', data)).toEqual([1, 0, 0]);
        expect(expr('count(*)', data)).toBe(3);
        expect(expr('count(x)', data)).toBe(2);
        expect(expr('mean(x * 2)', data)).toBe(30);
    });
    test('missing values can be found and replaced', () => {
        const data = { x: [10, null, 20], y: [1, 2, 3] };
        expect(expr('coalesce(x, y, 0)', data)).toEqual([10, 2, 20]);
        expect(expr('sum(coalesce(x, 0) + 1)', data)).toBe(33);
        expect(expr('x is null', data)).toEqual([false, true, false]);
        expect(expr('x is not null', data)).toEqual([true, false, true]);
    });
    test('an expression with one value per group is told from one per row', () => {
        const isAggregate = (sql: string) => getSQLItemAnalyticType(parseSQLExpr(sql), [])[1];
        expect(['sum(x)', 'coalesce(sum(x), 0)', '0 + sum(x)', 'count(*)', 'sum(x) / sum(y)'].map(isAggregate)).toEqual([true, true, true, true, true]);
        expect(['x', 'coalesce(x, 0)', 'x - median(x)', '1'].map(isAggregate)).toEqual([false, false, false, false]);
    });
    test('the median does not reorder the column it reads', () => {
        const data = { x: [30, 10, 20] };
        expect(expr('x - median(x)', data)).toEqual([10, -10, 0]);
        expect(data.x).toEqual([30, 10, 20]);
    });
    test('no rows, no error', async () => {
        expect(await transformData([], [{ key: 'y', expression: { op: 'one', as: 'y', params: [] } }])).toEqual([]);
    });
});

describe('field statistics', () => {
    test('the format of a field is read from a value, wherever it is', async () => {
        expect(await getSample(serviceOf(rowsOf([null, null, '2024-01-01'])), 'x')).toBe('2024-01-01');
        expect(await getSample(serviceOf(rowsOf([0, 1])), 'x')).toBe(0);
        expect(await getSample(serviceOf(rowsOf([null])), 'x')).toBeNull();
        expect(await getSample(serviceOf([]), 'x')).toBeUndefined();
    });
    test('ranges', async () => {
        const [min, max, format] = await getTemporalRange(serviceOf(rowsOf([null, '2024-01-01', '2024-02-01'])), 'x', 0);
        expect([min, max, format]).toEqual([Date.UTC(2024, 0, 1), Date.UTC(2024, 1, 1), '%Y-%m-%d']);
        expect((await getTemporalRange(serviceOf(rowsOf([null])), 'x', 0)).slice(0, 2)).toEqual([0, 0]);
        expect(await getRange(serviceOf(rowsOf([100, null, 120])), 'x')).toEqual([100, 120]);
        expect(await getRange(serviceOf(rowsOf([null])), 'x')).toEqual([0, 0]);
    });
    test('time ranges and filters compare instants, preserving the original offset strings', async () => {
        const rows = rowsOf(['2024-03-01T00:15:00+02:00', '2024-02-29T18:45:00-0330', '2024-02-29T22:15:00.001Z', null]);
        const instant = Date.UTC(2024, 1, 29, 22, 15);
        for (const offset of [120, -345]) {
            const [min, max] = await getTemporalRange(serviceOf(rows), 'x', offset);
            expect([min, max]).toEqual([instant, instant + 1]);
            const matches = filter(rows, [{ fid: 'x', rule: { type: 'temporal range', offset, value: [instant, instant] } }]);
            expect(matches).toEqual(rows.slice(0, 2));
        }
    });
    test('the profile of a number field describes its values only', async () => {
        const profile = await profileQuantitativeField(serviceOf(rowsOf([100, 110, null, 120, null])), 'x');
        expect(profile).toMatchObject({ min: 100, max: 120, total: 3, mean: 110 });
        expect((await profileQuantitativeField(serviceOf(rowsOf([null])), 'x')).binValues).toEqual([]);
    });
});
