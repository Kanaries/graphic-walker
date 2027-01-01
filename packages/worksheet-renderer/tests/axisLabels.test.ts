import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { textWidth } from '../src/layout';
import { buildModel } from '../src/model';
import { buildScene, type Primitive } from '../src/scene';
import { field, nest, type WorksheetSpec } from '../src/types';
import { fields, fullScene, model, reference } from './helpers';

const day = (i: number) => Date.UTC(2024, 0, 1 + i);
const data = [0, 70, 71, 140].flatMap((i, j) => ['A', 'B'].map((region, k) => ({ date: day(i), region, value: 100 + j * 2 + k })));
const dates: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'bar', color: 'region', text: 'sum',
    columns: field('date'), rows: field('sum'), pane: { width: 525 },
    instances: { ...fields(['region'], { sum: ['value', 'sum'] }),
        date: { id: 'date', field: 'date', label: 'Day', display: 'continuous', scale: 'time', timeUnit: 'day' } },
};

function separated(items: Primitive[], layer: 'body' | 'xAxis' = 'xAxis') {
    const labels = items.filter(p => p.layer === layer && p.kind === 'text' && !p.fontWeight && p.fontSize === 10).sort((a, b) => a.x - b.x);
    let end = -Infinity;
    for (const p of labels) {
        const width = textWidth(p.text!, 10);
        const start = p.x - (p.align === 'left' ? 0 : p.align === 'right' ? width : width / 2);
        assert.ok(start >= end + 2, `${p.text} starts at ${start}, previous tick ends at ${end}`);
        end = start + width;
    }
    return labels.map(p => p.text);
}

test('calendar ticks at either horizontal edge leave room for their aligned dates without moving grid lines', async () => {
    for (const descending of [false, true]) {
        const columns = descending ? { min: day(141), max: day(0) } : { min: day(0), max: day(141) };
        const m = await model({ ...dates, scales: { columns } }, data);
        const { items } = fullScene(m);
        const scale = m.columns.leaves[0].scale!;
        const ticks = items.filter(p => p.layer === 'xAxis' && p.height === 4);
        assert.equal(ticks.length, scale.ticks.length);
        for (const tick of ticks) assert.ok(items.some(p => p.layer === 'body' && p.under && p.width === 1 && p.x === tick.x));
        const labels = separated(items);
        assert.ok(labels.length >= 5);
        assert.equal(labels[0], scale.labels![0]);
        assert.equal(labels[labels.length - 1], scale.labels![scale.labels!.length - 1]);
        // A reversed output range may project ticks from right to left.
        scale.ticks.reverse();
        scale.labels!.reverse();
        assert.deepEqual(separated(fullScene(m).items), labels);
    }
});

test('pane axes and the frozen strip each resolve their own edge conflicts, also after scrolling', async () => {
    const m = await model({ ...dates, rows: nest(field('region'), field('sum')), color: undefined, text: undefined, scaleScope: { columns: 'pane' } }, data);
    for (const x of [0, 38]) {
        const { items } = buildScene(m, { x, y: 0, width: m.width - x, height: m.height });
        assert.ok(separated(items).length >= 4);
        assert.ok(separated(items, 'body').length >= 4);
    }
});

test('wide custom numbers do not touch their neighbours after zoom or bleed into adjacent facets', async () => {
    const plan = compileWorksheet({ ...dates, rows: field('region'), columns: nest(field('region'), field('sum')), text: undefined, color: undefined, pane: { width: 240 } });
    const result = await executePlan(plan, reference(data));
    const format = { tick: (n: number) => n.toFixed(2) + ' units' };
    const initial = buildModel(plan, result, undefined, format);
    const key = initial.columns.leaves[0].scale!.key!;
    for (const m of [initial, buildModel(plan, result, undefined, format, { [key]: [0, 400] })]) {
        const labels = separated(fullScene(m).items);
        assert.ok(labels.length >= 4 && labels.every(s => s?.endsWith(' units')));
    }
});

test('oversized tick formats stay inside their own facet and retain their full tooltip', async () => {
    const plan = compileWorksheet({ ...dates, rows: field('sum'), columns: nest(field('region'), field('date')), text: undefined, color: undefined, pane: { width: 90 } });
    const result = await executePlan(plan, reference(data));
    const m = buildModel(plan, result, undefined, { timeTicks: true, time: ms => new Date(ms).toISOString() });
    const { items } = fullScene(m);
    const ticks = separated(items);
    assert.equal(ticks.length, 2);
    for (const p of items.filter(p => p.layer === 'xAxis' && p.kind === 'text' && !p.fontWeight)) {
        assert.equal(p.tooltip, new Date(day(0)).toISOString());
        assert.match(p.text!, /…$/);
    }
});
