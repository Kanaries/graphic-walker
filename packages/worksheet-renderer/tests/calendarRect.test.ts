import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { buildModel } from '../src/model';
import { sceneToSVG } from '../src/vegaBackend';
import { worksheetImageGrid } from '../src/imageExport';
import { lightTheme } from '../src/color';
import { scaleInsets } from '../src/layout';
import { field, concat, nest, type AxisScaleOptions, type TimeUnit, type WorksheetSpec } from '../src/types';
import { fields, fullScene, model, near, reference, type Model } from './helpers';

const day = 86_400_000;
const jan = Date.UTC(2024, 0, 1), feb = Date.UTC(2024, 1, 1), mar = Date.UTC(2024, 2, 1), apr = Date.UTC(2024, 3, 1);
const rows = [jan, feb, mar].map((date, i) => ({ date, value: i + 1, cat: String(i), bin: [i, i + 1] }));
const chart = (axis: 'x' | 'y', unit: TimeUnit = 'month', scale?: AxisScaleOptions, other = 'sum'): WorksheetSpec => ({
    kind: 'worksheet', specVersion: 2, mark: 'rect', rectFromBaseline: true,
    instances: {
        ...fields(['cat', 'group'], { sum: ['value', 'sum'], count: ['value', 'count'] }),
        date: { id: 'date', field: 'date', label: 'Date', scale: 'time', display: 'continuous', timeUnit: unit },
        year: { id: 'year', field: 'year', label: 'Year', scale: 'time', display: 'continuous', timeUnit: 'year' },
        bin: { id: 'bin', field: 'bin', label: 'Bin', scale: 'bin', display: 'continuous' },
    },
    columns: field(axis === 'x' ? 'date' : other), rows: field(axis === 'y' ? 'date' : other),
    scales: axis === 'x' ? { columns: scale } : { rows: scale },
});
const marks = (m: Model) => fullScene(m).items.filter(item => item.kind === 'rect' && item.selection);
const span = (m: Model, axis: 'x' | 'y') => {
    const leaf = (axis === 'x' ? m.columns : m.rows).leaves[0];
    const { start, end } = scaleInsets(leaf);
    return { leaf, inner: leaf.size - start - end, inset: axis === 'x' ? start : end };
};
const bounds = (m: Model, axis: 'x' | 'y') => marks(m).map(item => [
    item[axis] - (axis === 'x' ? m.frame.left : m.frame.top), axis === 'x' ? item.width! : item.height!,
]);
const check = (actual: number[][], expected: number[][]) => {
    assert.equal(actual.length, expected.length);
    actual.forEach((a, i) => a.forEach((v, j) => assert.ok(near(v, expected[i][j], 1e-6), `${v} != ${expected[i][j]}`)));
};

for (const axis of ['x', 'y'] as const) {
    test(`${axis} drilled rectangles occupy complete periods, including leap February and an empty month`, async () => {
        for (const other of ['sum', 'cat', 'bin']) {
            const m = await model(chart(axis, 'month', undefined, other), [rows[0], rows[2]]);
            const { leaf, inner, inset } = span(m, axis);
            assert.deepEqual(leaf.scale!.domain, [jan, apr]);
            const px = inner / 91;
            const extents = [[inset, px * 31], [inset + px * 60, px * 31]];
            check(bounds(m, axis), axis === 'x' ? extents : extents.reverse());
            assert.deepEqual(marks(m).map(r => r.selection!.values.date), [jan, mar]);
            assert.match(marks(m)[1].tooltip!, /2024-03/);
        }
    });

    test(`${axis} period rectangles use signed pixel ranges with no inter-month gap`, async () => {
        for (const reverse of [true, false]) {
            const m = await model(chart(axis, 'month', { range: reverse ? [101, 10] : [10, 101] }), rows);
            const expected = [[10.5, 31], [41.5, 29], [70.5, 31]];
            check(bounds(m, axis), reverse ? expected.reverse() : expected);
        }
        const clipped = await model(chart(axis, 'month', { range: [-10, 81] }), rows);
        check(bounds(clipped, axis), [[0, 21.5], [21.5, 29], [50.5, 31]]);
        const collapsed = await model(chart(axis, 'month', { range: [40, 40] }), rows);
        check(bounds(collapsed, axis), Array(3).fill([40.375, .25]));
    });

    test(`${axis} fixed and zoomed windows clip crossing periods and omit periods touching only a boundary`, async () => {
        const plan = compileWorksheet(chart(axis));
        const results = await executePlan(plan, reference(rows));
        const original = buildModel(plan, results);
        const key = span(original, axis).leaf.scale!.key!;
        const min = feb + 14 * day, max = mar + 15 * day;
        for (const [a, b] of [[min, max], [max, min]]) {
            const fixed = await model(chart(axis, 'month', { min: a, max: b }), rows);
            const { leaf, inner, inset } = span(fixed, axis);
            assert.deepEqual(leaf.scale!.domain, [a, b]);
            const extents = [[inset, inner / 2], [inset + inner / 2, inner / 2]];
            check(bounds(fixed, axis), (axis === 'x') === (a < b) ? extents : extents.reverse());
        }
        const zoom = (a: number, b: number) => buildModel(plan, results, undefined, undefined, { [key]: [a, b] });
        const sliced = zoom(min, max);
        assert.deepEqual(marks(sliced).map(p => p.selection!.values.date), [feb, mar]);
        const only = zoom(feb, mar);
        assert.deepEqual(marks(only).map(p => p.selection!.values.date), [feb]);
        const { inset, inner } = span(only, axis);
        check(bounds(only, axis), [[inset, inner]]);
        assert.deepEqual(span(only, axis).leaf.scale!.full, [jan, apr]);
        assert.deepEqual(bounds(buildModel(plan, results), axis), bounds(original, axis));
    });
}

test('single periods follow the display calendar at every unit, including a 53-week ISO year', async () => {
    for (const [unit, first, last] of [
        ['year', jan, Date.UTC(2025, 0, 1)], ['quarter', jan, apr], ['month', feb, mar],
        ['week', jan - day, jan + 6 * day], ['iso_week', jan, jan + 7 * day],
        ['iso_year', Date.UTC(2019, 11, 30), Date.UTC(2021, 0, 4)],
        ['day', feb, feb + day], ['hour', jan, jan + 3_600_000],
        ['minute', jan, jan + 60_000], ['second', jan, jan + 1_000],
    ] as const) for (const shift of [-8, 0, 9]) {
        const spec = chart('x', unit);
        const offset = shift * 3_600_000;
        spec.instances.date.timeOffset = offset;
        const date = (unit === 'iso_year' ? Date.UTC(2020, 0, 1) : first) - offset;
        const m = await model(spec, [{ date, value: 4 }]);
        const { leaf, inner, inset } = span(m, 'x');
        assert.deepEqual(leaf.scale!.domain, [first, last], unit);
        check(bounds(m, 'x'), [[inset, inner]]);
        assert.equal(marks(m)[0].selection!.values.date, date);
    }
});

test('two calendar fields use their own edges and keep source predicates without a shared baseline', async () => {
    const year = Date.UTC(2024, 0, 1);
    const m = await model(chart('x', 'month', { range: [20, 111] }, 'year'), rows.map(row => ({ ...row, year })));
    const { inner, inset, leaf } = span(m, 'y');
    assert.deepEqual(leaf.scale!.domain, [jan, Date.UTC(2025, 0, 1)]);
    check(bounds(m, 'x'), [[20.5, 31], [51.5, 29], [80.5, 31]]);
    check(bounds(m, 'y'), Array(3).fill([inset, inner]));
    assert.deepEqual(marks(m)[1].selection!.values, { date: feb, year });
});

test('non-drilled dates retain their baseline, and compact cells stay compact', async () => {
    const spec = chart('x');
    const compact = await model({ ...spec, rectFromBaseline: false }, rows);
    check(bounds(compact, 'x').map(pair => [pair[1]]), [[10], [10], [10]]);
    const exact = await model({ ...spec, instances: { ...spec.instances, date: { ...spec.instances.date, timeUnit: undefined } } }, rows);
    assert.deepEqual(span(exact, 'x').leaf.scale!.domain, [jan, mar]);
    const [first, , last] = marks(exact);
    assert.equal(first.width, 1);
    assert.ok(near(last.width!, span(exact, 'x').inner));
});

test('periods within a repeated chart and exported cells retain the same date domain', async () => {
    const plan = compileWorksheet({ ...chart('x'), rows: concat(field('sum'), field('count')), columns: nest(field('group'), field('date')) });
    const results = await executePlan(plan, reference(rows.map((r, i) => ({ ...r, group: i === 1 ? 'b' : 'a' }))));
    const m = buildModel(plan, results);
    for (const leaf of m.columns.leaves) assert.deepEqual(leaf.scale!.domain, [jan, apr]);
    assert.equal(marks(m).length, 6);
    const images = await worksheetImageGrid(m, results, lightTheme, 'svg');
    assert.equal(images.charts.length, 2);
    for (const image of images.charts) assert.doesNotMatch(image.data, /NaN|Infinity/);
});

test('dates at the representable calendar limits and missing values never create nonfinite paths', async () => {
    for (const date of [8.64e15, -8.64e15]) {
        const m = await model(chart('x'), [{ date, value: 1 }, { date: null, value: 8 }]);
        assert.ok(span(m, 'x').leaf.scale!.domain.every(t => Number.isFinite(new Date(t).getTime())));
        assert.doesNotMatch(await sceneToSVG(fullScene(m)), /NaN|Infinity/);
        assert.equal(marks(m).length, 1);
    }
});

test('a period touching a fractional facet boundary cannot leave a phantom hit target', async () => {
    for (const [axis, reversed, i] of [['x', false, 37], ['x', true, 36], ['y', false, 1], ['y', true, 3]] as const) {
        const month = 1 + i % 5, lo = Date.UTC(2024, month, 1), hi = Date.UTC(2024, month + 1, 1);
        const domain = reversed ? { min: hi, max: lo } : { min: lo, max: hi };
        const records = ['G', 'H', 'I'].flatMap(group =>
            Array.from({ length: 7 }, (_, n) => ({ date: Date.UTC(2024, n, 1), value: n + 7, group })));
        const m = await model({ ...chart(axis, 'month', domain), [axis === 'x' ? 'columns' : 'rows']: nest(field('group'), field('date')),
            pane: { width: 75 + i / 7, height: 65 + i / 11 }, scaleScope: 'pane' }, records);
        assert.deepEqual(marks(m).map(p => p.selection!.values.date), [lo, lo, lo]);
    }
});

test('a display offset outside the supported calendar is omitted without contaminating a valid period', async () => {
    for (const sign of [1, -1]) {
        const spec = chart('x', 'hour');
        spec.instances.date.timeOffset = sign * 3_600_000;
        const m = await model(spec, [{ date: sign * 8.64e15, value: 1 }, { date: jan, value: 4 }]);
        assert.deepEqual(marks(m).map(p => p.selection!.values.date), [jan]);
        assert.deepEqual(span(m, 'x').leaf.scale!.domain, [jan + sign * 3_600_000, jan + (sign + 1) * 3_600_000]);
        assert.doesNotMatch(await sceneToSVG(fullScene(m)), /NaN|Infinity/);
    }
});

test('weeks in the earliest representable year have valid tick coordinates and labels', async () => {
    for (const unit of ['week', 'iso_week', 'iso_year', 'year', 'quarter', 'month'] as const) {
        const m = await model(chart('x', unit), [{ date: -8.64e15, value: 1 }]);
        assert.equal(marks(m).length, 1);
        const { scale } = span(m, 'x').leaf;
        assert.ok(scale!.ticks.every(t => Number.isFinite(new Date(t).getTime())));
        assert.doesNotMatch(scale!.labels!.join(' '), /NaN|Infinity/);
        assert.doesNotMatch(await sceneToSVG(fullScene(m)), /NaN|Infinity/);
    }
});

test('a reversed eighth-pixel period keeps a target in its interval only when it intersects the pane', async () => {
    const dates = Array.from({ length: 3 }, (_, i) => ({ date: jan + i * day, value: i + 1 }));
    for (const axis of ['x', 'y'] as const) {
        const periods = (count: number, start: number) => {
            const end = start + count / 8;
            return model(chart(axis, 'day', { range: axis === 'x' ? [end, start] : [start, end] }), dates.slice(0, count));
        };
        for (const count of [1, 3]) {
            const expected = Array.from({ length: count }, (_, i) => [10 + i / 8 - 1 / 16, .25]);
            check(bounds(await periods(count, 10), axis), axis === 'x' ? expected.reverse() : expected);
            assert.equal(marks(await periods(count, -count / 8)).length, 0);
        }
        const crossing = await periods(3, -.125);
        assert.equal(marks(crossing).length, 2);
        assert.deepEqual(marks(crossing).map(p => p.selection!.values.date), axis === 'x' ? [jan, jan + day] : [jan + day, jan + 2 * day]);
    }
});

test('a reversed subpixel day stays visible just above and below an eighth of a pixel', async () => {
    const days = Array.from({ length: 3 }, (_, i) => ({ date: jan + i * day, value: 2 }));
    for (const axis of ['x', 'y'] as const) for (const step of [.12, .13]) {
        const end = 10 + step * days.length;
        const spec = chart(axis, 'day', { range: axis === 'x' ? [end, 10] : [10, end] });
        for (const mark of ['rect', 'bar'] as const) {
            const m = await model({ ...spec, mark }, days);
            const expected = days.map((_, i) => [10 + (i + .5) * step - .125, .25]);
            check(bounds(m, axis), axis === 'x' ? expected.reverse() : expected);
        }
    }
});

test('an explicit pixel range cannot move a neighbouring month into a one-month pane', async () => {
    for (const axis of ['x', 'y'] as const) for (const reversed of [false, true]) {
        const size = span(await model(chart(axis), rows), axis).leaf.size;
        const m = await model(chart(axis, 'month', { min: feb, max: mar, range: reversed ? [size, 0] : [0, size] }), rows);
        assert.deepEqual(marks(m).map(p => p.selection!.values.date), [feb]);
    }
});

test('a vertical month at pixel zero is outside a fractional-height row facet', async () => {
    const records = ['G', 'H', 'I'].flatMap(group => rows.map(row => ({ ...row, group })));
    for (const height of [400 / 3, 437 / 3, 449 / 3]) {
        const m = await model({ ...chart('y', 'month', { min: feb, max: mar, range: [undefined, 0] }),
            rows: nest(field('group'), field('date')), pane: { width: 160, height }, scaleScope: 'pane' }, records);
        assert.deepEqual(marks(m).map(p => p.selection!.values.date), [feb, feb, feb]);
    }
});
