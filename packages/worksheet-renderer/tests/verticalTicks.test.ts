import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { buildModel } from '../src/model';
import { buildScene, type Scene } from '../src/scene';
import { field, nest, type WorksheetSpec } from '../src/types';
import { fields, fullScene, model, reference } from './helpers';

const spec: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'bar', columns: field('date'), rows: field('sum'),
    instances: { ...fields(['region', 'category'], { sum: ['value', 'sum'] }),
        date: { id: 'date', field: 'date', label: 'Day', display: 'continuous', scale: 'time', timeUnit: 'day' } },
};
const data = [0, 70, 71, 140].map((i, j) => ({ date: Date.UTC(2024, 0, i + 1), value: j * 50 }));

function vertical(scene: Scene, layer: 'body' | 'rowHeader' = 'rowHeader') {
    const ticks = scene.items.filter(p => p.layer === layer && p.kind === 'text' && p.fontSize === 10 && !p.angle && p.align === 'right');
    const rules = scene.items.filter(p => p.layer === layer && p.width === 4 && p.height === 1);
    const previous = new Map<number, number>();
    for (const tick of ticks.slice().sort((a, b) => a.y - b.y)) {
        assert.ok(tick.y - 10.5 >= scene.body.y0 && tick.y + 3 <= scene.body.y1, `${tick.text} at ${tick.y} crosses ${scene.body.y0}..${scene.body.y1}`);
        assert.ok(tick.y - (previous.get(tick.x) ?? -Infinity) >= 14, `${tick.text} overlaps another label`);
        assert.ok(rules.some(r => r.x === tick.x + 3 && Math.abs(r.y - (tick.y - 3.5)) <= 8));
        previous.set(tick.x, tick.y);
    }
    return { ticks, rules };
}

test('a bottom value stays above the frozen strip on signed, descending and logarithmic scales', async () => {
    for (const [min, max, type] of [[0, 200, 'linear'], [-200, 0, 'linear'], [200, 0, 'linear'], [0, -200, 'linear'],
        [-100, -1, 'log'], [-1, -100, 'log'], [100, 1, 'log'], [1, 100, 'log']] as const) {
        const m = await model({ ...spec, scales: { rows: { min, max, type } } }, data.map((r, i) => ({ ...r, value: i % 2 ? min : max })));
        const scene = fullScene(m), scale = m.rows.leaves[0].scale!;
        const { ticks, rules } = vertical(scene);
        assert.equal(rules.length, scale.ticks.length);
        assert.ok(ticks.some(p => p.text === scale.labels![0]));
        assert.ok(ticks.some(p => p.text === scale.labels![scale.labels!.length - 1]));
        for (const r of rules) assert.ok(scene.items.some(p => p.layer === 'body' && p.under && p.height === 1 && p.y === r.y));
    }
});

test('clamped tick text stays in each visible facet through independent zoom and scrolling', async () => {
    const plan = compileWorksheet({ ...spec, rows: nest(field('region'), field('sum')), columns: nest(field('category'), field('date')),
        scaleScope: { rows: 'pane' }, pane: { height: 126 } });
    const results = await executePlan(plan, reference(['A', 'B', 'C'].flatMap((region, j) => ['E', 'W'].flatMap((category, k) =>
        data.map(row => ({ ...row, region, category, value: row.value * (1 + k) * (j % 2 ? -1 : 1) }))))));
    const initial = buildModel(plan, results);
    const key = initial.panes[0].yAxis!.scale!.key!;
    for (const m of [initial, buildModel(plan, results, undefined, undefined, { [key]: [50, 150] })]) {
        for (const y of [0, 9, 107, 126]) {
            const scene = buildScene(m, { x: 0, y, width: m.width, height: m.height - 126 });
            for (const layer of ['rowHeader', 'body'] as const) {
                const { ticks } = vertical(scene, layer);
                assert.ok(ticks.length >= 4);
                for (const p of ticks) assert.ok(m.rows.leaves.some(leaf => {
                    const start = m.frame.top + leaf.offset - y;
                    return p.y - 10.5 >= start && p.y + 3 <= start + leaf.size;
                }), `${layer} tick ${p.text} crosses a pane edge`);
            }
        }
    }
});

test('crowded tick marks keep their grid positions and screen order does not affect label visibility', async () => {
    const m = await model({ ...spec, scales: { rows: { min: 0, max: 100 } }, pane: { height: 80 } }, data);
    const scale = m.rows.leaves[0].scale!;
    scale.ticks = [0, 10, 20, 50, 80, 90, 100];
    scale.labels = scale.ticks.map(String);
    const first = vertical(fullScene(m));
    assert.equal(first.rules.length, 7);
    const labels = first.ticks.map(t => t.text).sort();
    assert.ok(['0', '50', '100'].every(t => labels.includes(t)));
    scale.ticks.reverse();
    scale.labels.reverse();
    assert.deepEqual(vertical(fullScene(m)).ticks.map(t => t.text).sort(), labels);
    const sliver = buildScene(m, { x: 0, y: 70, width: m.width, height: m.frame.top + m.frame.bottom + 10 });
    assert.ok(vertical(sliver).rules.length > 0);
    assert.equal(vertical(sliver).ticks.length, 0);
});

test('a fitted row with space for two lines keeps both signed ends', async () => {
    for (const sign of [1, -1]) {
        const plan = compileWorksheet({ ...spec, fit: 'both', scales: { rows: { min: sign > 0 ? 0 : -100, max: sign > 0 ? 100 : 0 } } });
        const result = await executePlan(plan, reference(data.map(row => ({ ...row, value: row.value * sign }))));
        const { frame } = buildModel(plan, result);
        const m = buildModel(plan, result, { width: 400, height: frame.top + frame.bottom + 29 });
        const { ticks } = vertical(fullScene(m));
        const labels = m.rows.leaves[0].scale!.labels!;
        assert.equal(ticks.length, 2);
        assert.deepEqual(ticks.map(p => p.text), [labels[0], labels[labels.length - 1]]);
    }
});
