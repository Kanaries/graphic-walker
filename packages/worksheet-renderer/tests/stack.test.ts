import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet } from '../src/compiler';
import { darkTheme } from '../src/color';
import { worksheetImageScene } from '../src/imageExport';
import { buildScene } from '../src/scene';
import { metrics } from '../src/layout';
import { concat, field, nest, type Row, type WorksheetSpec } from '../src/types';
import { fields, fullScene, model, near } from './helpers';

const instances = { ...fields(['product', 'segment', 'region'], { sum: ['value', 'sum'] }),
    month: { id: 'month', field: 'month', label: 'Month', display: 'continuous' as const, scale: 'time' as const } };
const base = { kind: 'worksheet' as const, specVersion: 2 as const, instances };
// p piles 10 + 30, q piles 20 + 20 + 60.
const piles: Row[] = [{ product: 'p', segment: 'a', value: 10 }, { product: 'p', segment: 'b', value: 30 },
    { product: 'q', segment: 'a', value: 20 }, { product: 'q', segment: 'b', value: 20 }, { product: 'q', segment: 'c', value: 60 }];
const bars: WorksheetSpec = { ...base, rows: field('product'), columns: field('sum'), mark: 'bar', color: 'segment' };
const intervals = (m: Awaited<ReturnType<typeof model>>) => m.panes.flatMap(p => p.marks).map(k => [k.record.product, k.record.segment, k.start, k.end]);

test('stack and box series default to natural order and retain typed numeric and date order', async () => {
    for (const [values, categoryOrder, expected] of [
        [['g10', 'g2'], undefined, ['g2', 'g10']],
        [['g10', 'g2'], 'natural', ['g2', 'g10']],
        [['g2', 'g10'], 'lexical', ['g10', 'g2']],
        [[10, 2], 'lexical', [2, 10]],
        [[new Date(10), new Date(2)], 'lexical', [new Date(2), new Date(10)]],
    ] as const) {
        const rows = values.map(segment => ({ product: 'p', segment, value: 1 }));
        const bar = await model({ ...bars, categoryOrder }, rows);
        assert.deepEqual(bar.panes[0].marks.map(m => m.record.segment), expected);
        const boxes = await model({ ...bars, categoryOrder, mark: 'boxplot' }, rows);
        assert.deepEqual(boxes.panes[0].marks.map(m => [m.record.segment, m.slot]), expected.map((v, i) => [v, [i, 2]]));
    }
});

test('lexical stack order breaks category ties without changing numeric series or unstacked paint order', async () => {
    const spec: WorksheetSpec = { ...bars, categoryOrder: 'lexical', opacity: 'region', instances: {
        ...instances, segment: { ...instances.segment, display: 'continuous', dimension: true },
    } };
    const rows = ['10', '2'].flatMap(segment => ['g2', 'g10'].map(region => ({ product: 'p', segment, region, value: 1 })));
    const order = async (stack: boolean) => (await model({ ...spec, stack }, rows)).panes[0].marks.map(m => [m.record.segment, m.record.region]);
    assert.deepEqual(await order(true), [['2', 'g10'], ['2', 'g2'], ['10', 'g10'], ['10', 'g2']]);
    assert.deepEqual(await order(false), [['2', 'g2'], ['2', 'g10'], ['10', 'g2'], ['10', 'g10']]);
});

test('normalize stacks shares, so every pile runs from 0 to 100%', async () => {
    const m = await model({ ...bars, stack: 'normalize' }, piles);
    assert.deepEqual(intervals(m), [['p', 'a', 0, .25], ['q', 'a', 0, .2], ['p', 'b', .25, 1], ['q', 'b', .2, .4], ['q', 'c', .4, 1]]);
    const leaf = m.columns.leaves[0];
    assert.deepEqual(leaf.scale!.domain, [0, 1]);
    assert.deepEqual([leaf.scale!.labels![0], leaf.scale!.labels!.at(-1)], ['0%', '100%']);
    const scene = fullScene(m);
    // Both piles end at the same place although q is more than twice p.
    const ends = scene.items.filter(p => p.selection).map(p => p.x + p.width!);
    assert.ok(near(Math.max(...ends.slice(0, 5)), m.frame.left + leaf.size - metrics.scalePadEnd));
    const byProduct = (product: string) => Math.max(...scene.items.filter(p => p.selection?.values.product === product).map(p => p.x + p.width!));
    assert.ok(near(byProduct('p'), byProduct('q'), .01));
    assert.match(scene.items.find(p => p.selection?.values.product === 'p' && p.selection.values.segment === 'a')!.tooltip!, /SUM: 10\n(.*\n)?Share: 25%$/);
    assert.ok(scene.items.some(p => p.layer === 'xAxis' && p.text === '100%'));
});
test('normalize piles magnitudes, and a pile that adds up to nothing draws nothing', async () => {
    const m = await model({ ...bars, stack: 'normalize' }, [{ product: 'p', segment: 'a', value: -10 }, { product: 'p', segment: 'b', value: 30 }, { product: 'z', segment: 'a', value: 0 }]);
    assert.deepEqual(intervals(m).filter(i => i[0] === 'p'), [['p', 'a', 0, .25], ['p', 'b', .25, 1]]);
    assert.equal(fullScene(m).items.filter(p => p.selection).length, 2);
});
test('center places each pile halfway across the largest pile', async () => {
    const m = await model({ ...bars, stack: 'center' }, piles);
    assert.deepEqual(intervals(m), [['p', 'a', 30, 40], ['q', 'a', 0, 20], ['p', 'b', 40, 70], ['q', 'b', 20, 40], ['q', 'c', 40, 100]]);
    assert.deepEqual(m.columns.leaves[0].scale!.domain, [0, 100]);
});
test('stack: true is unchanged and stack: false overlaps from zero, longest painted first', async () => {
    assert.deepEqual(intervals(await model({ ...bars, stack: true }, piles)).filter(i => i[0] === 'p'), [['p', 'a', 0, 10], ['p', 'b', 10, 40]]);
    const loose = await model({ ...bars, stack: false }, piles);
    assert.deepEqual(intervals(loose).filter(i => i[0] === 'q').map(i => i[3]), [60, 20, 20]);
    assert.deepEqual(loose.columns.leaves[0].scale!.domain, [0, 60]);
    // Bars reach back to zero even on an axis told not to start there.
    const free = await model({ ...bars, stack: false, instances: { ...instances, sum: { ...instances.sum, zero: false } } }, piles);
    assert.equal(free.columns.leaves[0].scale!.domain[0], 0);
});

// ---- area
const months = ['2024-01-01', '2024-02-01', '2024-03-01'];
const series: Row[] = months.flatMap((month, i) => [{ month, segment: 'a', value: 10 * (i + 1) }, { month, segment: 'b', value: 5 }]);
const area: WorksheetSpec = { ...base, rows: field('sum'), columns: field('month'), mark: 'area', color: 'segment' };
const corners = (path: string) => path.replace(/[MZ]/g, '').split('L').map(p => p.split(',').map(Number));

test('stacked areas fill from where the pile has reached to where the series ends', async () => {
    const m = await model(area, series);
    const scene = fullScene(m);
    const shapes = scene.items.filter(p => p.kind === 'shape');
    assert.equal(shapes.length, 2);
    assert.deepEqual(m.rows.leaves[0].scale!.domain, [0, 35]);
    const [b, a] = shapes.map(p => corners(p.path!));
    // Three points out along the upper edge and three back along the lower one.
    assert.equal(b.length, 6);
    // On a vertical stack b sits on the baseline and a on its upper edge.
    assert.deepEqual(a.slice(3).reverse(), b.slice(0, 3));
    assert.ok(b.slice(3).every(([, y]) => near(y, b[5][1], .01)));
    // Each series has an outline on its upper edge and a spot per point that answers the pointer.
    assert.equal(scene.items.filter(p => p.kind === 'path').length, 2);
    const spots = scene.items.filter(p => p.kind === 'symbol' && p.selection);
    assert.equal(spots.length, 6);
    assert.ok(spots.every(p => p.fill === 'transparent' && p.tooltip));
    const top = spots.find(p => p.selection!.values.segment === 'a' && String(p.selection!.values.month) === months[2])!;
    assert.ok(near(top.y, a[2][1], .1), 'the spot of a stacked series sits on its upper edge, not at its own value');
});
test('a sparse area ends at the adjacent stack boundary in either orientation without crossing the gap', async () => {
    const data = Array.from({ length: 12 }, (_, i) => ['a', 'm', 'z']
        .filter(s => s !== 'm' || i === 1 || i === 9)
        .map(segment => ({ month: Date.UTC(2024, 0, i + 1), segment, value: (segment === 'm' ? 6 : 1) + i % 4 }))).flat();
    for (const horizontal of [false, true]) for (const stack of [true, 'normalize', 'center'] as const) {
        const spec: WorksheetSpec = horizontal ? { ...area, rows: area.columns, columns: area.rows, stack } : { ...area, stack };
        const scene = fullScene(await model(spec, data));
        const shapes = scene.items.filter(p => p.kind === 'shape').map(p => corners(p.path!));
        assert.equal(shapes.length, 4);
        const [bottom, first, last, top] = shapes;
        for (const [part, start] of [[first, 0], [last, 8]] as const) {
            assert.equal(part.length, 6);
            assert.deepEqual(part.slice(3).reverse(), bottom.slice(start, start + 3));
            assert.deepEqual(part.slice(0, 3), top.slice(12).reverse().slice(start, start + 3));
            assert.deepEqual(part[0], part[5]);
            assert.deepEqual(part[2], part[3]);
            assert.notDeepEqual(part[1], part[4]);
        }
        const strokes = scene.items.filter(p => p.kind === 'path' && !p.under);
        assert.equal(strokes[1].path!.match(/M/g)!.length, 2, 'the outline must not bridge missing positions');
        assert.equal(scene.items.filter(p => p.selection).length, data.length);
    }
});

test('unique detail series need at most their own value and two adjacent zeros', async () => {
    const data = Array.from({ length: 500 }, (_, i) => ({ month: Date.UTC(2024, 0, i % 100 + 1), value: i + 1, segment: String(i) }));
    const m = await model({ ...area, color: undefined, detail: ['segment'] }, data);
    const { items } = fullScene(m);
    const shapes = items.filter(p => p.kind === 'shape');
    assert.equal(shapes.length, data.length);
    assert.ok(shapes.every(p => corners(p.path!).length <= 6));
    assert.equal(items.filter(p => p.selection).length, data.length);
});

test('unstacked areas all start from zero and let each other show through', async () => {
    const stackedOpacity = fullScene(await model(area, series)).items.find(p => p.kind === 'shape')!.opacity!;
    const scene = fullScene(await model({ ...area, stack: false }, series));
    const shapes = scene.items.filter(p => p.kind === 'shape');
    const bases = shapes.map(p => corners(p.path!).slice(3).map(([, y]) => y));
    assert.ok(bases.flat().every(y => near(y, bases[0][0], .01)));
    assert.ok(shapes[0].opacity! < stackedOpacity);
});
test('normalized areas fill the whole height at every position', async () => {
    const m = await model({ ...area, stack: 'normalize' }, series);
    const [, b] = fullScene(m).items.filter(p => p.kind === 'shape').map(p => corners(p.path!));
    const leaf = m.rows.leaves[0];
    assert.ok(b.slice(0, 3).every(([, y]) => near(y, m.frame.top + metrics.scalePadEnd, .1)), 'the last series ends at 100% everywhere');
    assert.deepEqual(leaf.scale!.domain, [0, 1]);
});
test('a missing value breaks an area, and a lone point is still drawn', async () => {
    const holes: Row[] = [{ month: months[0], value: 4 }, { month: months[1], value: null }, { month: months[2], value: 6 }];
    const scene = fullScene(await model({ ...area, color: undefined }, holes));
    assert.equal(scene.items.filter(p => p.kind === 'shape').length, 0, 'no segment has two points');
    const slivers = scene.items.filter(p => p.kind === 'rect' && p.layer === 'body' && p.width === 3);
    assert.equal(slivers.length, 2);
    assert.ok(slivers.every(p => p.height! > 10));
});
test('areas run along members too, sideways when the measure is on columns, and need one measure axis', async () => {
    const data: Row[] = ['x', 'y', 'z'].map((product, i) => ({ product, region: 'r', value: i + 1 }));
    const down = fullScene(await model({ ...base, rows: field('product'), columns: field('sum'), mark: 'area' }, data));
    const [shape] = down.items.filter(p => p.kind === 'shape');
    const points = corners(shape.path!);
    // Upper edge: x grows with the value while y steps down the members.
    assert.ok(points[0][0] < points[1][0] && points[1][0] < points[2][0]);
    assert.ok(points[0][1] < points[1][1] && points[1][1] < points[2][1]);
    assert.ok(points.slice(3).every(([x]) => near(x, points[5][0], .01)), 'the lower edge is the zero line');
    const nested = await model({ ...base, rows: field('sum'), columns: nest(field('region'), field('product')), mark: 'area' }, data);
    assert.equal(fullScene(nested).items.filter(p => p.kind === 'shape').length, 1);
    assert.throws(() => compileWorksheet({ ...base, rows: field('product'), columns: field('region'), mark: 'area' }), /Area marks need one measure axis/);
});

test('categorical areas opt in per worksheet and leave other panes and empty charts unchanged', async () => {
    const spec: WorksheetSpec = { ...base, mark: 'area', rows: concat(field('segment'), field('sum')), columns: field('product') };
    assert.throws(() => compileWorksheet(spec), /Area marks need one measure axis/);
    const enabled = { ...spec, allowCategoricalArea: true };
    const scene = fullScene(await model(enabled, piles));
    assert.equal(scene.items.filter(p => p.kind === 'shape').length, 1, 'the sum pane still draws its area');
    const hits = scene.items.filter(p => p.selection && p.opacity === 0);
    assert.equal(hits.length, piles.length);
    assert.ok(hits.every(p => p.fill === 'transparent' && p.selection?.values.segment));
    assert.throws(() => compileWorksheet({ ...enabled, rows: { kind: 'empty' }, columns: { kind: 'empty' } }), /Area marks need one measure axis/);
});

test('a categorical area only outlines selected anchors, leaving the saved image and cleared viewport blank', async () => {
    const sheet = await model({ ...base, mark: 'area', allowCategoricalArea: true, rows: field('product'), columns: field('segment') }, piles);
    const viewport = { x: 0, y: 0, width: sheet.width, height: sheet.height };
    const initial = buildScene(sheet, viewport, { theme: darkTheme });
    const hits = initial.items.filter(p => p.selection);
    const selected = new Set([hits[0].selection!.id, hits[2].selection!.id]);
    const active = buildScene(sheet, viewport, { theme: darkTheme, selected }).items.filter(p => p.selection);
    assert.deepEqual(active.filter(p => p.stroke).map(p => p.selection!.id), [...selected]);
    assert.ok(active.every(p => p.fill === 'transparent' && (selected.has(p.selection!.id)
        ? p.stroke === darkTheme.muted && p.opacity !== 0
        : p.opacity === 0)));
    assert.deepEqual(worksheetImageScene(sheet, darkTheme), initial);
    assert.deepEqual(buildScene(sheet, viewport, { theme: darkTheme, selected: new Set() }), initial);
});

for (const mark of ['point', 'circle', 'line', 'tick', 'text'] as const) {
    test(mark + ' with normalize uses cumulative endpoints and retains each original record', async () => {
        const spec: WorksheetSpec = { ...bars, mark, stack: 'normalize' };
        for (const vertical of [true, false]) {
            const m = await model(vertical ? { ...spec, columns: bars.rows, rows: bars.columns } : spec, piles);
            const leaf = (vertical ? m.rows : m.columns).leaves[0];
            assert.deepEqual(leaf.scale?.domain, [0, 1]);
            assert.equal(leaf.scale?.labels?.at(-1), '100%');
            const expected = vertical
                ? { pa: 1, pb: .75, qa: 1, qb: .8, qc: .6 }
                : { pa: .25, pb: 1, qa: .2, qb: .4, qc: 1 };
            const scene = fullScene(m);
            const points = scene.items.filter(p => p.selection);
            assert.equal(points.length, piles.length);
            for (const point of points) {
                const row = point.selection!.values;
                const id = String(row.product) + String(row.segment);
                const fraction = expected[id as keyof typeof expected];
                const distance = metrics.scalePadStart + fraction * (leaf.size - metrics.scalePadStart - metrics.scalePadEnd);
                const pos = vertical ? m.frame.top + leaf.size - distance : m.frame.left + distance;
                const actual = vertical ? point.y + (point.height ?? 0) / 2 - (mark === 'text' ? point.fontSize! * .36 : 0)
                    : point.x + (point.width ?? 0) / 2;
                assert.ok(near(actual, pos, mark === 'tick' ? .51 : .0001), id + ' ' + actual + ' expected ' + pos);
                assert.equal(row.__ws_sum, piles.find(r => r.product === row.product && r.segment === row.segment)!.value);
                assert.match(point.tooltip!, /Share: /);
                assert.ok(point.tooltip!.includes('SUM: ' + row.__ws_sum));
            }
        }
    });
}

test('normalized lines group repeated dates and series, with an independent denominator per date', async () => {
    const m = await model({ ...area, mark: 'line', stack: 'normalize' }, series);
    assert.deepEqual(m.panes[0].marks.map(t => t.end), [1 / 3, 1 / 5, 1 / 7, 1, 1, 1]);
    const paths = fullScene(m).items.filter(p => p.kind === 'path' && !p.under);
    assert.equal(paths.length, 2);
    assert.ok(paths.every(p => corners(p.path!).length === 3));
    const plain = await model({ ...area, mark: 'line', stack: true }, series);
    assert.deepEqual(plain.panes[0].yDomain, [0, 30]);
});

test('normalizing a raw point pile preserves ties, signed values and omissions', async () => {
    const raw = { ...instances, value: { id: 'value', field: 'value', label: 'Value', display: 'continuous' as const } };
    const m = await model({ ...bars, instances: raw, mark: 'point', stack: 'normalize', columns: field('product'), rows: field('value') }, [
        { product: 'p', segment: 'a', value: 10 }, { product: 'p', segment: 'a', value: -20 },
        { product: 'p', segment: 'b', value: 6 }, { product: 'q', segment: 'b', value: 0 },
    ]);
    const drawn = fullScene(m).items.filter(p => p.selection);
    assert.equal(drawn.length, 3);
    assert.deepEqual(m.panes[0].marks.filter(t => t.record.product === 'p').map(t => t.end), [6 / 36, 16 / 36, 1]);
});

test('explicit normalization uses the first quantitative axis, never a time axis or a category', async () => {
    const spec: WorksheetSpec = { ...bars, stack: 'normalize', mark: 'point' };
    const both = await model({ ...spec, instances: { ...instances, other: { ...instances.sum, id: 'other', field: 'cost' } }, rows: field('other') },
        [{ segment: 'a', value: 2, cost: 17 }, { segment: 'b', value: 8, cost: 17 }]);
    assert.deepEqual(both.panes[0].xDomain, [0, 1]);
    assert.deepEqual(both.panes[0].yDomain, [0, 17]);
    assert.deepEqual(both.panes[0].marks.map(t => t.end), [.2, 1]);
    const time = await model({ ...spec, columns: field('month') }, [{ month: '2024-01-01', product: 'p', segment: 'a' }]);
    assert.equal(time.panes[0].marks[0].share, undefined);
    assert.ok(time.panes[0].xDomain[0] > 100000);
});

test('non-linear axes keep original positions instead of stacking to fractions outside the range', async () => {
    for (const type of ['log', 'sqrt', 'symlog', 'pow'] as const) {
        for (const mark of ['point', 'line', 'circle', 'tick', 'text'] as const) {
            const m = await model({ ...bars, mark, stack: 'normalize', rows: field('sum'), columns: field('product'),
                scales: { rows: { type, min: 1, max: 100 } } }, piles);
            assert.deepEqual(m.panes[0].yDomain, [1, 100]);
            assert.ok(m.rows.leaves[0].scale!.labels!.every(label => !label.includes('%')));
            assert.equal(fullScene(m).items.filter(p => p.selection).length, 5);
            assert.ok(m.panes[0].marks.every(t => t.share === undefined));
        }
    }
});

test('text alone can order a normalized stack', async () => {
    const m = await model({ ...bars, mark: 'text', stack: 'normalize', color: undefined, text: 'segment', rows: field('sum'), columns: field('product') }, piles);
    const p = m.panes[0].marks.filter(t => t.record.product === 'p');
    assert.deepEqual(p.map(t => [t.record.segment, t.end]), [['b', .75], ['a', 1]]);
});

test('a gap in a normalized line adds a zero contribution to the path without creating records', async () => {
    const rows = series.filter(r => !(r.month === months[1] && r.segment === 'b'));
    const m = await model({ ...area, mark: 'line', stack: 'normalize' }, rows);
    const scene = fullScene(m);
    assert.equal(m.panes[0].records.length, 5);
    assert.equal(scene.items.filter(p => p.selection).length, 5);
    const paths = scene.items.filter(p => p.kind === 'path' && !p.under).map(p => corners(p.path!));
    assert.equal(paths.length, 2);
    assert.deepEqual(paths.map(p => p.length), [3, 3]);
    assert.ok(near(paths[0][1][1], m.frame.top + m.rows.size - metrics.scalePadStart));
    assert.ok(near(paths[1][1][1], m.frame.top + metrics.scalePadEnd));
});

test('normalized line order is stable across shuffled Details and independent facets', async () => {
    const spec: WorksheetSpec = { ...area, columns: nest(field('region'), field('month')), color: undefined,
        detail: ['segment'], mark: 'line', stack: 'normalize', scaleScope: { rows: 'pane' } };
    const data = ['East', 'West'].flatMap(region => months.flatMap((month, i) => {
        const pair = ['a', 'b'].map(segment => ({ month, segment, region, value: segment === 'b' ? 10 : region === 'East' ? 30 : 10 }));
        return i % 2 ? pair : pair.reverse();
    }));
    const m = await model(spec, data);
    assert.equal(m.panes.length, 2);
    for (const pane of m.panes) {
        assert.deepEqual(pane.yDomain, [0, 1]);
        for (const mark of pane.marks) {
            assert.equal(mark.end, mark.record.segment === 'a' ? 1 : mark.record.region === 'East' ? .25 : .5);
        }
    }
    assert.notEqual(m.panes[0].yAxis!.scale!.key, m.panes[1].yAxis!.scale!.key);
});

test('a zoom on signed values cannot hide the marks when switching to normalize or center', async () => {
    for (const mark of ['bar', 'point', 'line', 'area'] as const) {
        const plain = await model({ ...area, mark, stack: false }, series);
        const shares = await model({ ...area, mark, stack: 'normalize' }, series);
        const center = await model({ ...area, mark, stack: 'center' }, series);
        const modes = [plain, shares, center];
        assert.equal(new Set(modes.map(m => m.rows.leaves[0].scale!.key)).size, 3);
        assert.equal(new Set(modes.map(m => m.columns.leaves[0].scale!.key)).size, 1);
        assert.deepEqual(shares.panes[0].yDomain, [0, 1]);
    }
});
