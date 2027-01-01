import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { panned, withoutAxis, zoomed } from '../src/zoom';
import { buildModel } from '../src/model';
import { field, nest, type WorksheetSpec } from '../src/types';
import { timeScale } from '../src/time';
import { fields, model, fullScene, reference } from './helpers';

const start = Date.UTC(2024, 0, 1);
const day = 86_400_000;
const spec: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'point',
    rows: nest(field('region'), field('sales')), columns: field('date'),
    instances: { ...fields(['region'], { sales: ['sales', 'sum'] }),
        date: { id: 'date', field: 'date', label: 'Date', display: 'continuous', scale: 'time' } },
};
const rows = [{ region: 'A', sales: 1, date: start + day * 2 }, { region: 'B', sales: 3, date: start + day * 6 }];

test('a shared time bound leaves each independent facet its own data extent and zoom', async () => {
    const plan = compileWorksheet({ ...spec, scaleScope: { columns: 'pane' }, scales: { columns: { min: start } } });
    const results = await executePlan(plan, reference(rows));
    const m = buildModel(plan, results);
    assert.deepEqual(m.panes.map(p => p.xDomain), rows.map(r => [start, r.date]));
    const key = m.panes[0].xAxis!.scale!.key!;
    const zoom = buildModel(plan, results, undefined, undefined, { [key]: [start, start + day] });
    assert.deepEqual(zoom.panes[0].xDomain, [start, start + day]);
    assert.deepEqual(zoom.panes[0].xAxis!.scale!.full, m.panes[0].xDomain);
    assert.deepEqual(zoom.panes[1].xDomain, m.panes[1].xDomain);
});

test('descending time axes keep calendar ticks in screen order through zoom and pan', async () => {
    const end = start + day * 8;
    const plan = compileWorksheet({ ...spec, scales: { columns: { min: end, max: start } } });
    const result = await executePlan(plan, reference(rows));
    const leaf = buildModel(plan, result).columns.leaves[0];
    const scale = leaf.scale!;
    assert.deepEqual(scale.domain, [end, start]);
    assert.ok(scale.ticks.length >= 2 && scale.ticks.every((t, i) => !i || scale.ticks[i - 1] > t));
    const range = zoomed(leaf, scale.domain, 0.5, 0.5);
    assert.deepEqual(range, [start + 6 * day, start + 2 * day]);
    const zoom = buildModel(plan, result, undefined, undefined, { [scale.key!]: range });
    assert.deepEqual(zoom.panes[0].xDomain, range);
    const shifted = panned(leaf, range, 5);
    assert.ok(shifted[0] > range[0] && shifted[1] > range[1]);
    assert.equal(shifted[0] - shifted[1], 4 * day);
    const original = { 'x|date': range, 'y|sales': [0, 50] as const };
    const remaining = withoutAxis(original, 'x');
    assert.deepEqual(remaining, { 'y|sales': [0, 50] });
    assert.equal(withoutAxis(remaining, 'x'), remaining);
});

test('unrepresentable date settings leave a usable chart at its data extent', async () => {
    for (const columns of [{ min: 1e30 }, { max: -1e30 }]) {
        const m = await model({ ...spec, scales: { columns } }, rows);
        assert.deepEqual(m.panes[0].xDomain, rows.map(r => r.date));
        assert.equal(m.panes.flatMap(p => p.marks).length, 2);
    }
});

test('explicit categorical size and opacity cover both ends, including the matching legend levels', async () => {
    const data = [...rows, { region: 'C', date: start + day * 7, sales: 2 }];
    for (const n of [1, 2, 3]) {
        const m = await model({ ...spec, rows: field('sales'), size: 'region', opacity: 'region',
            scales: { size: { range: [60, 361] }, opacity: { range: [.2, .8] } } }, data.slice(0, n));
        const dots = fullScene(m).items.filter(p => p.kind === 'symbol' && p.selection).sort((a, b) => a.x - b.x);
        const levels = n === 1 ? [.5] : n === 2 ? [0, 1] : [0, .5, 1];
        assert.deepEqual(dots.map(p => p.size), levels.map(t => 60 + 301 * t));
        assert.deepEqual(dots.map(p => p.opacity), levels.map(t => .2 + .6 * t));
        assert.deepEqual(m.legends.map(l => l.entries.map(e => e.level)), [levels, levels]);
    }
});

test('explicit calendar bounds yield ordered ticks across year zero and the first century', () => {
    const jan = (year: number) => new Date(0).setUTCFullYear(year, 0, 1);
    for (const [from, to] of [[-200, 200], [5, 10], [-2, 0]]) {
        const { ticks } = timeScale(jan(from), jan(to), 700, 50);
        assert.ok(ticks.length > 1);
        assert.ok(ticks.every((t, i) => t >= jan(from) && t <= jan(to) && (!i || ticks[i - 1] < t)));
    }
});

test('zero categorical opacity stays transparent on complete lines and area fills', async () => {
    const data = ['A', 'B'].flatMap((region, i) => rows.map(row => ({ ...row, region, sales: row.sales + i })));
    for (const mark of ['line', 'area'] as const) {
        const m = await model({ ...spec, rows: field('sales'), mark, stack: false, opacity: 'region',
            scales: { opacity: { range: [0, .8] } } }, data);
        const items = fullScene(m).items.filter(p => p.layer === 'body' && !p.under);
        const alphas = (kind: string) => items.filter(p => p.kind === kind).map(p => p.opacity ?? 1).sort();
        assert.deepEqual(alphas('path'), [0, .8]);
        if (mark === 'area') assert.deepEqual(alphas('shape'), [0, .4]);
    }
});
