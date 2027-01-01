import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { buildModel } from '../src/model';
import { buildScene } from '../src/scene';
import { lightTheme } from '../src/color';
import { worksheetImageGrid } from '../src/imageExport';
import { field, nest, concat, type AxisScaleOptions, type WorksheetSpec } from '../src/types';
import { axesAt, panned, withRange, zoomed } from '../src/zoom';
import { position } from '../src/warp';
import { sceneToSVG } from '../src/vegaBackend';
import { fields, fullScene, model, near, reference, type Model } from './helpers';

const base: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'point', rows: field('cat'), columns: field('sum'),
    instances: { ...fields(['cat', 'region'], { sum: ['value', 'sum'], total: ['qty', 'sum'] }),
        date: { id: 'date', field: 'date', label: 'Date', display: 'continuous', scale: 'time' },
        bin: { id: 'bin', field: 'bin', label: 'Bin', display: 'continuous', scale: 'bin' } },
};
const options = (axis: 'x' | 'y', scale: AxisScaleOptions, id = 'sum'): WorksheetSpec => axis === 'x'
    ? { ...base, columns: field(id), scales: { columns: scale } }
    : { ...base, rows: field(id), columns: base.rows, scales: { rows: scale } };
const data = [0, 10, 20].map((value, i) => ({ cat: String(i), value, qty: value * 2, date: Date.UTC(2024, 0, i + 1) }));
const marks = (m: Model) => fullScene(m).items.filter(p => p.selection);
const local = (m: Model, axis: 'x' | 'y') => marks(m).map(p => p[axis] - (axis === 'x' ? m.frame.left : m.frame.top));
const check = (actual: number[], expected: number[]) => {
    assert.equal(actual.length, expected.length);
    actual.forEach((n, i) => assert.ok(near(n, expected[i], 1e-6), `${n} != ${expected[i]}`));
};

for (const axis of ['x', 'y'] as const) {
    const shelf = axis === 'x' ? 'columns' : 'rows';
    test(`${axis} numeric and date ranges use screen pixels, with each missing endpoint following the pane`, async () => {
        for (const id of ['sum', 'date']) {
            const natural = await model(options(axis, {}, id), data);
            const size = natural[shelf].leaves[0].size;
            for (const [a, b] of [[0, 90], [120, 0], [120, 15], [7.5, 83.75], [0], [undefined, 0], [30], [undefined, 85], [40, 40]]) {
                const m = await model(options(axis, { range: [a, b] }, id), data);
                const start = a ?? (axis === 'x' ? 0 : size), end = b ?? (axis === 'x' ? size : 0);
                check(local(m, axis), [start, (start + end) / 2, end]);
                assert.deepEqual(m[shelf].leaves[0].scale!.domain, natural[shelf].leaves[0].scale!.domain);
                assert.doesNotMatch(await sceneToSVG(fullScene(m)), /NaN|Infinity/);
            }
        }
    });

    test(`${axis} reverse output ranges place transformed points, ticks, grid and zoom at the same positions`, async () => {
        for (const [type, first, middle, last] of [
            ['linear', 20, 10, 0], ['sqrt', 16, 4, 0], ['log', 1, 10, 100], ['log', -1, -10, -100],
        ] as const) {
            const range: [number, number] = axis === 'x' ? [136, 16] : [16, 136];
            const plan = compileWorksheet(options(axis, { min: first, max: last, type, range }));
            const result = await executePlan(plan, reference(data.map((row, i) => ({ ...row, value: [first, middle, last][i] }))));
            const m = buildModel(plan, result), leaf = m[shelf].leaves[0], scale = leaf.scale!;
            check(local(m, axis), [range[0], 76, range[1]]);
            const scene = fullScene(m);
            const offset = axis === 'x' ? m.frame.left : m.frame.top;
            for (const [i, tick] of scale.ticks.entries()) {
                const pixel = Math.round(offset + range[0] + position(scale.domain, tick, type) * (range[1] - range[0]));
                assert.ok(scene.items.some(p => p.under && p.kind === 'rect' && p[axis] === pixel));
                if (scale.labels![i]) assert.ok(scene.items.some(p => p.kind === 'text' && p.text === scale.labels![i]
                    && p[axis] === pixel + (axis === 'x' ? 0 : 3.5)));
            }
            const point = marks(m)[1];
            const at = axesAt(m, scene.body, { x: 0, y: 0, width: m.width, height: m.height }, point.x, point.y)[axis]!;
            assert.ok(near(at.t, .5, 1e-8));
            const zoom = zoomed(leaf, scale.domain, at.t, .5);
            assert.ok(near(position(zoom, middle, type), .5, 1e-8));
            const moved = panned(leaf, zoom, axis === 'x' ? 12 : -12);
            const movedModel = buildModel(plan, result, undefined, undefined, withRange({}, leaf, moved));
            const center = marks(movedModel).find(p => p.selection!.values.cat === '1')!;
            assert.ok(near(center[axis] - offset, 88, 1e-6));
            assert.deepEqual(withRange(withRange({}, leaf, moved), leaf, scale.domain), {});
        }
    });

    test(`${axis} a collapsed output has no inverse and leaves the other axis zoomable`, async () => {
        const m = await model({ ...options(axis, { range: [35, 35] }), [axis === 'x' ? 'rows' : 'columns']: field('total'), detail: ['cat'] }, data);
        const leaf = m[shelf].leaves[0], scene = fullScene(m);
        const p = marks(m)[1], at = axesAt(m, scene.body, { x: 0, y: 0, width: m.width, height: m.height }, p.x, p.y);
        assert.equal(at[axis], undefined);
        assert.ok(at[axis === 'x' ? 'y' : 'x']);
        assert.deepEqual(zoomed(leaf, leaf.scale!.domain, .5, .5), leaf.scale!.domain);
        assert.deepEqual(panned(leaf, leaf.scale!.domain, 15), leaf.scale!.domain);
        assert.ok(leaf.scale!.labels!.filter(Boolean).length <= 1);
    });

    test(`${axis} binned bars use both pixel edges and keep the original interval for hit testing`, async () => {
        const input = data.map((row, i) => ({ ...row, bin: [i * 10, (i + 1) * 10], value: 2 }));
        const m = await model({ ...options(axis, { range: [140, 20] }, 'bin'), mark: 'bar',
            [axis === 'x' ? 'rows' : 'columns']: field('sum') }, input);
        const bars = marks(m);
        // Vega offsets the projected lower bin edge on X and upper edge on Y.
        check(local(m, axis), axis === 'x' ? [100, 60, 20] : [101, 61, 21]);
        check(bars.map(b => axis === 'x' ? b.width! : b.height!), axis === 'x' ? [41, 41, 41] : [39, 39, 39]);
        assert.deepEqual(bars[1].selection!.predicates, [{ field: 'bin', value: [10, 20] }]);
    });

    test(`${axis} explicit output ranges anchor log bars at the pane edge, including negative domains`, async () => {
        for (const sign of [1, -1]) {
            const m = await model({ ...options(axis, { type: 'log', range: [10, 100] }), mark: 'bar' },
                data.map((row, i) => ({ ...row, value: sign * 10 ** (sign === 1 ? i : 2 - i) })));
            const origin = axis === 'x' ? 0 : m.rows.leaves[0].size;
            // Stack painting may reverse the order of positive bars. Check
            // every endpoint against its own category, independent of z-order.
            const bars = marks(m).sort((a, b) => Number(a.selection!.values.cat) - Number(b.selection!.values.cat));
            assert.deepEqual(bars.map(p => p.selection!.values.cat), ['0', '1', '2']);
            check(bars.map(p => p[axis] - (axis === 'x' ? m.frame.left : m.frame.top)), axis === 'x' ? [0, 0, 0] : [10, 55, 100]);
            check(bars.map(p => axis === 'x' ? p.width! : p.height!), [10, 55, 100].map(t => Math.abs(t - origin)));
        }
    });
}

test('output pixels are pane-local in repeated views and their exported images', async () => {
    const plan = compileWorksheet({ ...base, columns: concat(field('sum'), field('total')), rows: nest(field('region'), field('cat')),
        scales: { columns: { range: [110, 10] } }, scaleScope: 'pane' });
    const results = await executePlan(plan, reference(['A', 'B'].flatMap(region => data.map(row => ({ ...row, region })))));
    const m = buildModel(plan, results);
    assert.equal(m.panes.length, 4);
    for (const pane of m.panes) {
        const points = marks(m).filter(p => p.selection!.paneId === pane.id);
        check(points.map(p => p.x - m.frame.left - pane.column.offset), [110, 60, 10]);
    }
    const grid = await worksheetImageGrid(m, results, lightTheme, 'svg');
    assert.equal(grid.charts.length, 2);
    for (const image of grid.charts) {
        const symbols = image.data.match(/<g class="mark-symbol [^>]*>(.*?)<\/g>/)![1];
        const xs = [...symbols.matchAll(/<path transform="translate\(([-\d.]+),/g)].map(match => Number(match[1]));
        assert.equal(xs.length, 6);
        assert.equal(Math.max(...xs) - Math.min(...xs), 100);
    }
});

test('a resized range recomputes its open end, without mutating the original model', async () => {
    const plan = compileWorksheet({ ...base, scales: { columns: { range: [20] } }, fit: 'width' });
    const result = await executePlan(plan, reference(data));
    for (const width of [400, 650]) {
        const m = buildModel(plan, result, { width, height: 300 });
        const end = m.columns.leaves[0].size;
        check(local(m, 'x'), [20, (20 + end) / 2, end]);
        const scrolled = buildScene(m, { x: 5, y: 0, width: m.width - 5, height: m.height });
        check(scrolled.items.filter(p => p.selection).map(p => p.x - m.frame.left), [15, (20 + end) / 2 - 5, end - 5]);
    }
});

test('a projected point or tick cannot spill from one facet into the next', async () => {
    const rows = ['East', 'West'].flatMap(region => data.map(d => ({ ...d, region })));
    for (const range of [[-50, 250], [250, -50], [-1e10, 1e10]] as [number, number][]) {
        const m = await model({ ...options('x', { range }), columns: nest(field('region'), field('sum')) }, rows);
        assert.equal(m.panes.length, 2);
        assert.equal(marks(m).length, 2);
        for (const leaf of m.columns.leaves) {
            // The 5 and 15 ticks are 25px inside the two smaller ranges.
            assert.deepEqual(leaf.scale!.ticks, Math.abs(range[0]) > 1e9 ? [10] : [5, 10, 15]);
            const x = m.frame.left + leaf.offset + (range[0] + range[1]) / 2;
            assert.ok(marks(m).some(p => p.x === x && p.selection!.values.cat === '1'));
        }
        assert.doesNotMatch(await sceneToSVG(fullScene(m)), /NaN|Infinity/);
    }
});

test('non-finite endpoints are ignored, and collapsed bin centers still identify their source intervals', async () => {
    const natural = await model(base, data);
    const invalid = await model(options('x', { range: [NaN, Infinity] }), data);
    assert.deepEqual(local(invalid, 'x'), local(natural, 'x'));
    check(local(await model(options('y', { range: [75, NaN] }), data), 'y'), [75, 37.5, 0]);
    const rows = data.map((item, i) => ({ ...item, bin: [i, i + 1] }));
    const m = await model(options('x', { range: [55, 55] }, 'bin'), rows);
    check(local(m, 'x'), [55, 55, 55]);
    assert.deepEqual(marks(m).map(p => p.selection!.values.bin), rows.map(r => r.bin));
});

test('a reversed bar range flips the rounded tips and the positions of the end labels', async () => {
    const m = await model({ ...options('x', { range: [170, 45] }), mark: 'bar', stack: false, text: 'cat' }, data);
    const { items } = buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }, { theme: { ...lightTheme, barRadius: 4 } });
    const last = items.find(p => p.selection?.values.cat === '2')!;
    assert.deepEqual(last.radius, [4, 0, 0, 4]);
    assert.equal(last.width, 125);
    assert.ok(items.find(p => p.layer === 'body' && p.text === '2')!.x < last.x);
});

test('a collapsed output still paints the one-pixel bin separator as a selectable bar', async () => {
    for (const axis of ['x', 'y'] as const) {
        const m = await model({ ...options(axis, { range: [42, 42] }, 'bin'), mark: 'bar',
            [axis === 'x' ? 'rows' : 'columns']: field('sum') }, data.map((row, i) => ({ ...row, bin: [i, i + 1], value: 2 })));
        check(local(m, axis), [42, 42, 42]);
        check(marks(m).map(p => axis === 'x' ? p.width! : p.height!), [1, 1, 1]);
    }
});

test('custom date bar ranges reserve five pixels per end before fixed bounds are applied', async () => {
    for (const axis of ['x', 'y'] as const) for (const reversed of [true, false]) {
        const config: AxisScaleOptions = { range: reversed ? [130, 20] : [10, 100] };
        const bars: WorksheetSpec = { ...options(axis, config, 'date'), mark: 'bar', [axis === 'x' ? 'rows' : 'columns']: field('sum') };
        const m = await model(bars, data);
        check(local(m, axis), reversed ? [122.5, 72.5, 22.5] : [12.5, 52.5, 92.5]);
        check(marks(m).map(p => axis === 'x' ? p.width! : p.height!), [5, 5, 5]);
        const fixed = await model({ ...bars, scales: { [axis === 'x' ? 'columns' : 'rows']: { ...config, min: data[0].date, max: data[2].date } } }, data);
        check(local(fixed, axis), reversed ? [127.5, 72.5, 17.5] : [7.5, 52.5, 97.5]);
    }
});

test('bars spanning a pair of dates or a date and a bin keep the date baseline at the edge of the pane', async () => {
    const input = data.map((d, i) => ({ ...d, next: d.date, bin: [i, i + 1] }));
    for (const [x, y] of [['date', 'next'], ['date', 'bin'], ['bin', 'date']]) {
        const m = await model({ ...base, mark: 'bar', columns: field(x), rows: field(y),
            instances: { ...base.instances, next: { ...base.instances.date, id: 'next', field: 'next' } },
            scales: { columns: { range: [120, 30] }, rows: { range: [10, 100] } } }, input);
        const bars = marks(m);
        assert.equal(bars.length, 3);
        if (x === 'date') {
            check(local(m, 'x'), [0, 0, 0]);
            check(bars.map(b => b.width!).sort((a, b) => a - b), [30, 75, 120]);
        }
        if (y !== 'bin') {
            check(local(m, 'y').sort((a, b) => a - b), [10, 55, 100]);
            check(bars.map(b => b.y + b.height! - m.frame.top), Array(3).fill(m.rows.leaves[0].size));
        }
    }
});

test('calendar bars separate adjacent periods at the same directed edge as binned bars', async () => {
    const months = data.map((d, i) => ({ ...d, value: 2, date: Date.UTC(2024, i, 1) }));
    for (const axis of ['x', 'y'] as const) for (const reversed of [false, true]) {
        const m = await model({ ...options(axis, { range: reversed ? [101, 10] : [10, 101] }, 'date'),
            mark: 'bar', [axis === 'x' ? 'rows' : 'columns']: field('sum'),
            instances: { ...base.instances, date: { ...base.instances.date, timeUnit: 'month' } } }, months);
        // 2024 Q1 has exactly 91 days. Each day spans one pixel in this fixture.
        const add = axis === 'x' ? 1 : 0;
        check(local(m, axis), (reversed ? [70, 41, 10] : [10, 41, 70]).map(p => p + (reversed ? 1 - add : add)));
        check(marks(m).map(b => axis === 'x' ? b.width! : b.height!), [31, 29, 31].map(d => d + ((axis === 'x') === reversed ? 1 : -1)));
    }
});

test('a collapsed calendar range retains a quarter-pixel period while singular exact-date padding stays finite', async () => {
    for (const axis of ['x', 'y'] as const) {
        const bars: WorksheetSpec = { ...options(axis, { range: [42, 42] }, 'date'), mark: 'bar',
            [axis === 'x' ? 'rows' : 'columns']: field('sum') };
        const calendar = await model({ ...bars, instances: { ...base.instances, date: { ...base.instances.date, timeUnit: 'day' } } }, data);
        check(local(calendar, axis), [42.375, 42.375, 42.375]);
        check(marks(calendar).map(b => axis === 'x' ? b.width! : b.height!), [.25, .25, .25]);
        for (const edge of [32, 52]) {
            const exact = await model({ ...bars, scales: { [axis === 'x' ? 'columns' : 'rows']: { range: [42, edge] } } }, data);
            assert.equal(marks(exact).length, 3);
            assert.doesNotMatch(await sceneToSVG(fullScene(exact)), /NaN|Infinity/);
        }
    }
});

test('grid lines stop at the projected point range on the other axis, clipped to the visible pane', async () => {
    const render = async (x: [number, number], y: [number, number]) => {
        const m = await model({ ...base, rows: field('total'), detail: ['cat'], scales: { columns: { range: x }, rows: { range: y } } }, data);
        const { items } = fullScene(m);
        const grid = items.filter(p => p.under && p.kind === 'rect' && (p.fill === lightTheme.grid || p.fill === lightTheme.zero));
        return {
            horizontal: grid.filter(p => p.width! > 1).map(p => [p.x - m.frame.left, p.width]),
            vertical: grid.filter(p => p.height! > 1).map(p => [p.y - m.frame.top, p.height]),
        };
    };
    for (const [x, y, left, top, width, height] of [
        [[130, 10], [12, 100], 10, 12, 120, 88],
        [[10, 130], [100, 12], 10, 12, 120, 88],
        [[130, -10], [-12, 100], 0, 0, 130, 100],
    ] as const) {
        const lines = await render([...x], [...y]);
        assert.ok(lines.horizontal.length && lines.vertical.length);
        for (const line of lines.horizontal) assert.deepEqual(line, [left, width]);
        for (const line of lines.vertical) assert.deepEqual(line, [top, height]);
    }
    assert.deepEqual(await render([-80, -10], [12, 100]), { horizontal: [], vertical: [] });
    assert.deepEqual((await render([30, 30], [12, 100])).horizontal, []);
    assert.deepEqual((await render([10, 130], [40, 40])).vertical, []);
});

test('date, log and zero-disabled rectangle baselines stay at the pane edge when the range is inset or reversed', async () => {
    for (const axis of ['x', 'y'] as const) for (const kind of ['log', 'date', 'linear'] as const) {
        const m = await model({
            ...options(axis, { type: kind === 'log' ? 'log' : 'linear', range: [130, 30] }, kind === 'date' ? 'date' : 'sum'),
            mark: 'rect', rectFromBaseline: true, instances: { ...base.instances, sum: { ...base.instances.sum, zero: false } },
        }, data.map((d, i) => ({ ...d, value: kind === 'log' ? 10 ** i : i + 1 })));
        const bars = marks(m);
        if (axis === 'x') {
            check(local(m, axis), [0, 0, 0]);
            check(bars.map(p => p.width!), [130, 80, 30]);
        } else {
            check(local(m, axis), [130, 80, 30]);
            check(bars.map(p => p.y + p.height! - m.frame.top), Array(3).fill(m.rows.leaves[0].size));
        }
    }
});

test('a reversed bin range preserves rectangle edges and keeps a selectable target at a collapsed interval', async () => {
    const rows = data.map((d, i) => ({ ...d, bin: [i, i + 1] }));
    for (const axis of ['x', 'y'] as const) {
        const m = await model({ ...options(axis, { range: [130, 10] }, 'bin'), mark: 'rect', rectFromBaseline: true }, rows);
        check(local(m, axis), [90.5, 50.5, 10.5]);
        check(marks(m).map(p => axis === 'x' ? p.width! : p.height!), [40, 40, 40]);
        const collapsed = await model({ ...options(axis, { range: [20, 20] }, 'bin'), mark: 'rect', rectFromBaseline: true }, rows);
        check(local(collapsed, axis), [20, 20, 20]);
        check(marks(collapsed).map(p => axis === 'x' ? p.width! : p.height!), [1, 1, 1]);
        assert.deepEqual(marks(collapsed).map(p => p.selection!.values.bin), rows.map(r => r.bin));
    }
});

test('area paths between dates and bins use the physical date baseline with a custom range', async () => {
    for (const axis of ['x', 'y'] as const) {
        const m = await model({ ...options(axis, { range: [20, 120] }, 'date'), mark: 'area',
            [axis === 'x' ? 'rows' : 'columns']: field('bin') }, data.map((d, i) => ({ ...d, bin: [i, i + 1] })));
        const path = fullScene(m).items.find(p => p.kind === 'shape')!.path!;
        const points = [...path.matchAll(/[ML]([\d.-]+),([\d.-]+)/g)].map(match => Number(match[axis === 'x' ? 1 : 2]));
        assert.equal(points.length, 6);
        check(points.slice(3), Array(3).fill(axis === 'x' ? m.frame.left : m.frame.top + m.rows.leaves[0].size));
    }
});

test('zero bars and labels at an inset endpoint face into a reversed pixel range', async () => {
    for (const axis of ['x', 'y'] as const) for (const descending of [false, true]) {
        const range: [number, number] = axis === 'x' ? [150, 30] : [30, 150];
        const limits = descending ? { min: 20, max: 0 } : { min: 0, max: 20 };
        const m = await model({ ...options(axis, { range, ...limits }), mark: 'bar', stack: false, text: 'sum' }, data);
        const origin = (axis === 'x' ? m.frame.left : m.frame.top) + range[descending ? 1 : 0];
        const zero = marks(m).find(p => p.selection!.values.cat === '0')!;
        const label = fullScene(m).items.find(p => p.layer === 'body' && p.text === '0')!;
        const towardLargerPixels = (axis === 'x') === descending;
        assert.equal(zero[axis], towardLargerPixels ? origin : origin - .5);
        assert.ok(towardLargerPixels ? label[axis] > origin : label[axis] < origin);
    }
});

test('points at pixel zero stay visible in fractional-height row facets when resizing', async () => {
    const values = ['North', 'East', 'West'].flatMap(region => data.map(d => ({ ...d, region })));
    for (const range of [[120, 0], [120], [0, 120]] as AxisScaleOptions['range'][]) {
        const plan = compileWorksheet({
            ...options('y', { range }), stretch: 'both', rows: nest(field('region'), field('sum')),
        });
        const results = await executePlan(plan, reference(values));
        for (let height = 435; height <= 470; height++) {
            const sheet = buildModel(plan, results, { width: 450, height });
            const points = marks(sheet);
            assert.equal(points.length, values.length, `range ${range}, height ${height}`);
            for (const row of sheet.rows.leaves) {
                assert.ok(points.some(p => near(p.y, sheet.frame.top + row.offset, 1e-8)));
            }
        }
    }
});

test('labels use the projected tick spacing even when the output extends past the pane', async () => {
    for (const range of [[-50, 250], [250, -50]] as [number, number][]) {
        const plan = compileWorksheet(options('x', { range }));
        const sheet = buildModel(plan, await executePlan(plan, reference(data)), undefined, { tick: n => 'value ' + n.toFixed(2) });
        const axis = sheet.columns.leaves[0].scale!;
        assert.deepEqual(axis.ticks, [5, 10, 15]);
        assert.deepEqual(axis.labels, ['value 5.00', 'value 10.00', 'value 15.00']);
    }
});

test('one pixel per calendar period or bin leaves every bar painted and selectable', async () => {
    const days = Array.from({ length: 90 }, (_, i) => ({ value: 1, date: Date.UTC(2024, 0, i + 1), bin: [i, i + 1] }));
    for (const axis of ['x', 'y'] as const) for (const id of ['date', 'bin']) {
        const m = await model({ ...options(axis, { range: axis === 'x' ? [0, 90] : [90, 0] }, id), mark: 'bar',
            [axis === 'x' ? 'rows' : 'columns']: field('sum'),
            instances: { ...base.instances, date: { ...base.instances.date, timeUnit: 'day' } } }, days);
        check(marks(m).map(b => axis === 'x' ? b.width! : b.height!), days.map(() => 1));
        check(local(m, axis), days.map((_, i) => axis === 'x' ? i : 89 - i));
    }
});

test('a visible slice between consecutive ticks on an oversized output gets local labels', async () => {
    for (const axis of ['x', 'y'] as const) for (const reverse of [false, true]) {
        const range: [number, number] = reverse ? [990, -10] : [-10, 990];
        const m = await model(options(axis, { min: 0, max: 20, range }), [{ cat: 'A', value: reverse ? 19 : 1 }]);
        const leaf = (axis === 'x' ? m.columns : m.rows).leaves[0];
        const { ticks, labels, domain } = leaf.scale!;
        assert.deepEqual(domain, [0, 20]);
        assert.equal(marks(m).length, 1);
        assert.ok(labels!.some(Boolean));
        assert.ok(ticks.length < 12);
        for (const tick of ticks) {
            const pixel = range[0] + tick / 20 * (range[1] - range[0]);
            assert.ok(pixel >= 0 && pixel <= leaf.size);
        }
    }
});
