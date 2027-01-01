import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lightTheme } from '../src/color';
import { buildScene } from '../src/scene';
import { compileWorksheet, executePlan } from '../src/compiler';
import { buildModel } from '../src/model';
import { scaleInsets } from '../src/layout';
import { field, nest, type AxisLeaf, type ScaleOptions, type WorksheetSpec } from '../src/types';
import { sceneToSVG } from '../src/vegaBackend';
import { acceptsRange, position } from '../src/warp';
import { axesAt, panned, withRange, zoomed } from '../src/zoom';
import { fields, fullScene, model, near, reference } from './helpers';

const base: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'point', columns: field('sum'), rows: field('product'),
    instances: fields(['product', 'region'], { sum: ['value', 'sum'] }),
};
const data = (...values: (number | null)[]) => values.map((value, i) => ({ product: String(i), value }));
const spec = (options: ScaleOptions, horizontal = true): WorksheetSpec => horizontal
    ? { ...base, scales: { columns: options } }
    : { ...base, columns: base.rows, rows: base.columns, scales: { rows: options } };
const width = (leaf: AxisLeaf) => leaf.size - scaleInsets(leaf).start - scaleInsets(leaf).end;
const cases = [
    { type: 'linear', values: [10, 8, 6] },
    { type: 'sqrt', values: [16, 4, 0] },
    { type: 'symlog', values: [10, 0, -10] },
    { type: 'pow', values: [20, 10, 0] },
    { type: 'log', values: [100, 10, 1] },
    { type: 'log', values: [-1, -10, -100] },
] as const;

for (const horizontal of [true, false]) {
    const shelf = horizontal ? 'columns' : 'rows';
    for (const { type, values: [min, mid, max] } of cases) {
        test(`descending ${type} ${shelf} ${min} to ${max} keep coordinates, ticks, zoom and pan in screen order`, async () => {
            const plan = compileWorksheet(spec({ min, max, type }, horizontal));
            const results = await executePlan(plan, reference(data(min, mid, max, min + 1, max - 1)));
            const m = buildModel(plan, results);
            const leaf = m[shelf].leaves[0], scale = leaf.scale!;
            assert.deepEqual(scale.domain, [min, max]);
            assert.deepEqual(scale.full, [min, max]);
            assert.ok(scale.ticks.length >= 2 && scale.ticks.every((n, i) => n <= min && n >= max && (!i || scale.ticks[i - 1] > n)));
            assert.ok(scale.labels!.filter(Boolean).length >= 2);
            const scene = fullScene(m);
            const points = scene.items.filter(p => p.selection);
            assert.deepEqual(points.map(p => p.selection!.values.product), ['0', '1', '2']);
            const projected = points.map(p => horizontal ? p.x : -p.y);
            assert.ok(near(projected[2] - projected[0], width(leaf), 1e-8));
            assert.ok(near(projected[1] - projected[0], width(leaf) / 2, 1e-8));
            const pointer = axesAt(m, scene.body, { x: 0, y: 0, width: m.width, height: m.height }, points[1].x, points[1].y);
            assert.ok(near((horizontal ? pointer.x : pointer.y)!.t, .5, 1e-8));
            const range = zoomed(leaf, scale.domain, .5, .5);
            assert.ok(range[0] < min && range[1] > max && range[0] > range[1]);
            assert.ok(near(position(range, mid, type), .5, 1e-8));
            const zoom = withRange({}, leaf, range);
            const closer = buildModel(plan, results, undefined, undefined, zoom);
            assert.deepEqual(fullScene(closer).items.filter(p => p.selection).map(p => p.selection!.values.product), ['1']);
            const shifted = panned(leaf, range, width(leaf) / 4);
            assert.ok(near(position(shifted, mid, type), .75, 1e-8));
            assert.deepEqual(buildModel(plan, results, undefined, undefined, withRange(zoom, leaf, shifted))[shelf].leaves[0].scale!.domain, shifted);
            assert.deepEqual(withRange(zoom, leaf, scale.full!), {});
            assert.doesNotMatch(await sceneToSVG(scene), /NaN|Infinity/);
        });
    }

    test(`a descending signed log on ${shelf} draws bars from the first endpoint and clips bars outside it`, async () => {
        for (const [min, max, before] of [[100, 1, 100.001], [-1, -100, -.99999]]) {
            const mid = min > 0 ? 10 : -10;
            const m = await model({ ...spec({ min, max, type: 'log' }, horizontal), mark: 'bar' }, data(min, mid, max, before));
            const leaf = m[shelf].leaves[0], bars = fullScene(m).items.filter(p => p.selection);
            // Paint longer nonstacking intervals first for either sign.
            assert.deepEqual(bars.map(p => p.selection!.values.product), ['2', '1', '0']);
            const sizes = bars.map(p => horizontal ? p.width! : p.height!).reverse();
            assert.equal(sizes[0], .5);
            assert.ok(near(sizes[1], width(leaf) / 2, 1e-8));
            assert.ok(near(sizes[2], width(leaf), 1e-8));
            for (const bar of bars) {
                const start = horizontal ? bar.x - m.frame.left : m.frame.top + leaf.size - bar.y - bar.height!;
                assert.ok(near(start, scaleInsets(leaf).start, 1e-8));
            }
        }
    });
}

test('a single numeric bound can pass the observed opposite end without discarding it', async () => {
    for (const [options, values, domain] of [
        [{ min: 15 }, [4, 6, 12], [15, 12]], [{ max: -10 }, [-1, 0, 1], [-1, -10]],
        [{ type: 'log', min: 1000 }, [1, 10, 100], [1000, 100]], [{ type: 'log', max: .1 }, [1, 10, 100], [1, .1]],
        [{ type: 'log', min: -.1 }, [-1, -10, -100], [-.1, -1]], [{ type: 'log', max: -1000 }, [-1, -10, -100], [-100, -1000]],
    ] as const) {
        const m = await model(spec(options), data(...values, null));
        assert.deepEqual(m.panes[0].xDomain, domain);
        assert.equal(fullScene(m).items.filter(p => p.selection).length, 1);
    }
});

test('stale descending log windows must keep both endpoints on the active side of zero', async () => {
    for (const [min, max] of [[100, 1], [-1, -100]]) {
        const plan = compileWorksheet(spec({ min, max, type: 'log' }));
        const results = await executePlan(plan, reference(data(min, max)));
        const leaf = buildModel(plan, results).columns.leaves[0], domain: [number, number] = [min, max];
        for (const stale of [[100, -10], [0, -1], [1, 0], [max, min]] as [number, number][]) {
            assert.equal(acceptsRange(stale, domain, 'log'), false);
            const rebuilt = buildModel(plan, results, undefined, undefined, { [leaf.scale!.key!]: stale });
            assert.deepEqual(rebuilt.panes[0].xDomain, domain);
            assert.deepEqual(zoomed(leaf, stale, .5, .5), zoomed(leaf, domain, .5, .5));
            assert.deepEqual(panned(leaf, stale, 3), panned(leaf, domain, 3));
        }
    }
});

test('equal and empty bounds keep finite scales and never give missing positions ticks', async () => {
    for (const type of ['linear', 'log'] as const) for (const value of [-10, 0, 10]) {
        const m = await model(spec({ type, min: value, max: value }), data(value));
        const { domain } = m.columns.leaves[0].scale!;
        assert.ok(domain.every(Number.isFinite) && domain[0] < domain[1]);
        if (type === 'log') assert.ok(domain[0] * domain[1] > 0);
        assert.doesNotMatch(await sceneToSVG(fullScene(m)), /NaN|Infinity/);
    }
    for (const bound of [{ min: 15 }, { max: -10 }, { type: 'log', min: 10 }, { type: 'log', max: -10 }] as const) {
        const m = await model({ ...spec(bound), columns: nest(field('region'), field('sum')), scaleScope: 'pane' },
            [{ product: 'A', region: 'empty', value: null }]);
        const { domain, ticks } = m.panes[0].xAxis!.scale!;
        assert.ok(domain.every(Number.isFinite) && domain[0] < domain[1]);
        assert.deepEqual(ticks, []);
        assert.equal(fullScene(m).items.filter(p => p.selection).length, 0);
    }
});

test('caps, labels, and the two sides of a signed bar follow its screen direction', async () => {
    for (const horizontal of [true, false]) {
        const m = await model({ ...spec({ min: 10, max: -10 }, horizontal), mark: 'bar', stack: false, text: 'product' }, data(5, -5));
        const { items } = buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }, { theme: { ...lightTheme, barRadius: 4 } });
        const [positive, negative] = items.filter(p => p.selection);
        assert.deepEqual(positive.radius, horizontal ? [4, 0, 0, 4] : [0, 0, 4, 4]);
        assert.deepEqual(negative.radius, horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]);
        const label = (id: string) => items.find(p => p.layer === 'body' && p.text === id)!;
        if (horizontal) {
            assert.ok(label('0').x < positive.x && label('1').x > negative.x + negative.width!);
            assert.ok(near(positive.x + positive.width!, negative.x, 1e-8));
        } else {
            assert.ok(label('0').y > positive.y + positive.height! && label('1').y < negative.y);
            assert.ok(near(negative.y + negative.height!, positive.y, 1e-8));
        }
    }
});

const corners = (path: string) => path.replace(/[MZ]/g, '').split('L').map(p => p.split(',').map(Number));
test('descending log areas start at the same baseline as their bars, on both axes and both signs', async () => {
    for (const horizontal of [true, false]) for (const [min, max] of [[100, 1], [-1, -100]]) {
        const m = await model({ ...spec({ min, max, type: 'log' }, horizontal), mark: 'area' }, data(min, min > 0 ? 10 : -10, max));
        const area = corners(fullScene(m).items.find(p => p.kind === 'shape')!.path!);
        const edge = horizontal ? 0 : 1;
        assert.equal(area.length, 6);
        assert.ok(area.slice(3).every(p => p[edge] === area[0][edge]));
        assert.ok(near(Math.abs(area[2][edge] - area[0][edge]), width(m[horizontal ? 'columns' : 'rows'].leaves[0]), .1));
    }
});

test('a reversed normalized axis fills sparse area gaps from the positive stack', async () => {
    const rows = [1, 2, 3].flatMap(day => (day === 2 ? ['a', 'c'] : ['a', 'b', 'c']).map(product => ({ day, product, value: 1 })));
    const m = await model({
        ...base, columns: field('day'), rows: field('sum'), color: 'product', mark: 'area', stack: 'normalize',
        instances: { ...base.instances, day: { id: 'day', field: 'day', label: 'Day', display: 'continuous', scale: 'time' } },
        scales: { rows: { min: 1, max: 0 } },
    }, rows);
    const [a, b, c] = fullScene(m).items.filter(p => p.kind === 'shape').map(p => corners(p.path!));
    assert.deepEqual(b[1], a[1]);
    assert.deepEqual(b[1], c[4]);
    const labels = m.rows.leaves[0].scale!.labels!;
    assert.deepEqual([labels[0], labels.at(-1)], ['100%', '0%']);
});

test('log bins crossing zero extend to the near-zero edge in either direction', async () => {
    for (const [min, max] of [[100, 1], [-1, -100]]) {
        const m = await model({
            ...base, mark: 'bar', rows: field('sum'), columns: field('bin'),
            instances: { ...base.instances, bin: { id: 'bin', field: 'bin', label: 'Bin', display: 'continuous', scale: 'bin' } },
            scales: { columns: { type: 'log', min, max } },
        }, [{ bin: [-10, 10], value: 2 }]);
        const bar = fullScene(m).items.find(p => p.selection)!;
        const leaf = m.columns.leaves[0];
        assert.ok(near(bar.width!, width(leaf) / 2 - 1, 1e-8));
        assert.ok(near(bar.x - m.frame.left, scaleInsets(leaf).start + (min > 0 ? width(leaf) / 2 : 0) + .5, 1e-8));
    }
});

test('a line follows ascending data order even when both axes are reversed', async () => {
    const m = await model({
        ...base, mark: 'line', rows: field('sum'), columns: field('qty'),
        instances: { ...base.instances, qty: { id: 'qty', field: 'qty', label: 'Qty', display: 'continuous', dimension: true } },
        scales: { columns: { min: 10, max: 6 }, rows: { min: 100, max: 1, type: 'log' } },
    }, [{ qty: 8, value: 10 }, { qty: 10, value: 100 }, { qty: 6, value: 1 }]);
    const [a, b, c] = corners(fullScene(m).items.find(p => p.kind === 'path' && p.layer === 'body')!.path!);
    assert.ok(a[0] > b[0] && b[0] > c[0]);
    assert.ok(a[1] < b[1] && b[1] < c[1]);
});

test('a single manual bound can reverse one facet but never an omitted group', async () => {
    const m = await model({ ...spec({ min: 10, type: 'log' }), columns: nest(field('region'), field('sum')), scaleScope: 'pane' },
        [1, 100, 0, -5, null].map((value, i) => ({ product: 'one', region: String(i), value })));
    const scales = m.panes.map(p => p.xAxis!.scale!);
    assert.deepEqual(scales.slice(0, 2).map(s => s.domain), [[10, 1], [10, 100]]);
    assert.ok(scales.slice(2).every(s => s.ticks.length === 0 && s.domain[0] < s.domain[1]));
    assert.deepEqual(fullScene(m).items.filter(p => p.selection).map(p => p.selection!.values.region), ['0', '1']);
});

test('fractional facet offsets never leave selectable slivers for excluded log bars', async () => {
    for (const [min, max, excluded, far] of [[10, 20, .25, .025], [-20, -10, -.25, -.025], [20, 10, 800, 8000], [-10, -20, -.25, -.025]]) {
        for (const pane of [601 / 3, 602 / 3, 641 / 3]) {
            const m = await model({
                ...spec({ min, max, type: 'log' }), columns: nest(field('region'), field('sum')),
                mark: 'bar', pane: { width: pane },
            }, ['A', 'B', 'C'].flatMap(region => data(min, max, excluded, far).map(d => ({ ...d, region }))));
            const marks = fullScene(m).items.filter(p => p.selection);
            assert.equal(marks.length, 6, JSON.stringify({ min, max, pane, products: marks.map(p => p.selection!.values.product) }));
        }
    }
});

test('a split image with no marks retains the shared ticks supplied by the sheet', async () => {
    const plan = compileWorksheet({
        ...base, columns: nest(field('region'), field('x')), rows: field('y'),
        instances: {
            ...base.instances,
            x: { id: 'x', field: 'x', label: 'X', display: 'continuous', zero: false },
            y: { id: 'y', field: 'y', label: 'Y', display: 'continuous', zero: false },
        },
    });
    const gap = [{ region: 'C', x: 14, y: null }];
    const rows = [{ region: 'A', x: 2, y: 3 }, { region: 'B', x: 5, y: 9 }, ...gap];
    const source = await model(plan.spec, rows);
    const part = buildModel(plan, await executePlan(plan, reference(gap)), { width: 0, height: 0, boxSource: source, imageCell: true });
    assert.equal(fullScene(part).items.filter(p => p.selection).length, 0);
    for (const axis of ['columns', 'rows'] as const) {
        const inherited = part[axis].leaves[0].scale!;
        assert.deepEqual(inherited.domain, source[axis].leaves[0].scale!.domain);
        assert.ok(inherited.ticks.length > 0, axis);
    }
});
