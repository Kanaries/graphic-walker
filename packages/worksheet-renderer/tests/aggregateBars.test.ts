import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { metrics } from '../src/layout';
import { buildModel } from '../src/model';
import { field, type WorksheetSpec } from '../src/types';
import { fields, fullScene, model, near, reference, type Model } from './helpers';

const bars: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'bar', rows: field('cost'), columns: field('sales'), color: 'category',
    instances: fields(['category', 'region'], { sales: ['sales', 'sum'], cost: ['cost', 'sum'] }),
};
const rows = [
    { category: 'A', sales: 4, cost: 3 }, { category: 'B', sales: 10, cost: 5 },
    { category: 'A', sales: 6, cost: 5 }, { category: 'C', sales: 15, cost: 6 },
];
const rectangles = (m: Model) => fullScene(m).items.filter(p => p.kind === 'rect' && p.selection);
const intervals = (m: Model) => Object.fromEntries(m.panes[0].marks.map(k => [k.record.category, [k.start, k.end]]));

test('aggregated bars stack at the aggregate X, with the first color on top and the original Y in the tooltip', async () => {
    const m = await model(bars, rows);
    assert.deepEqual(intervals(m), { A: [5, 13], B: [0, 5], C: [0, 6] });
    assert.deepEqual(m.panes[0].yDomain, [0, 13]);
    const marks = rectangles(m);
    assert.equal(marks.length, 3);
    assert.ok(marks.every(b => b.width === 5 && b.x >= m.frame.left && b.x + b.width <= m.frame.left + m.columns.size));
    const at = (category: string) => marks.find(b => b.selection!.values.category === category)!;
    assert.equal(at('A').x, at('B').x);
    assert.ok(at('A').x < at('C').x);
    assert.ok(near(at('A').y + at('A').height!, at('B').y, 1e-6));
    assert.match(at('A').tooltip!, /COST: 8\nSALES: 10/);
    assert.deepEqual(at('A').selection!.predicates, [{ field: 'category', value: 'A' }]);
    assert.notEqual(at('A').selection!.id, at('B').selection!.id);
});

test('transposing both aggregates changes the position and length fields but keeps vertical bars', async () => {
    const m = await model({ ...bars, columns: bars.rows, rows: bars.columns }, rows);
    assert.deepEqual(intervals(m), { A: [0, 10], B: [0, 10], C: [0, 15] });
    const marks = rectangles(m).sort((a, b) => a.x - b.x);
    assert.deepEqual(marks.map(b => b.selection!.values.category), ['B', 'C', 'A']);
    assert.equal(marks[0].height, marks[2].height);
    assert.ok(marks[1].height! > marks[0].height!);
});

test('a single aggregate X is centered, with signs stacking separately and no overlap when color members share X', async () => {
    for (const sales of [0, -10, 10]) {
        const m = await model(bars, [8, 5, -3].map((cost, i) => ({ sales, cost, category: 'ABC'[i] })));
        assert.deepEqual(intervals(m), { A: [5, 13], B: [0, 5], C: [0, -3] });
        const center = m.frame.left + (m.columns.size + metrics.scalePadStart - metrics.scalePadEnd) / 2;
        assert.ok(rectangles(m).every(b => near(b.x + b.width! / 2, center, 1e-6)));
    }
});

test('stack settings apply to Y independently for each distinct aggregate X', async () => {
    assert.deepEqual(intervals(await model({ ...bars, stack: false }, rows)), { A: [0, 8], B: [0, 5], C: [0, 6] });
    assert.deepEqual(intervals(await model({ ...bars, stack: 'normalize' }, rows)), { A: [5 / 13, 1], B: [0, 5 / 13], C: [0, 1] });
    assert.deepEqual(intervals(await model({ ...bars, stack: 'center' }, rows)), { A: [5, 13], B: [0, 5], C: [3.5, 9.5] });
});

test('non-linear Y shows each aggregate from its own baseline, and a negative log X keeps both positions', async () => {
    const data = rows.map(row => ({ ...row, sales: -row.sales }));
    for (const type of ['log', 'sqrt', 'symlog'] as const) {
        const m = await model({ ...bars, scales: { columns: { type: 'log' }, rows: { type } } }, data);
        assert.deepEqual(intervals(m), { A: [0, 8], B: [0, 5], C: [0, 6] });
        assert.ok(m.panes[0].xDomain[0] < -15 && m.panes[0].xDomain[1] > -10 && m.panes[0].xDomain[1] < 0);
        assert.equal(rectangles(m).length, 3);
        assert.deepEqual(m.warnings ?? [], []);
    }
});

test('fixed X and Y domains, then zooming X, clip the bars without changing the aggregate rows', async () => {
    const plan = compileWorksheet({ ...bars, scales: { columns: { min: 5, max: 30 }, rows: { min: 0, max: 20 } } });
    const result = await executePlan(plan, reference(rows));
    const m = buildModel(plan, result);
    assert.deepEqual(m.panes[0].xDomain, [5, 30]);
    assert.deepEqual(m.panes[0].yDomain, [0, 20]);
    const key = m.columns.leaves[0].scale!.key!;
    const zoomed = buildModel(plan, result, undefined, undefined, { [key]: [12, 18] });
    assert.deepEqual(rectangles(zoomed).map(b => b.selection!.values.category), ['C']);
    assert.equal(zoomed.panes[0].records.length, 3);
});

test('ordering and limiting a dual-aggregate query picks its groups before stacking', async () => {
    const m = await model({ ...bars, limit: { by: 'cost', direction: 'descending', rows: 2 } }, rows);
    assert.deepEqual(intervals(m), { A: [0, 8], C: [0, 6] });
});

test('adjacent floating-point totals on X still give two finite bars', async () => {
    const m = await model(bars, [
        { category: 'A', sales: 0.1, cost: 4 }, { category: 'A', sales: 0.2, cost: 2 }, { category: 'B', sales: 0.3, cost: 6 },
    ]);
    const marks = rectangles(m);
    assert.equal(marks.length, 2);
    assert.ok(marks.every(b => Number.isFinite(b.x) && Number.isFinite(b.height)));
    assert.notEqual(marks[0].x, marks[1].x);
});

test('narrow fitted columns never reverse the X domain or hide the largest position', async () => {
    const plan = compileWorksheet({ ...bars, fit: 'width', scales: { columns: { min: 1 } } });
    const result = await executePlan(plan, reference(rows));
    let checked = false;
    for (let width = 30; width <= 260; width++) {
        const m = buildModel(plan, result, { width, height: 400 });
        const pixels = m.columns.size - metrics.scalePadStart - metrics.scalePadEnd;
        if (pixels <= 0 || pixels >= metrics.aggregateBarWidth) continue;
        assert.equal(m.panes[0].xDomain![0], 1);
        assert.ok(m.panes[0].xDomain![1] >= 15);
        assert.equal(rectangles(m).length, 3);
        checked = true;
    }
    assert.ok(checked);
});

test('single bars can show labels alongside series and a pixel size range stays within the pane', async () => {
    const m = await model({ ...bars, text: 'cost' }, rows);
    assert.ok(fullScene(m).items.some(p => p.kind === 'text' && p.layer === 'body' && p.text === '6'));
    const wide = await model({ ...bars, size: 'cost', scales: { size: { range: [40, 48] } } }, rows);
    const marks = rectangles(wide);
    assert.equal(marks.length, 3);
    assert.ok(marks.every(b => b.width! >= 40 && b.x >= wide.frame.left && b.x + b.width! <= wide.frame.left + wide.columns.size));
});

test('zero totals retain a hit target on the plot boundary', async () => {
    for (const cost of [6, -6]) {
        const m = await model(bars, [{ category: 'A', sales: 10, cost: 0 }, { category: 'B', sales: 15, cost }]);
        const zero = rectangles(m).find(p => p.selection!.values.category === 'A')!;
        assert.equal(zero.height, .5);
        assert.match(zero.tooltip!, /COST: 0/);
    }
});

test('aggregate stacks use descending visual fields and preserve detail-only input order', async () => {
    const rows = [{ category: 'A', sales: 10, cost: 3 }, { category: 'B', sales: 10, cost: 7 }];
    for (const channel of ['color', 'opacity', 'size']) {
        const m = await model({ ...bars, color: undefined, [channel]: 'category' }, rows);
        assert.deepEqual(intervals(m), { A: [7, 10], B: [0, 7] });
    }
    const details = { ...bars, color: undefined, detail: ['category'] };
    assert.deepEqual(intervals(await model(details, rows)), { A: [0, 3], B: [3, 10] });
    assert.deepEqual(intervals(await model(details, [...rows].reverse())), { A: [7, 10], B: [0, 7] });
});

test('dual aggregate stacks retain raw positions for negative, cancelling and empty piles', async () => {
    const data = [5, -5, -3, -1, 0, 0].map((cost, i) => ({ category: 'ABCDEF'[i], sales: [10, 10, 20, 20, 30, 30][i], cost }));
    for (const swap of [false, true]) {
        const spec = swap ? { ...bars, rows: bars.columns, columns: bars.rows } : bars;
        const records = swap ? data.map(d => ({ ...d, sales: d.cost, cost: d.sales })) : data;
        const none = await model({ ...spec, stack: false }, records);
        const centered = await model({ ...spec, stack: 'center' }, records);
        const normalized = await model({ ...spec, stack: 'normalize' }, records);
        assert.deepEqual(intervals(none), { A: [0, 5], B: [0, -5], C: [0, -3], D: [0, -1], E: [0, 0], F: [0, 0] });
        assert.deepEqual(intervals(centered), { A: [5, 10], B: [0, 5], C: [4, 7], D: [3, 4], E: [5, 5], F: [5, 5] });
        assert.deepEqual(intervals(normalized), { A: [.5, 1], B: [0, .5], C: [.25, 1], D: [0, .25], E: [NaN, NaN], F: [NaN, NaN] });
        for (const m of [none, centered, normalized]) {
            assert.deepEqual(m.panes[0].xDomain, none.panes[0].xDomain);
            const marks = rectangles(m);
            assert.equal(marks.length, m === normalized ? 4 : 6);
            assert.ok(marks.every(b => b.x >= m.frame.left && b.x + b.width! <= m.frame.left + m.columns.size));
            assert.ok(marks.some(b => b.tooltip!.includes(swap ? 'SALES: -5' : 'COST: -5')));
            assert.ok(marks.every(b => b.tooltip!.includes('Share') === (m === normalized)));
        }
    }
});

test('zero-length aggregates remain selectable on either fixed boundary and in an all-zero pane', async () => {
    const data = [10, 20].map((sales, i) => ({ category: 'AB'[i], sales, cost: 0 }));
    for (const stack of [true, false, 'center'] as const) {
        for (const rows of [undefined, { min: 0 }, { max: 0 }, { min: 0, max: 10 }, { min: -10, max: 0 }]) {
            const m = await model({ ...bars, stack, scales: { rows } }, data);
            const marks = rectangles(m);
            assert.equal(marks.length, 2);
            assert.ok(marks.every(b => b.height === .5 && b.tooltip!.includes('COST: 0')));
            if (rows?.min != null) assert.equal(m.panes[0].yDomain![0], rows.min);
            if (rows?.max != null) assert.equal(m.panes[0].yDomain![1], rows.max);
            if (!rows) {
                const middle = m.frame.top + (m.rows.size + metrics.scalePadEnd - metrics.scalePadStart) / 2;
                assert.deepEqual(m.rows.leaves[0].scale!.ticks, [0]);
                assert.ok(marks.every(b => near(b.y, middle, .5)));
            }
            assert.ok(marks.every(b => b.y >= m.frame.top && b.y + b.height! <= m.frame.top + m.rows.size));
        }
    }
    const undefinedShares = await model({ ...bars, stack: 'normalize' }, data);
    assert.equal(rectangles(undefinedShares).length, 0);
    assert.equal(undefinedShares.panes[0].records.length, 2);
});
