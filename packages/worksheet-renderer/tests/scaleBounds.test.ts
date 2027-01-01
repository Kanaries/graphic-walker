import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { panned, withoutAxis, zoomed } from '../src/zoom';
import { buildModel } from '../src/model';
import { field, nest, type WorksheetSpec } from '../src/types';
import { fields, model, reference } from './helpers';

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
