import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lightTheme } from '../src/color';
import { compileWorksheet, executePlan } from '../src/compiler';
import { metrics, scaleInsets } from '../src/layout';
import { buildModel } from '../src/model';
import { buildScene } from '../src/scene';
import { concat, field, nest, type Row, type WorksheetSpec } from '../src/types';
import { logTicks, position, valueAt } from '../src/warp';
import { axesAt, panned, zoomed } from '../src/zoom';
import { sceneToSVG } from '../src/vegaBackend';
import { fields, fullScene, near, reference } from './helpers';

const instances = fields(['region', 'product'], { sum: ['value', 'sum'], qty: ['qty', 'sum'] });
const base = { kind: 'worksheet' as const, specVersion: 2 as const, instances };
async function build(spec: WorksheetSpec, rows: Row[], theme = lightTheme) {
    const plan = compileWorksheet(spec);
    const m = buildModel(plan, await executePlan(plan, reference(rows)), { width: 0, height: 0, font: theme.font });
    return { m, items: buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }, { theme }).items };
}
const decades: Row[] = [{ product: 'a', value: 1, qty: 1 }, { product: 'b', value: 10, qty: 4 }, { product: 'c', value: 100, qty: 9 }, { product: 'd', value: 1000, qty: 16 }];
const marks = (items: Awaited<ReturnType<typeof build>>['items']) => items.filter(p => p.selection).sort((a, b) => String(a.selection!.values.product).localeCompare(String(b.selection!.values.product)));

test('scale types place values and give them back', () => {
    assert.equal(position([1, 1000], 10, 'log'), 1 / 3);
    assert.ok(near(valueAt([1, 1000], 2 / 3, 'log'), 100, 1e-9));
    assert.ok(Number.isNaN(position([1, 1000], 0, 'log')));
    assert.equal(position([-1000, -1], -100, 'log'), 1 / 3);
    assert.equal(valueAt([-1000, -1], 2 / 3, 'log'), -10);
    assert.ok(Number.isNaN(position([-1000, -1], 0, 'log')));
    assert.ok(Number.isNaN(position([-1000, -1], 10, 'log')));
    assert.deepEqual(logTicks(-100, -1, 12), [-100, -50, -20, -10, -5, -2, -1]);
    assert.equal(logTicks(-60, -20, 5), undefined);
    assert.equal(position([0, 100], 25, 'sqrt'), .5);
    assert.equal(position([-100, 100], 0, 'symlog'), .5);
    assert.equal(position([0, 100], 25), .25);
    assert.deepEqual(logTicks(1, 1000, 4), [1, 10, 100, 1000]);
    assert.deepEqual(logTicks(1, 100, 12), [1, 2, 5, 10, 20, 50, 100]);
    assert.equal(logTicks(20, 60, 5), undefined, 'inside one power of ten the ticks are linear');
});
test('a log axis gives every power of ten the same room and leaves out what has no place on it', async () => {
    const spec: WorksheetSpec = { ...base, rows: field('product'), columns: field('sum'), mark: 'circle', scales: { columns: { type: 'log' } } };
    const { m, items } = await build(spec, decades);
    const scale = m.columns.leaves[0].scale!;
    assert.deepEqual([scale.domain, scale.type, scale.ticks], [[1, 1000], 'log', [1, 10, 100, 1000]]);
    const xs = marks(items).map(p => p.x);
    assert.ok(near(xs[1] - xs[0], xs[2] - xs[1], .01) && near(xs[2] - xs[1], xs[3] - xs[2], .01), `steps are ${xs}`);
    // Zero and negative values have no place and leave no mark; the axis is unaffected by them.
    const holes = await build(spec, [...decades, { product: 'e', value: 0 }, { product: 'f', value: -5 }]);
    assert.equal(marks(holes.items).length, 4);
    assert.deepEqual(holes.m.columns.leaves[0].scale!.domain, [1, 1000]);
    // Bars start at the edge of the axis, as there is no zero to start from.
    const bars = await build({ ...spec, mark: 'bar' }, decades);
    const leaf = bars.m.columns.leaves[0], start = bars.m.frame.left + leaf.offset + metrics.scalePadStart;
    assert.ok(marks(bars.items).every(p => near(p.x, start, .01)));
    assert.deepEqual(marks(bars.items).map(p => Math.round(p.width!)), [1, 62, 124, 186].map((w, i) => i === 0 ? 1 : w));
});
const logPoints: WorksheetSpec = { ...base, rows: field('product'), columns: field('sum'), mark: 'point', scales: { columns: { type: 'log' } } };
const losses = decades.map(row => ({ ...row, value: -row.value }));

test('negative log ticks ascend, and bars start at the end closest to zero', async () => {
    const { m, items } = await build({ ...logPoints, mark: 'bar' }, losses);
    const leaf = m.columns.leaves[0];
    assert.deepEqual(leaf.scale!.domain, [-1000, -1]);
    assert.deepEqual(leaf.scale!.ticks, [-1000, -100, -10, -1]);
    assert.deepEqual(leaf.scale!.labels, ['-1K', '-100', '-10', '-1']);
    const edge = m.frame.left + leaf.size - scaleInsets(leaf).end;
    assert.ok(marks(items).every(bar => near(bar.x + bar.width!, edge, .5)));
    assert.deepEqual(marks(items).map(bar => Math.round(bar.width!)), [1, 62, 124, 186]);
    assert.equal(m.warnings, undefined, 'the zero baseline is not an omitted value');
    const svg = await sceneToSVG(fullScene(m));
    assert.ok(svg.includes('>-100<') && !/NaN|Infinity/.test(svg));
});

test('bars at the near-zero edge of a fixed or moved log range grow inward, while bars beyond it stay out', async () => {
    for (const horizontal of [true, false]) for (const negative of [true, false]) {
        const shelf = horizontal ? 'columns' : 'rows';
        const spec: WorksheetSpec = {
            ...base, mark: 'bar', columns: field(horizontal ? 'sum' : 'product'), rows: field(horizontal ? 'product' : 'sum'),
            scales: { [shelf]: { type: 'log' } },
        };
        const data = (negative ? losses : decades).slice(0, 3);
        const fixed = await build({ ...spec, scales: { [shelf]: { type: 'log', ...(negative ? { min: -1000 } : { max: 1000 }) } } }, data);
        const plan = compileWorksheet(spec);
        // Even a value less than half a pixel outside the domain must not acquire a hit target.
        const results = await executePlan(plan, reference([...data, { product: 'outside', value: negative ? -.99999 : .99999 }]));
        const key = buildModel(plan, results)[shelf].leaves[0].scale!.key!;
        const moved = buildModel(plan, results, undefined, undefined, { [key]: negative ? [-1000, -1] : [1, 1000] });
        for (const m of [fixed.m, moved]) {
            const leaf = m[shelf].leaves[0];
            const { start, end } = scaleInsets(leaf);
            const bars = marks(fullScene(m).items);
            assert.deepEqual(bars.map(bar => bar.selection!.values.product), ['a', 'b', 'c']);
            const first = bars[0];
            const length = horizontal ? first.width! : first.height!;
            const offset = horizontal ? first.x - m.frame.left : first.y - m.frame.top;
            assert.equal(length, .5);
            const nearStart = horizontal ? start : end;
            const nearEnd = leaf.size - (horizontal ? end : start);
            assert.ok(near(offset, horizontal === negative ? nearEnd - length : nearStart, 1e-8));
        }
    }
});

test('log axes skip zeros, prefer positive values across zero and respect a fixed negative domain', async () => {
    const zero = { product: 'zero', value: 0 };
    const alone = await build(logPoints, [zero]);
    assert.deepEqual(alone.m.panes[0].xDomain, [.001, 1]);
    assert.equal(marks(alone.items).length, 0);
    assert.deepEqual(alone.m.warnings, [{ code: 'log-axis-omitted', axis: 'x', field: 'value', label: 'SUM', reason: 'zero', count: 1 }]);
    const single = await build(logPoints, [zero, losses[1]]);
    assert.deepEqual(single.m.panes[0].xDomain, [-10, -1]);
    assert.equal(marks(single.items).length, 1);
    assert.deepEqual(single.m.warnings, alone.m.warnings);
    const both = [...losses, zero, { product: 'e', value: 2 }, { product: 'f', value: 50 }];
    const mixed = await build(logPoints, both);
    assert.deepEqual(mixed.m.panes[0].xDomain, [2, 50]);
    assert.deepEqual(marks(mixed.items).map(p => p.selection!.values.product), ['e', 'f']);
    assert.deepEqual(mixed.m.warnings!.map(w => [w.reason, w.count]), [['zero', 1], ['negative', 4]]);
    const fixed = await build({ ...logPoints, scales: { columns: { type: 'log', min: -100, max: -10 } } }, both);
    assert.deepEqual(fixed.m.panes[0].xDomain, [-100, -10]);
    assert.deepEqual(marks(fixed.items).map(p => p.selection!.values.product), ['b', 'c']);
    assert.deepEqual(fixed.m.warnings!.map(w => [w.reason, w.count]), [['zero', 1], ['positive', 2]]);
});

test('one-sided log bounds only exclude values on the side they rule out', async () => {
    const both = [{ product: 'a', value: -10, qty: 2 }, { product: 'b', value: -20, qty: 50 }];
    const lower = await build({ ...logPoints, columns: concat(field('sum'), field('qty')), scales: { columns: { type: 'log', min: -100 } } }, both);
    assert.deepEqual(lower.m.columns.leaves.map(leaf => leaf.scale!.domain), [[-100, -10], [.05, 50]]);
    assert.equal(marks(lower.items).length, 4);
    assert.equal(lower.m.warnings, undefined);
    const mixed = [...both, { product: 'c', value: 2 }, { product: 'd', value: 50 }];
    for (const max of [-1, 0]) {
        const upper = await build({ ...logPoints, scales: { columns: { type: 'log', max } } }, mixed);
        assert.deepEqual(upper.m.panes[0].xDomain, [-20, max || -.02]);
        assert.deepEqual(marks(upper.items).map(p => p.selection!.values.product), ['a', 'b']);
        assert.deepEqual(upper.m.warnings!.map(w => [w.reason, w.count]), [['positive', 2]]);
    }
    const wide = await build({ ...logPoints, scales: { columns: { type: 'log', max: 0 } } }, [...both, { product: 'c', value: -.001 }]);
    assert.deepEqual(wide.m.panes[0].xDomain, [-20, -.001]);
    assert.equal(marks(wide.items).length, 3);
});

test('the log sign is selected per shared or independent scale, across all panes', async () => {
    const spec: WorksheetSpec = { ...logPoints, columns: nest(field('region'), field('sum')) };
    const rows = [...losses.map(row => ({ ...row, region: 'E' })), ...decades.map(row => ({ ...row, region: 'W' }))];
    const shared = await build(spec, rows);
    assert.deepEqual(shared.m.panes.map(pane => pane.xDomain), [[1, 1000], [1, 1000]]);
    assert.equal(marks(shared.items).length, 4);
    const own = await build({ ...spec, scaleScope: 'independent' }, rows);
    assert.deepEqual(own.m.panes.map(pane => pane.xDomain), [[-1000, -1], [1, 1000]]);
    assert.equal(marks(own.items).length, 8);
    assert.equal(own.m.warnings, undefined);
});

test('negative log zoom keeps the pointer anchored and panning stays on the same side of zero', async () => {
    const plan = compileWorksheet(logPoints);
    const results = await executePlan(plan, reference(losses));
    const m = buildModel(plan, results);
    const leaf = m.columns.leaves[0];
    const { domain, key } = leaf.scale!;
    const scene = fullScene(m);
    const point = marks(scene.items)[2];
    const axes = axesAt(m, scene.body, { x: 0, y: 0, width: m.width, height: m.height }, point.x, point.y);
    assert.ok(near(axes.x!.t, 1 / 3, 1e-9));
    const closer = zoomed(leaf, domain, 1 / 3, .5);
    assert.ok(near(position(closer, -100, 'log'), 1 / 3, 1e-9));
    assert.ok(closer[0] > -1000 && closer[1] < -1);
    const pan = panned(leaf, domain, (leaf.size - metrics.scalePadStart - metrics.scalePadEnd) / 3);
    assert.deepEqual(pan, [-10000, -10]);
    const moved = (range: [number, number]) => buildModel(plan, results, undefined, undefined, { [key!]: range });
    assert.deepEqual(marks(fullScene(moved(closer)).items).map(p => p.selection!.values.product), ['b', 'c']);
    assert.deepEqual(moved([-100, 0]).panes[0].xDomain, domain);
    assert.deepEqual(moved([1, 100]).panes[0].xDomain, domain);
    // A linear range can still be in the wheel handler after a switch to log.
    for (const stale of [[-40, 2], [1, 100], [NaN, NaN]] as [number, number][]) {
        const current = moved(stale).columns.leaves[0];
        assert.deepEqual(zoomed(current, stale, 1 / 3, .5), closer);
    }
});

test('a square root axis keeps zero and thins the labels that crowd near it', async () => {
    const { m, items } = await build({ ...base, columns: field('product'), rows: field('sum'), mark: 'circle', scales: { rows: { type: 'sqrt' } } }, decades);
    const scale = m.rows.leaves[0].scale!;
    assert.equal(scale.domain[0], 0);
    const ys = marks(items).map(p => p.y);
    // 10 sits a tenth of the way up, not a hundredth.
    assert.ok(near((ys[0] - ys[1]) / (ys[0] - ys[3]), (Math.sqrt(10) - 1) / (Math.sqrt(1000) - 1), .01));
    assert.ok(scale.labels!.length === scale.ticks.length);
});
test('fixed ends of an axis win over the data, and marks outside are cut off', async () => {
    const spec: WorksheetSpec = { ...base, rows: field('product'), columns: field('sum'), mark: 'bar', scales: { columns: { min: 5, max: 500 } } };
    const { m, items } = await build(spec, decades);
    const scale = m.columns.leaves[0].scale!;
    assert.deepEqual([scale.domain, scale.full, scale.fixed], [[5, 500], [5, 500], true]);
    const leaf = m.columns.leaves[0], x0 = m.frame.left + leaf.offset, x1 = x0 + leaf.size;
    const drawn = marks(items);
    // The bar of 1 ends before the range and is gone; the bar of 1000 is cut at the right edge.
    assert.deepEqual(drawn.map(p => p.selection!.values.product), ['b', 'c', 'd']);
    assert.ok(drawn.every(p => p.x >= x0 && p.x + p.width! <= x1 + 1e-6));
    assert.ok(near(drawn[2].x + drawn[2].width!, x1));
    // One end alone: the other still follows the data.
    assert.deepEqual((await build({ ...spec, scales: { columns: { max: 50 } } }, decades)).m.columns.leaves[0].scale!.domain, [0, 50]);
    // Rows and columns are set apart.
    assert.equal((await build({ ...spec, scales: { rows: { max: 50 } } }, decades)).m.columns.leaves[0].scale!.fixed, undefined);
});
test('zooming a log axis keeps the value under the pointer and never reaches zero', async () => {
    const { m } = await build({ ...base, rows: field('product'), columns: field('sum'), mark: 'circle', scales: { columns: { type: 'log' } } }, decades);
    const leaf = m.columns.leaves[0];
    // A third of the way along 1..1000 is 10.
    const closer = zoomed(leaf, [1, 1000], 1 / 3, .5);
    assert.ok(near(position(closer, 10, 'log'), 1 / 3, 1e-9));
    assert.ok(closer[0] > 1 && closer[1] < 1000);
    const far = panned(leaf, [1, 1000], 5000);
    assert.ok(far[0] > 0 && far[1] > far[0]);
});

// ---- channels
test('a color range can be fixed and spread by a scale type', async () => {
    const theme = { ...lightTheme, ramp: ['#000000', '#ffffff'] };
    const spec: WorksheetSpec = { ...base, rows: field('product'), columns: field('qty'), mark: 'bar', color: 'sum' };
    const fills = async (scales: WorksheetSpec['scales']) => marks((await build({ ...spec, scales }, decades, theme)).items).map(p => p.fill);
    assert.deepEqual(await fills({ color: { type: 'log' } }), ['rgb(0,0,0)', 'rgb(85,85,85)', 'rgb(170,170,170)', 'rgb(255,255,255)']);
    // Values past a fixed end take the color of that end.
    assert.deepEqual(await fills({ color: { min: 10, max: 100 } }), ['rgb(0,0,0)', 'rgb(0,0,0)', 'rgb(255,255,255)', 'rgb(255,255,255)']);
    const legend = (await build({ ...spec, scales: { color: { min: 10, max: 100 } } }, decades, theme)).items.filter(p => p.layer === 'legend' && p.fontSize === 10).map(p => p.text);
    assert.deepEqual(legend, ['10', '100']);
});
test('size and opacity take a range set by hand, in px and in opacity', async () => {
    const points: WorksheetSpec = { ...base, rows: field('sum'), columns: field('product'), mark: 'circle', size: 'qty', opacity: 'qty', scales: { size: { range: [10, 90] }, opacity: { range: [.2, .6] } } };
    const { items } = await build(points, decades);
    // Sizes still measure from zero: qty runs 1, 4, 9, 16.
    assert.deepEqual(marks(items).map(p => p.size), [15, 30, 55, 90]);
    // Opacity runs over its own range, 1..16.
    assert.ok(marks(items).every((p, i) => near(p.opacity!, .2 + .4 * ([1, 4, 9, 16][i] - 1) / 15, 1e-9)));
    // A fixed start replaces the zero a size measures from.
    const fixed = await build({ ...points, scales: { size: { range: [10, 90], min: 1 } } }, decades);
    assert.deepEqual(marks(fixed.items).map(p => p.size), [10, 26, 10 + 80 * 8 / 15, 90]);
    // Bars take their thickness in px, never more than the member's step.
    const bars = await build({ ...base, rows: field('product'), columns: field('sum'), mark: 'bar', size: 'qty', scales: { size: { range: [4, 20] } } }, decades);
    assert.deepEqual(marks(bars.items).map(p => p.height), [5, 8, 13, 20]);
    const wide = await build({ ...base, rows: field('product'), columns: field('sum'), mark: 'bar', size: 'qty', scales: { size: { range: [4, 400] } } }, decades);
    assert.equal(Math.max(...marks(wide.items).map(p => p.height!)), metrics.bandHeight);
});
test('a channel set to range independently reads every pane against its own values', async () => {
    const theme = { ...lightTheme, ramp: ['#000000', '#ffffff'] };
    const rows: Row[] = [{ region: 'E', product: 'a', value: 1 }, { region: 'E', product: 'b', value: 2 }, { region: 'W', product: 'a', value: 100 }, { region: 'W', product: 'b', value: 300 }];
    const spec: WorksheetSpec = { ...base, rows: nest(field('region'), field('product')), columns: field('sum'), mark: 'bar', color: 'sum' };
    const shared = await build(spec, rows, theme);
    assert.equal(new Set(shared.items.filter(p => p.selection).map(p => p.fill)).size, 4);
    const own = await build({ ...spec, scales: { color: { independent: true } } }, rows, theme);
    const fills = own.items.filter(p => p.selection).sort((a, b) => a.y - b.y).map(p => p.fill);
    assert.deepEqual(fills, ['rgb(0,0,0)', 'rgb(255,255,255)', 'rgb(0,0,0)', 'rgb(255,255,255)']);
    assert.deepEqual(own.m.panes.map(p => p.domains!.color), [[1, 2], [100, 300]]);
    // Each pane's legend names its own ends.
    assert.deepEqual(own.items.filter(p => p.layer === 'legend' && p.fontSize === 10).map(p => p.text), ['1', '2', '100', '300']);
    assert.deepEqual(own.m.legends.map(b => b.facets), [['region = E'], ['region = W']]);
    // Discrete members have their own lists instead of continuous domains.
    const members = await build({ ...spec, color: 'product', scales: { color: { independent: true } } }, rows, theme);
    assert.equal(members.m.panes.every(p => !p.domains), true);
    assert.deepEqual(members.m.panes.map(p => p.members?.color), [['a', 'b'], ['a', 'b']]);
});

// ---- theme style
test('the theme sets font, grid dashes, line and point strokes, filled points and rounded bar ends', async () => {
    const styled = { ...lightTheme, font: 'Georgia, serif', gridDash: [1, 3] as [number, number], lineWidth: 2.5, pointStrokeWidth: 3, barRadius: 4 };
    const bars = await build({ ...base, rows: field('product'), columns: field('sum'), mark: 'bar' }, decades, styled);
    assert.ok(bars.items.filter(p => p.kind === 'text').every(p => p.font === 'Georgia, serif'));
    assert.ok(marks(bars.items).every(p => JSON.stringify(p.radius) === '[0,4,4,0]'), 'the far end of a bar that runs right is its right end');
    const grid = bars.items.filter(p => p.kind === 'path' && p.dash);
    assert.ok(grid.length > 0 && grid.every(p => p.stroke === styled.grid && JSON.stringify(p.dash) === '[1,3]'));
    // The grid is painted under the bars, though a stroked line is a different kind of primitive than a bar.
    assert.ok(grid.every(p => p.under));
    const svg = await sceneToSVG(buildScene(bars.m, { x: 0, y: 0, width: bars.m.width, height: bars.m.height }, { theme: styled }));
    assert.ok(svg.indexOf('stroke-dasharray') > 0 && svg.indexOf('stroke-dasharray') < svg.indexOf(lightTheme.mark), 'dashed grid lines come before the first bar');
    // The zero line stays solid.
    assert.ok(bars.items.some(p => p.kind === 'rect' && p.fill === styled.zero && p.width === 1));
    const upright = await build({ ...base, columns: field('product'), rows: field('sum'), mark: 'bar' }, decades.map(r => ({ ...r, value: -r.value })), styled);
    assert.ok(marks(upright.items).every(p => JSON.stringify(p.radius) === '[0,0,4,4]'), 'a bar that runs down is rounded at the bottom');
    const line = await build({ ...base, columns: field('product'), rows: field('sum'), mark: 'line' }, decades, styled);
    assert.equal(line.items.find(p => p.kind === 'path' && !p.dash)!.strokeWidth, 2.5);
    const points = await build({ ...base, columns: field('product'), rows: field('sum'), mark: 'point' }, decades, styled);
    assert.ok(marks(points.items).every(p => p.strokeWidth === 3 && p.fill === 'transparent'));
    const filled = await build({ ...base, columns: field('product'), rows: field('sum'), mark: 'point' }, decades, { ...styled, pointFilled: true });
    assert.ok(marks(filled.items).every(p => p.fill !== 'transparent' && !p.stroke));
    // Without these the scene is what it was.
    const plain = await build({ ...base, rows: field('product'), columns: field('sum'), mark: 'bar' }, decades);
    assert.ok(plain.items.every(p => !p.font && !p.radius && !p.dash));
});

test('one negative log facet can share the sheet with a positive log facet and still zoom independently', async () => {
    const spec: WorksheetSpec = { ...base, mark: 'point', columns: nest(field('region'), field('product')), rows: field('sum'),
        scales: { rows: { type: 'log' } }, scaleScope: { rows: 'pane' } };
    const data = ['E', 'W'].flatMap(region => decades.map(d => ({ ...d, region, value: region === 'E' ? -d.value : d.value })));
    const plan = compileWorksheet(spec), results = await executePlan(plan, reference(data));
    const m = buildModel(plan, results);
    assert.deepEqual(m.panes.map(p => p.yDomain), [[-1000, -1], [1, 1000]]);
    assert.equal(m.warnings, undefined);
    const scene = fullScene(m);
    const hits = marks(scene.items);
    assert.equal(hits.length, 8);
    for (const p of hits) {
        const axis = axesAt(m, scene.body, { x: 0, y: 0, width: m.width, height: m.height }, p.x, p.y).y!;
        assert.equal(axis.leaf.scale!.domain[0] < 0, p.selection!.values.region === 'E');
    }
    const zoom = { [m.panes[0].yAxis!.scale!.key!]: [-100, -10] as const };
    const zoomed = buildModel(plan, results, undefined, undefined, zoom);
    assert.equal(marks(fullScene(zoomed).items).length, 6);
    assert.deepEqual(zoomed.panes[1].yDomain, [1, 1000]);
});

test('unclipped timestamp bars preserve the themed ends at fractional pixel positions', async () => {
    const spec: WorksheetSpec = {
        ...base, instances: { ...instances, date: { id: 'date', field: 'date', label: 'Date', display: 'continuous', scale: 'time' } },
        rows: field('sum'), columns: field('date'), mark: 'bar', pane: { width: 800 },
    };
    const data = Array.from({ length: 365 }, (_, i) => ({ date: i * 86400000, value: i + 1 }));
    const { items } = await build(spec, data, { ...lightTheme, barRadius: 4 });
    assert.equal(marks(items).length, data.length);
    for (const bar of marks(items)) assert.deepEqual(bar.radius, [4, 4, 0, 0]);
});
