import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { buildModel } from '../src/model';
import { metrics } from '../src/layout';
import { field, nest, type Row, type WorksheetSpec } from '../src/types';
import { fields, fullScene, model, near, reference } from './helpers';

const instances = {
    ...fields(['region', 'category', 'segment', 'name'], { sum: ['value', 'sum'] }),
    value: { id: 'value', field: 'value', label: 'Value', display: 'continuous' as const, zero: false },
};
const base = { kind: 'worksheet' as const, specVersion: 2 as const, instances };

// ---- point, circle, tick
const three: Row[] = [{ category: 'a', value: 1 }, { category: 'b', value: 2 }, { category: 'c', value: 3 }];
test('point is a hollow circle and circle a filled one', async () => {
    const marks = async (mark: WorksheetSpec['mark']) => fullScene(await model({ ...base, rows: field('sum'), columns: field('category'), mark }, three)).items.filter(p => p.selection);
    const points = await marks('point'), circles = await marks('circle');
    assert.equal(points.length, 3);
    assert.ok(points.every(p => p.kind === 'symbol' && p.fill === 'transparent' && p.stroke && p.strokeWidth), 'points are outlines');
    assert.ok(circles.every(p => p.kind === 'symbol' && p.fill !== 'transparent' && !p.stroke), 'circles are filled');
    assert.deepEqual(points.map(p => [p.x, p.y]), circles.map(p => [p.x, p.y]));
});
test('a tick is a thin line across its value axis', async () => {
    const upright = fullScene(await model({ ...base, rows: field('category'), columns: field('sum'), mark: 'tick' }, three)).items.filter(p => p.selection);
    assert.ok(upright.every(p => p.kind === 'rect' && p.width === 2 && near(p.height!, metrics.bandHeight * metrics.barFill)), 'ticks on a horizontal axis stand upright');
    const flat = fullScene(await model({ ...base, rows: field('sum'), columns: field('category'), mark: 'tick' }, three)).items.filter(p => p.selection);
    assert.ok(flat.every(p => p.kind === 'rect' && p.height === 2 && near(p.width!, metrics.bandWidth * metrics.barFill)), 'ticks on a vertical axis lie flat');
    assert.equal(new Set(flat.map(p => p.y)).size, 3, 'each tick sits at its own value');
});

// ---- arc
const shares: Row[] = [];
for (const region of ['East', 'West']) for (const category of ['x', 'y']) for (const [segment, value] of [['a', 1], ['b', 3]] as const) {
    if (region === 'West' && category === 'y' && segment === 'a') continue;
    shares.push({ region, category, segment, value: value * (region === 'East' ? 1 : 10) });
}
test('arc draws one pie per cell and a slice is its share of that cell', async () => {
    const m = await model({ ...base, rows: field('region'), columns: field('category'), mark: 'arc', color: 'segment', angle: 'sum' }, shares);
    assert.deepEqual([m.rows.leaves.length, m.columns.leaves.length], [2, 2]);
    assert.ok([...m.rows.leaves, ...m.columns.leaves].every(leaf => leaf.size === metrics.pieSize), 'every cell is one pie wide and high');
    const slices = fullScene(m).items.filter(p => p.kind === 'shape');
    assert.equal(slices.length, 7);
    const share = (region: string, category: string, segment: string) => {
        const mark = m.panes.flatMap(p => p.marks).find(k => k.record.region === region && k.record.category === category && k.record.segment === segment)!;
        return mark.end - mark.start;
    };
    // The same split in every cell although West is ten times larger: a pie shows shares, not sizes.
    assert.ok(near(share('East', 'x', 'a'), .25, 1e-9) && near(share('West', 'x', 'b'), .75, 1e-9));
    assert.ok(near(share('West', 'y', 'b'), 1, 1e-9), 'a lone slice is the whole disc');
    const centers = new Set(slices.map(p => `${p.x},${p.y}`));
    assert.equal(centers.size, 4, 'slices of one cell share a center');
    assert.ok(slices.every(p => p.path!.endsWith('Z') && p.selection && /Share: \d/.test(p.tooltip!)));
});
test('arc without an angle field gives every slice the same share, and takes no measure on an axis', async () => {
    const m = await model({ ...base, rows: { kind: 'empty' }, columns: { kind: 'empty' }, mark: 'arc', color: 'segment' }, shares);
    assert.deepEqual(m.panes[0].marks.map(k => k.end - k.start), [.5, .5]);
    assert.throws(() => compileWorksheet({ ...base, rows: field('sum'), columns: field('category'), mark: 'arc' }), /dimensions on rows and columns/);
});

// ---- box plot
const sample = [1, 2, 3, 4, 5, 6, 7, 8, 9, 40];
const records: Row[] = [];
for (const region of ['East', 'West']) for (const category of ['x', 'y', 'z']) for (const segment of ['a', 'b']) {
    if (region === 'West' && category === 'z') continue;
    sample.forEach((value, i) => records.push({ region, category, segment, name: `n${i}`, value: value + (segment === 'b' ? 100 : 0) }));
}
const boxes: WorksheetSpec = { ...base, rows: field('value'), columns: nest(field('region'), field('category')), mark: 'boxplot' };
test('a box summarises every record of its member: quartiles, whiskers and outliers', async () => {
    const rows = sample.map(value => ({ category: 'x', value }));
    const m = await model({ ...base, rows: field('value'), columns: field('category'), mark: 'boxplot' }, [...rows, { category: 'x', value: 5 }, { category: 'x', value: 5 }]);
    const [box, ...outliers] = m.panes[0].marks;
    // 1..9, 40 and two more fives: equal rows count, they are not merged by the query.
    assert.equal(box.box!.count, 12);
    assert.deepEqual([box.box!.q1, box.box!.median, box.box!.q3], [3.75, 5, 7.25]);
    assert.deepEqual([box.box!.low, box.box!.high], [1, 9], 'whiskers end at the furthest records within 1.5 box lengths');
    assert.deepEqual(outliers.map(k => [k.outlier, k.start]), [[true, 40]]);
    const scene = fullScene(m);
    const leaf = m.rows.leaves[0];
    const y = (value: number) => m.frame.top + leaf.size - metrics.scalePadStart - (value - leaf.scale!.domain[0]) / (leaf.scale!.domain[1] - leaf.scale!.domain[0]) * (leaf.size - metrics.scalePadStart - metrics.scalePadEnd);
    const body = scene.items.filter(p => p.kind === 'rect' && p.selection).sort((a, b) => b.width! * b.height! - a.width! * a.height!)[0];
    assert.ok(near(body.y, y(7.25)) && near(body.y + body.height!, y(3.75)), 'the box spans the quartiles');
    assert.deepEqual(leaf.scale!.domain, [1, 40], 'the axis covers whiskers and outliers and does not start from zero');
    assert.equal(scene.items.filter(p => p.kind === 'symbol').length, 1);
    assert.match(body.tooltip!, /Median: 5\n/);
    assert.deepEqual(body.selection!.predicates, [{ field: 'category', value: 'x' }]);
});
test('boxes nest under every header level and keep one member step', async () => {
    const m = await model(boxes, records);
    assert.equal(m.columns.levels.length, 2);
    assert.deepEqual(m.columns.groups.map(g => g.size), [3, 2].map(n => n * metrics.bandWidth));
    assert.equal(m.panes.flatMap(p => p.marks).filter(k => k.box).length, 5);
    assert.equal(m.plan.tasks[0].payload.workflow.at(-1)!.type, 'view');
    assert.deepEqual((m.plan.tasks[0].payload.workflow.at(-1) as any).query[0], { op: 'raw', fields: ['category', 'region', 'value'] });
});
test('boxes of different colors stand side by side in the same order in every pane', async () => {
    const m = await model({ ...boxes, color: 'segment' }, records);
    const bodies = fullScene(m).items.filter(p => p.kind === 'rect' && p.selection && p.height! > 4 && p.width! > 4);
    assert.equal(bodies.length, 10);
    const leaf = (p: typeof bodies[number]) => m.columns.leaves.find(l => p.x >= m.frame.left + l.offset && p.x < m.frame.left + l.offset + l.size)!;
    for (const segment of ['a', 'b']) {
        const offsets = bodies.filter(p => p.selection!.values.segment === segment).map(p => p.x - m.frame.left - leaf(p).offset);
        assert.ok(offsets.every(o => near(o, offsets[0], .01)), `segment ${segment} sits at ${[...new Set(offsets)]}`);
    }
    assert.ok(bodies.every(p => near(p.width!, bodies[0].width!, .01)));
    // Coloring by the field that already heads the members does not halve the boxes.
    const same = fullScene(await model({ ...boxes, color: 'category' }, records)).items.filter(p => p.kind === 'rect' && p.selection && p.height! > 4 && p.width! > 4);
    assert.ok(same.every(p => near(p.width!, metrics.bandWidth * metrics.barFill, .01)));
});
test('box size changes thickness on either axis and a grouped outlier stays with its box', async () => {
    const data = [1, 2, 3, 4, 5, 100, 50, 52, 55, 57, 59].map((value, i) => ({ category: 'x', segment: i < 6 ? 'a' : 'b', value }));
    for (const flat of [false, true]) {
        const m = await model({
            ...boxes, rows: field(flat ? 'category' : 'value'), columns: field(flat ? 'value' : 'category'),
            size: 'segment', opacity: 'segment',
        }, data);
        const [first, point, second] = m.panes[0].marks;
        assert.deepEqual(first.box, { low: 1, q1: 2.25, median: 3.5, q3: 4.75, high: 5, count: 6 });
        assert.deepEqual(second.box, { low: 50, q1: 52, median: 55, q3: 57, high: 59, count: 5 });
        assert.deepEqual([point.outlier, point.start, point.slot], [true, 100, first.slot]);
        const items = fullScene(m).items.filter(p => p.selection);
        const across = flat ? 'height' : 'width', offset = flat ? 'y' : 'x';
        const body = (segment: string) => items.filter(p => p.kind === 'rect' && p.selection!.values.segment === segment).sort((a, b) => b[across]! - a[across]!)[0];
        const a = body('a'), b = body('b'), outlier = items.find(p => p.kind === 'symbol')!;
        assert.ok(a[across]! < b[across]! && a[offset] + a[across]! < b[offset], 'the smaller box has a narrower, separate slot');
        assert.ok(near(outlier[offset], a[offset] + a[across]! / 2, .01));
        assert.equal(outlier.opacity, a.opacity);
        assert.notEqual(outlier.selection!.id, a.selection!.id);
        assert.deepEqual(a.selection!.predicates, [{ field: 'category', value: 'x' }, { field: 'segment', value: 'a' }]);
        assert.equal(outlier.selection!.values.value, 100);
        assert.equal(outlier.selection!.values.segment, 'a');
    }
});
const byWeight: WorksheetSpec = {
    ...boxes, columns: field('category'),
    instances: { ...instances, weight: { id: 'weight', field: 'weight', label: 'Weight', display: 'continuous' } },
};
test('size is comparable across members with different group counts, including a singleton', async () => {
    const data = Array.from({ length: 10 }, (_, i) => ({ category: 'x', weight: i + 1, value: i + 1 }));
    data.push({ category: 'y', weight: 1, value: 9 });
    const m = await model({ ...byWeight, size: 'weight' }, data);
    const bodies = fullScene(m).items.filter(p => p.selection && p.height === 2);
    const width = (category: string, weight: number) => bodies.find(p => p.selection!.values.category === category && p.selection!.values.weight === weight)!.width!;
    assert.ok(width('x', 10) > width('y', 1));
    assert.ok(near(width('x', 1), width('y', 1), .01));
    const single = bodies.find(p => p.selection!.values.category === 'y')!;
    assert.ok(near(single.x + single.width! / 2, m.frame.left + m.columns.leaves[1].offset + m.columns.leaves[1].size / 2, .01));
});
test('a channel repeating the axis leaves the other channel aligned in sparse members', async () => {
    const data = [
        { category: 'x', region: 'East', value: 1 }, { category: 'x', region: 'West', value: 2 },
        { category: 'y', region: 'East', value: 3 },
    ];
    const m = await model({ ...boxes, columns: field('category'), color: 'category', opacity: 'region' }, data);
    const east = m.panes.flatMap(p => p.marks).filter(k => k.record.region === 'East');
    assert.deepEqual(east.map(k => k.slot), [[0, 2], [0, 2]]);
    assert.deepEqual(m.panes[0].marks.find(k => k.record.region === 'West')!.slot, [1, 2]);
});
test('groups without a finite observation leave no gap in categorical or continuous box positions', async () => {
    const data = [
        { category: 'x', region: 'East', weight: 1, value: null },
        { category: 'x', region: 'East', weight: 1, value: NaN },
        { category: 'x', region: 'West', weight: 2, value: 3 },
        { category: 'x', region: 'West', weight: 2, value: 7 },
    ];
    for (const color of ['weight', 'region']) {
        const m = await model({ ...byWeight, color }, data);
        const marks = m.panes[0].marks;
        assert.equal(marks.length, 1);
        assert.equal(marks[0].box!.count, 2);
        const body = fullScene(m).items.find(p => p.selection && p.height! > 4 && p.width! > 4)!;
        assert.ok(near(body.width!, metrics.bandWidth * metrics.barFill, .01));
        assert.ok(near(body.x + body.width! / 2, m.frame.left + metrics.bandWidth / 2, .01));
    }
});
test('crowded boxes stay wider than their whiskers and do not overlap', async () => {
    const data = Array.from({ length: 30 }, (_, i) => [1, 3, 5].map(value => ({ category: 'x', segment: String(i), weight: i + 1, value }))).flat();
    for (const channel of [{ color: 'segment' }, { size: 'weight' }]) {
        const m = await model({ ...byWeight, ...channel }, data);
        const items = fullScene(m).items.filter(p => p.selection && p.height! > 4);
        const bodies = items.filter(p => p.width! > 1).sort((a, b) => a.x - b.x);
        assert.equal(bodies.length, 30);
        assert.ok(bodies.slice(1).every((p, i) => p.x > bodies[i].x + bodies[i].width!));
    }
});
test('box keys combine typed categories and continuous values without splitting by detail', async () => {
    const data = [
        { category: 'x', segment: 1, name: 'A', weight: 2, value: 1 },
        { category: 'x', segment: 1, name: 'B', weight: 2, value: 3 },
        { category: 'x', segment: '1', name: 'C', weight: 2, value: 5 },
        { category: 'x', segment: 1, name: 'D', weight: 4, value: 9 },
    ];
    const weight = { id: 'weight', field: 'weight', label: 'Weight', display: 'continuous' as const };
    const m = await model({ ...boxes, instances: { ...instances, weight }, columns: field('category'), color: 'weight', opacity: 'segment', detail: ['name'] }, data);
    const marks = m.panes[0].marks;
    assert.deepEqual(marks.map(k => [k.record.segment, k.record.weight, k.box!.count, k.box!.median]), [[1, 2, 2, 2], ['1', 2, 1, 5], [1, 4, 1, 9]]);
    const items = fullScene(m).items.filter(p => p.selection);
    assert.equal(new Set(items.map(p => p.selection!.id)).size, 3);
    // Every group has whisker caps, including singleton groups without a whisker stem.
    assert.equal(new Set(items.filter(p => p.height === 1).map(p => p.fill)).size, 2);
    const selected = items.find(p => p.selection!.values.median === 2)!;
    assert.deepEqual(selected.selection!.predicates, [{ field: 'category', value: 'x' }, { field: 'weight', value: 2 }, { field: 'segment', value: 1 }]);
    assert.match(selected.tooltip!, /Weight: 2/);
});
test('the aggregate result of a channel can separate boxes at the same member', async () => {
    const data = [
        { category: 'x', name: 'A', weight: 1, value: 2 },
        { category: 'x', name: 'B', weight: 1, value: 4 },
        { category: 'x', name: 'C', weight: 3, value: 7 },
    ];
    const m = await model({
        ...boxes, instances: { ...instances, ...fields([], { weight: ['weight', 'sum'] }) },
        rows: field('sum'), columns: field('category'), color: 'weight', detail: ['name'],
    }, data);
    assert.deepEqual(m.panes[0].marks.map(k => [k.record.__ws_weight, k.box!.count, k.box!.median]), [[1, 2, 3], [3, 1, 7]]);
    const items = fullScene(m).items.filter(p => p.selection);
    assert.equal(new Set(items.map(p => p.selection!.id)).size, 2);
    for (const item of items) {
        assert.deepEqual(item.selection!.predicates, [{ field: 'category', value: 'x' }]);
        assert.match(item.tooltip!, /WEIGHT: [13]/);
    }
});
test('detail sets the grain of an aggregated box plot without splitting the boxes', async () => {
    const m = await model({ ...base, rows: field('sum'), columns: field('category'), mark: 'boxplot', detail: ['name'] }, records.filter(r => r.region === 'East'));
    const marks = m.panes.flatMap(p => p.marks).filter(k => k.box);
    assert.equal(marks.length, 3);
    // One record per name: the sum over both segments.
    assert.equal(marks[0].box!.count, 10);
    assert.equal(marks[0].box!.median, 111);
});
test('a box plot needs a continuous axis and cannot mix raw observations with aggregate channels', () => {
    assert.doesNotThrow(() => compileWorksheet({ ...base, rows: field('value'), columns: field('sum'), mark: 'boxplot' }));
    assert.throws(() => compileWorksheet({ ...base, rows: field('category'), columns: field('region'), mark: 'boxplot' }), /at least one continuous axis/);
    assert.doesNotThrow(() => compileWorksheet({ ...boxes, detail: ['sum'], text: 'sum' }));
    for (const channel of ['color', 'size', 'opacity']) {
        assert.throws(() => compileWorksheet({ ...boxes, [channel]: 'sum' }), /unaggregated/);
    }
});

// ---- drawing backend
test('the backend paints slices as filled outlines and points as strokes', async () => {
    const { sceneToSVG } = await import('../src/vegaBackend');
    const pie = await sceneToSVG(fullScene(await model({ ...base, rows: field('region'), columns: field('category'), mark: 'arc', color: 'segment', angle: 'sum' }, shares)));
    assert.equal(pie.match(/<path[^>]*d="M0,0L[^"]*Z"[^>]*fill="#/g)?.length, 6, 'six slices that are not a whole disc');
    const points = await sceneToSVG(fullScene(await model({ ...base, rows: field('sum'), columns: field('category'), mark: 'point' }, three)));
    // An outline carries a stroke and no fill of its own.
    const outlines = points.match(/<path[^>]*stroke="#4263eb" stroke-width="1.5"[^>]*>/g) ?? [];
    assert.equal(outlines.length, 3);
    assert.ok(outlines.every(path => !/fill="#/.test(path)));
});
test('a box with a single record is still visible', async () => {
    const m = await model({ ...base, rows: field('value'), columns: field('category'), mark: 'boxplot' }, [{ category: 'x', value: 3 }, { category: 'y', value: 9 }]);
    const scene = fullScene(m);
    const drawn = scene.items.filter(p => p.kind === 'rect' && p.selection);
    assert.ok(drawn.length >= 2 && drawn.every(p => p.fill !== scene.background), 'nothing is painted in the surface color');
    assert.ok(drawn.some(p => p.height === 2 && near(p.width!, metrics.bandWidth * metrics.barFill, .01)));
});

// ---- theme colors
test('marks, legend and color scales take their colors from the theme', async () => {
    const { lightTheme } = await import('../src/color');
    const { buildScene } = await import('../src/scene');
    const theme = { ...lightTheme, mark: '#111111', category: ['#aa0000', '#00aa00'], ramp: ['#000000', '#808080', '#ffffff'], diverging: ['#ff0000', '#000000', '#0000ff'], heatmap: ['#000000', '#00ff00'] };
    const scene = (m: Awaited<ReturnType<typeof model>>) => buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }, { theme });
    const marks = (m: Awaited<ReturnType<typeof model>>) => scene(m).items.filter(p => p.selection);
    const rows: Row[] = [{ category: 'a', segment: 's', value: 0 }, { category: 'b', segment: 't', value: 50 }, { category: 'c', segment: 'u', value: 100 }];
    const bars = { ...base, rows: field('category'), columns: field('sum'), mark: 'bar' as const };
    // No color field: the theme's mark color.
    assert.deepEqual([...new Set(marks(await model(bars, rows)).map(p => p.fill))], ['#111111']);
    // Members take the category colors in order and start over when they run out; the legend shows the same.
    const byMember = await model({ ...bars, color: 'segment' }, rows);
    assert.deepEqual(marks(byMember).sort((a, b) => a.y - b.y).map(p => p.fill), ['#aa0000', '#00aa00', '#aa0000']);
    assert.deepEqual(scene(byMember).items.filter(p => p.layer === 'legend' && p.width === 10).map(p => p.fill), ['#aa0000', '#00aa00', '#aa0000']);
    // A one-sided range runs along the ramp through every stop.
    const byValue = marks(await model({ ...bars, color: 'sum' }, rows)).sort((a, b) => a.y - b.y).map(p => p.fill);
    assert.deepEqual(byValue, ['rgb(0,0,0)', 'rgb(128,128,128)', 'rgb(255,255,255)']);
    // A range across zero runs along the diverging stops with zero on the middle one.
    const crossing = marks(await model({ ...bars, color: 'sum' }, [{ category: 'a', value: -100 }, { category: 'b', value: 0 }, { category: 'c', value: 100 }])).sort((a, b) => a.y - b.y).map(p => p.fill);
    assert.deepEqual(crossing, ['rgb(255,0,0)', 'rgb(0,0,0)', 'rgb(0,0,255)']);
    // Heat map cells use the heat map stops.
    const cells = marks(await model({ ...base, rows: field('category'), columns: field('segment'), mark: 'rect', color: 'sum' }, rows)).map(p => p.fill);
    assert.ok(cells.includes('rgb(0,255,0)') && !cells.includes('rgb(255,255,255)'), `cells are ${cells}`);
});

// ---- binned fields
test('a bin is a member: ordered by its lower bound and labelled with its range', async () => {
    const rows: Row[] = [{ category: [20, 30], value: 2 }, { category: [0, 10], value: 1 }, { category: [10, 20.5], value: 3 }, { category: [0, 10], value: 4 }];
    const m = await model({ ...base, rows: field('category'), columns: field('sum'), mark: 'bar' }, rows);
    assert.equal(m.rows.leaves.length, 3, 'equal bins are one member');
    const labels = fullScene(m).items.filter(p => p.layer === 'rowHeader' && p.kind === 'text' && p.tooltip?.startsWith('category')).map(p => p.text);
    assert.deepEqual(labels, ['0 – 10', '10 – 20.5', '20 – 30']);
    const first = fullScene(m).items.filter(p => p.selection).sort((a, b) => a.y - b.y)[0];
    assert.equal(first.selection!.values.__ws_sum, 5);
});

const histogram: WorksheetSpec = {
    ...base, rows: field('sum'), columns: field('interval'), mark: 'bar',
    instances: { ...instances, interval: { id: 'interval', field: 'bin', label: 'Bin', display: 'continuous', scale: 'bin' } },
};
test('a histogram projects both bounds of each interval through the scale', async () => {
    const data = [{ bin: [1, 4], value: 2 }, { bin: [4, 9], value: 3 }, { bin: [16, 25], value: 1 }];
    for (const type of ['linear', 'sqrt'] as const) {
        const m = await model({ ...histogram, scales: { columns: { type } } }, data);
        assert.deepEqual(m.panes[0].xDomain, [1, 25]);
        const bars = fullScene(m).items.filter(p => p.selection);
        const span = m.columns.leaves[0].size - metrics.scalePadStart - metrics.scalePadEnd;
        const fractions = type === 'linear' ? [3 / 24, 5 / 24, 9 / 24] : [.25, .25, .25];
        assert.equal(bars.length, 3);
        bars.forEach((bar, i) => assert.ok(near(bar.width! + 1, span * fractions[i], 1e-8)));
        assert.ok(near(bars[1].x - bars[0].x, bars[0].width! + 1, 1e-8));
        assert.ok(near(bars[2].x + bars[2].width! - bars[0].x, span - 1, 1e-8));
    }
});

test('log intervals touching zero keep a finite projected span unless explicitly clipped', async () => {
    for (const sign of [1, -1]) {
        const data = [[0, 10], [10, 20], [20, 30]].map(([low, high]) =>
            ({ bin: sign === 1 ? [low, high] : [-high, -low], value: 1 }));
        const m = await model({ ...histogram, scales: { columns: { type: 'log' } } }, data);
        const bars = fullScene(m).items.filter(p => p.selection);
        assert.equal(bars.length, 3);
        const first = bars.find(bar => (bar.selection!.values.bin as number[]).includes(0))!;
        assert.ok(Number.isFinite(first.x) && first.width! > 12);
        const fixed = await model({ ...histogram, scales: { columns: { type: 'log', ...(sign === 1 ? { min: 10 } : { max: -10 }) } } }, data);
        assert.equal(fullScene(fixed).items.filter(p => p.selection).length, 2);
    }
});

test('a missing bin is exported without changing the color or size ranges', async () => {
    const data = [{ bin: null, value: 500 }, { bin: [10, 20], value: 2 }, { bin: [20, 30], value: 3 }];
    const m = await model({ ...histogram, color: 'sum', size: 'sum', scales: { size: { independent: true } } }, data);
    assert.equal(m.panes[0].records.length, 3);
    assert.deepEqual(m.colorScale!.domain, [2, 3]);
    assert.deepEqual(m.panes[0].domains!.size, [2, 3]);
});

test('a histogram keeps the full source interval for a partially clipped bar', async () => {
    const data = [{ bin: [-10, 0], value: 1 }, { bin: [0, 10], value: 2 }, { bin: [20, 30], value: 3 }];
    const m = await model({ ...histogram, scales: { columns: { min: 8, max: 22 } } }, data);
    const bars = fullScene(m).items.filter(p => p.selection);
    assert.deepEqual(bars.map(bar => bar.selection!.values.bin), [[0, 10], [20, 30]]);
    assert.ok(bars.every(bar => bar.width! > 0 && bar.width! < m.columns.leaves[0].size / 4));
});

test('histogram bounds are shared or independent per facet and invalid intervals stay off both axes', async () => {
    const data = [
        { region: 'A', bin: [6, 10], value: 2 }, { region: 'B', bin: [24, 36], value: 3 },
        ...[null, [NaN, 10], [12, Infinity], [40, 39], [0]].map(bin => ({ region: 'A', bin, value: 100 })),
    ];
    const spec = { ...histogram, columns: nest(field('region'), field('interval')) };
    const shared = await model(spec, data);
    assert.deepEqual(shared.panes.map(p => p.xDomain), [[6, 36], [6, 36]]);
    assert.deepEqual(shared.panes.map(p => p.yDomain), [[0, 3], [0, 3]]);
    assert.equal(fullScene(shared).items.filter(p => p.selection).length, 2);
    const split = await model({ ...spec, scaleScope: { columns: 'independent' } }, data);
    assert.deepEqual(split.panes.map(p => p.xDomain), [[6, 10], [24, 36]]);
});

test('a normalized histogram stacks per interval, never combining different ranges with the same midpoint', async () => {
    const data = [
        { bin: [0, 10], segment: 'A', value: 3 }, { bin: [0, 10], segment: 'B', value: 1 },
        { bin: [2, 8], segment: 'A', value: 5 }, { bin: null, segment: 'B', value: 8 },
    ];
    for (const flat of [false, true]) {
        const axes = flat ? { columns: histogram.rows, rows: histogram.columns } : {};
        const spec = { ...histogram, ...axes, color: 'segment' };
        const m = await model({ ...spec, stack: 'normalize' }, data);
        const bars = fullScene(m).items.filter(p => p.selection);
        assert.equal(bars.length, 3);
        const byBin = (model: typeof m) => Object.fromEntries(model.panes[0].marks.filter(mark => mark.record.bin != null)
            .map(mark => [String(mark.record.bin) + mark.record.segment, [mark.start, mark.end, mark.share]]));
        assert.deepEqual(byBin(m), {
            '0,10A': flat ? [0, .75, .75] : [.25, 1, .75],
            '0,10B': flat ? [.75, 1, .25] : [0, .25, .25],
            '2,8A': [0, 1, 1],
        });
        const length = (bin: string) => bars.filter(b => String(b.selection!.values.bin) === bin)
            .reduce((sum, b) => sum + (flat ? b.width! : b.height!), 0);
        assert.ok(near(length('2,8'), length('0,10'), 1e-8));
        assert.deepEqual(byBin(await model({ ...spec, stack: 'center' }, data)), {
            '0,10A': flat ? [.5, 3.5, undefined] : [1.5, 4.5, undefined],
            '0,10B': flat ? [3.5, 4.5, undefined] : [.5, 1.5, undefined],
            '2,8A': [0, 5, undefined],
        });
    }
});

test('a log bin straddling zero uses its visible half even with an opposite or zero midpoint', async () => {
    for (const flat of [false, true]) for (const negative of [false, true]) for (const bin of [[-10, 20], [-20, 10], [-10, 10]]) {
        const data = [{ bin, value: 2 }, { bin: negative ? [-60, -20] : [20, 60], value: 3 }];
        const m = await model({
            ...histogram, ...(flat ? { rows: histogram.columns, columns: histogram.rows } : {}),
            scales: { [flat ? 'rows' : 'columns']: { type: 'log', ...(negative ? { max: 0 } : {}) } },
        }, data);
        const items = fullScene(m).items.filter(p => p.selection);
        assert.equal(items.length, 2);
        assert.equal(m.warnings, undefined);
        const first = items.find(p => p.selection!.values.bin === bin)!;
        assert.ok((flat ? first.height : first.width)! > 10);
        assert.ok(Number.isFinite(first.x) && Number.isFinite(first.y));
        assert.deepEqual(first.selection!.predicates, [{ field: 'bin', value: bin }]);
    }
});

test('translucent boxes have two separate whiskers and a visible median on both axes', async () => {
    for (const flat of [false, true]) {
        const m = await model({ ...boxes, rows: field(flat ? 'category' : 'value'), columns: field(flat ? 'value' : 'category'),
            opacity: 'segment', scales: { opacity: { range: [0.25, 0.25] } } },
            [1, 2, 3, 4, 5].map(value => ({ value, category: 'x', segment: 'a' })));
        const items = fullScene(m).items.filter(p => p.kind === 'rect' && p.selection);
        const across = flat ? 'height' : 'width', along = flat ? 'width' : 'height', start = flat ? 'x' : 'y';
        const body = items.find(p => p[across]! > 5 && p[along]! > 5)!;
        const lines = items.filter(p => p[across] === 1).sort((a, b) => a[start] - b[start]);
        assert.equal(lines.length, 2);
        assert.ok(near(lines[0][start] + lines[0][along]!, body[start], .001));
        assert.ok(near(body[start] + body[along]!, lines[1][start], .001));
        assert.equal(body.opacity, 0.25);
        assert.equal(items.find(p => p[along] === 2 && p[across] === body[across])!.opacity, 1);
    }
});

test('large group counts bound automatic expansion and cull slots outside the viewport', async () => {
    const { buildScene } = await import('../src/scene');
    const data = Array.from({ length: 1500 }, (_, i) => ({ category: 'a', weight: i, value: 1 }));
    for (let i = 1; i <= 16; ++i) data.push({ category: 'b' + i, weight: 0, value: i });
    const m = await model({ ...byWeight, color: 'weight' }, data);
    assert.ok(m.columns.size <= 16_000);
    assert.equal(m.panes.flatMap(p => p.marks).length, 1516);
    const scene = buildScene(m, { x: 200, y: 0, width: 300, height: 500 });
    const ids = new Set(scene.items.filter(p => p.selection).map(p => p.selection!.id));
    assert.ok(ids.size > 0 && ids.size < 1000);
    assert.ok(scene.items.filter(p => p.selection && p.height === 2).every(p => p.width! >= 1));
});

test('fitting dense boxes to a narrow sheet leaves each body at least one pixel wide', async () => {
    const plan = compileWorksheet({ ...byWeight, color: 'weight', fit: 'both' });
    const data = Array.from({ length: 100 }, (_, weight) =>
        [1, 2, 3, 4, 5].map(value => ({ category: 'a', weight, value }))).flat();
    const m = buildModel(plan, await executePlan(plan, reference(data)), { width: 200, height: 300 });
    const rects = fullScene(m).items.filter(p => p.selection && p.kind === 'rect' && p.height! > 2);
    const bodies = rects.filter(p => p.width! >= 1);
    assert.equal(bodies.length, 100);
    assert.equal(rects.filter(p => p.width! < 1).length, 200);
});

test('a categorical member with no finite observation has no summary, header or selectable box', async () => {
    const m = await model(byWeight, [{ category: 'a', value: 3 }, { category: 'c', value: null }]);
    assert.equal(m.columns.leaves.length, 1);
    assert.deepEqual(m.panes.flatMap(p => p.marks.map(k => k.record.category)), ['a']);
});

test('a size range wider than the slot still distinguishes box widths in either direction', async () => {
    const data = ['A', 'B'].flatMap(segment => [1, 2, 3].map(value => ({ category: 'x', segment, value })));
    for (const range of [[10, 40], [40, 10]] as [number, number][]) {
        const m = await model({ ...boxes, columns: field('category'), band: { width: 40 }, size: 'segment', scales: { size: { range } } }, data);
        const medians = fullScene(m).items.filter(p => p.selection && p.height === 2).sort((a, b) => a.x - b.x);
        assert.equal(medians.length, 2);
        const [a, b] = medians;
        assert.equal(Math.sign(a.width! - b.width!), Math.sign(range[0] - range[1]));
        assert.ok(a.x + a.width! <= b.x);
    }
});

test('a bin paired with a drilled date ends at that month, not half a period later', async () => {
    const data = [0, 1, 2].map(month => ({ bin: [month, month + 1], date: Date.UTC(2024, month, 1) }));
    for (const transpose of [false, true]) {
        const m = await model({
            ...histogram,
            rows: field(transpose ? 'interval' : 'date'), columns: field(transpose ? 'date' : 'interval'),
            instances: { ...histogram.instances, date: {
                id: 'date', label: 'Date', field: 'date', display: 'continuous', scale: 'time', timeUnit: 'month',
            } },
        }, data);
        const span = (transpose ? m.columns : m.rows).size - metrics.scalePadStart - metrics.scalePadEnd;
        const lengths = fullScene(m).items.filter(p => p.selection && p.kind === 'rect')
            .map(p => transpose ? p.width! : p.height!).sort((a, b) => a - b);
        assert.equal(lengths.length, 3);
        assert.equal(lengths[0], 1);
        assert.ok(near(lengths[1], 31 / 60 * span, 1e-6));
        assert.ok(near(lengths[2], span, 1e-6));
    }
});

test('a bin opposite a raw measure keeps duplicate contributions to the stack', async () => {
    const data = [{ bin: [0, 10], value: 3 }, { bin: [0, 10], value: 3 }];
    const m = await model({ ...histogram, rows: field('value') }, data);
    assert.deepEqual(m.panes[0].marks.map(mark => mark.end), [3, 6]);
});

test('zero sums keep their selection on either side of a histogram baseline', async () => {
    for (const horizontal of [false, true]) for (const value of [3, -3]) {
        const rows = [{ bin: [0, 10], value: 0 }, { bin: [10, 20], value }];
        const m = await model(horizontal ? { ...histogram, rows: histogram.columns, columns: histogram.rows } : histogram, rows);
        const marks = fullScene(m).items.filter(p => p.selection && p.kind === 'rect');
        assert.equal(marks.length, 2);
        const zero = marks.find(p => (p.selection!.values.bin as number[])[0] === 0)!;
        assert.equal(horizontal ? zero.width : zero.height, .5);
    }
});

test('a missing interval does not extend the date or bin on the opposite axis', async () => {
    const spec: WorksheetSpec = { ...histogram, rows: field('other'), instances: {
        ...histogram.instances, other: { id: 'other', field: 'other', label: 'Other', display: 'continuous' },
    } };
    for (const scale of ['time', 'bin'] as const) {
        const rows = [2010, 2020, 2021].map((year, i) => ({
            bin: i === 0 ? null : [i, i + 1],
            other: scale === 'time' ? Date.UTC(year, 0, 1) : [year, year + 1],
        }));
        const m = await model({ ...spec, instances: { ...spec.instances, other: { ...spec.instances.other, scale } } }, rows);
        assert.deepEqual(m.panes[0].yDomain, scale === 'time' ? [Date.UTC(2020, 0, 1), Date.UTC(2021, 0, 1)] : [2020, 2022]);
        assert.equal(m.panes[0].records.length, 3);
        assert.equal(fullScene(m).items.filter(p => p.selection).length, 2);
    }
});

test('labels on repeated raw bins stay within their own stack segments', async () => {
    const data = [13, 21, 34].map(value => ({ bin: [0, 10], value }));
    for (const horizontal of [false, true]) {
        const m = await model({ ...histogram, text: 'value', rows: field(horizontal ? 'interval' : 'value'),
            columns: field(horizontal ? 'value' : 'interval'), pane: { width: 320, height: 320 } }, data);
        const items = fullScene(m).items;
        const bars = items.filter(p => p.selection && p.kind === 'rect');
        const labels = items.filter(p => p.kind === 'text' && p.layer === 'body');
        assert.equal(bars.length, 3);
        assert.equal(labels.length, 3);
        for (const bar of bars) {
            const label = labels.find(p => p.text === String(bar.selection!.values.value))!;
            assert.ok(label);
            assert.ok(horizontal ? near(label.x, bar.x + bar.width! / 2) : near(label.y - 4, bar.y + bar.height! / 2));
        }
    }
});

test('a continuous dimension can align sparse bins without reserving thousands of empty positions', async () => {
    const weight = { ...byWeight.instances.weight, dimension: true };
    const spec = { ...byWeight, instances: { ...byWeight.instances, weight }, color: 'weight' };
    const sparse = await model(spec, [
        { category: 'x', weight: [1, 2], value: 1 }, { category: 'x', weight: [2, 3], value: 2 },
        { category: 'y', weight: [2, 3], value: 3 },
    ]);
    assert.deepEqual(sparse.panes[0].marks.find(mark => mark.record.category === 'y')!.slot, [1, 2]);
    for (const length of [5, 1000]) {
        const many = await model(spec, Array.from({ length }, (_, i) => ({ category: String(i), weight: i, value: i })));
        assert.equal(many.boxSlots, undefined);
        assert.equal(many.boxSlotCount, 1);
        assert.ok(many.panes[0].marks.every(mark => !mark.slot));
    }
});

test('a sparse box keeps every available position in a dense band, including months and horizontal sizes', async () => {
    const weight = { ...byWeight.instances.weight, dimension: true };
    const columns = field('category'), rows = field('value');
    for (const horizontal of [false, true]) {
        const count = horizontal ? 3 : 12;
        const spec = {
            ...byWeight, instances: { ...byWeight.instances, weight },
            ...(horizontal ? { columns: rows, rows: columns, size: 'weight' } : { columns, rows, color: 'weight' }),
        };
        const m = await model(spec, [
            ...Array.from({ length: count }, (_, i) => ({ category: 'x', weight: i + 1, value: i })),
            { category: 'y', weight: count - 1, value: 5 }, { category: 'y', weight: count, value: 6 },
        ]);
        assert.deepEqual(m.panes[0].marks.filter(mark => mark.record.category === 'y').map(mark => mark.slot), [[count - 2, count], [count - 1, count]]);
        assert.equal(m.boxSlotCount, count);
    }
});

test('one box per continuous coordinate stays centered without space for unrelated groups', async () => {
    const weight = { ...byWeight.instances.weight, dimension: true };
    const position = { ...weight, field: 'position', id: 'position', label: 'Position' };
    const spec = { ...byWeight, instances: { ...byWeight.instances, weight, position }, color: 'weight', columns: field('position') };
    const data = Array.from({ length: 100 }, (_, i) => ({ position: i, weight: i % 9, value: 1 }));
    const m = await model(spec, data);
    assert.equal(m.boxSlotCount, 1);
    assert.ok(m.columns.size < 500);
    assert.ok(m.panes[0].marks.every(mark => !mark.slot));
});
