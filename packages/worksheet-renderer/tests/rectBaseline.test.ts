import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileWorksheet, executePlan } from '../src/compiler';
import { scaleInsets } from '../src/layout';
import { buildModel } from '../src/model';
import { field, type WorksheetSpec } from '../src/types';
import { sceneToSVG } from '../src/vegaBackend';
import { fields, fullScene, model, near, reference, type Model } from './helpers';

const base: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'rect', columns: field('amount'), rows: field('name'),
    instances: {
        ...fields(['name', 'region']),
        amount: { id: 'amount', field: 'amount', label: 'Amount', display: 'continuous' },
        day: { id: 'day', field: 'day', label: 'Day', display: 'continuous', scale: 'time' },
    },
};
const intervals: WorksheetSpec = { ...base, rectFromBaseline: true };
const data = (values: number[]) => values.map((amount, i) => ({ name: String(i), amount }));
const marks = (m: Model) => fullScene(m).items.filter(p => p.kind === 'rect' && p.selection);
const range = (m: Model) => {
    const leaf = m.columns.leaves[0];
    const { start, end } = scaleInsets(leaf);
    return { left: m.frame.left + start, width: leaf.size - start - end };
};

test('the standalone renderer retains its square marks unless intervals are requested', async () => {
    const m = await model(base, data([4, 8, 12]));
    assert.deepEqual(marks(m).map(p => p.width), [10, 10, 10]);
});

test('negative and positive values meet at zero and the zero target stays in range', async () => {
    const m = await model(intervals, data([-8, 0, 4]));
    const [a, b, c] = marks(m);
    const { left, width } = range(m);
    assert.ok(near(a.x, left) && near(a.x + a.width!, c.x, .001));
    assert.ok(near(a.width!, c.width! * 2, .001));
    assert.ok(near(c.x + c.width!, left + width));
    assert.equal(b.width, 1);
    assert.equal(b.selection!.values.amount, 0);
    assert.match(b.tooltip!, /Amount: 0/);
    const only = await model(intervals, data([0]));
    assert.ok(near(marks(only)[0].x, range(only).left, .001));
});

test('log and zero-disabled intervals use the original domain start on either sign', async () => {
    for (const sign of [1, -1]) {
        const values = sign === 1 ? [1, 10, 100] : [-100, -10, -1];
        for (const type of ['log', 'linear'] as const) {
            const m = await model({
                ...intervals, instances: { ...base.instances, amount: { ...base.instances.amount, zero: false } },
                scales: { columns: { type, min: values[0], max: values[2] } },
            }, data(values));
            const [start, middle, end] = marks(m);
            const { left, width } = range(m);
            assert.ok([start, middle, end].every(p => near(p.x, left, .001)));
            assert.equal(start.width, 1);
            assert.ok(near(end.width!, width, .001));
            const fraction = type === 'log' ? .5 : (values[1] - values[0]) / (values[2] - values[0]);
            assert.ok(near(middle.width!, width * fraction, .001));
        }
    }
});

test('a fixed domain or zoom clips intervals, including those ending outside the viewport', async () => {
    const plan = compileWorksheet(intervals);
    const results = await executePlan(plan, reference(data([4, 8, 12])));
    const m = buildModel(plan, results);
    const zoom = buildModel(plan, results, undefined, undefined, { [m.columns.leaves[0].scale!.key!]: [6, 10] });
    const fixed = await model({ ...intervals, scales: { columns: { min: 6, max: 10 } } }, data([4, 8, 12]));
    for (const v of [zoom, fixed]) {
        const visible = marks(v);
        const { left, width } = range(v);
        assert.deepEqual(visible.map(m => m.selection!.values.amount), [8, 12]);
        assert.ok(near(visible[0].x, left) && near(visible[0].width!, width / 2, .001));
        assert.ok(near(visible[1].x, left) && near(visible[1].width!, width, .001));
        assert.doesNotMatch(await sceneToSVG(fullScene(v)), /NaN|Infinity/);
    }
});

test('a reversed date axis keeps the first domain endpoint while panning', async () => {
    const day = 86_400_000;
    const plan = compileWorksheet({ ...intervals, columns: field('day'), scales: { columns: { min: 4 * day, max: day } } });
    const results = await executePlan(plan, reference([4, 3, 1].map(d => ({ name: String(d), day: d * day }))));
    const m = buildModel(plan, results);
    const shifted = buildModel(plan, results, undefined, undefined, { [m.columns.leaves[0].scale!.key!]: [5 * day, 2 * day] });
    const [a, b, c] = marks(shifted);
    const { left, width } = range(shifted);
    assert.ok(near(a.x, left + width / 3) && a.width === 1);
    assert.ok(near(b.x, left + width / 3) && near(b.width!, width / 3));
    assert.ok(near(c.x, b.x) && near(c.width!, width * 2 / 3));
});

test('a bin keeps its own center and can still be sized independently of the value axis', async () => {
    const spec: WorksheetSpec = {
        ...intervals, rows: field('bin'), size: 'region',
        instances: { ...base.instances, bin: { id: 'bin', field: 'bin', label: 'Bin', display: 'continuous', scale: 'bin', zero: false } },
    };
    const values = [
        { amount: 5, bin: [0, 10], region: 'East' },
        { amount: 10, bin: [20, 30], region: 'West' },
    ];
    for (const rectFromBaseline of [true, false]) {
        const m = await model({ ...spec, rectFromBaseline }, values);
        const [east, west] = marks(m);
        const { start, end } = scaleInsets(m.rows.leaves[0]);
        const unit = (m.rows.size - start - end) / 3;
        assert.ok(east.height! < west.height! && west.height! <= unit + .001);
        assert.ok(near(east.y + east.height! / 2, m.frame.top + end + 2.5 * unit, .001));
        assert.ok(near(west.y + west.height! / 2, m.frame.top + end + .5 * unit, .001));
        if (rectFromBaseline) {
            assert.ok(near(east.width! * 2, west.width!, .001));
            assert.ok(near(west.width!, range(m).width, .001));
        } else {
            assert.ok(east.width! < west.width!);
            assert.equal(west.width, 10);
        }
    }
});

test('a single exact timestamp does not extend into the padding around a constant axis', async () => {
    const day = Date.UTC(2024, 0, 1);
    for (const flat of [false, true]) {
        const plan = compileWorksheet({ ...intervals, columns: field(flat ? 'day' : 'name'), rows: field(flat ? 'name' : 'day') });
        const results = await executePlan(plan, reference([{ name: 'A', day }, { name: 'B', day }]));
        const m = buildModel(plan, results);
        const key = (flat ? m.columns : m.rows).leaves[0].scale!.key!;
        const zoomed = buildModel(plan, results, undefined, undefined, { [key]: [day - 60000, day + 120000] });
        for (const image of [m, zoomed]) {
            assert.deepEqual(marks(image).map(p => flat ? p.width : p.height), [1, 1]);
        }
    }
});

test('drilled dates never paint over the preceding month or quarter', async () => {
    for (const timeUnit of ['month', 'quarter'] as const) for (const flat of [false, true]) {
        const months = timeUnit === 'month' ? [0, 1, 3] : [0, 3, 9];
        const rows = months.map(month => ({ name: 'A', day: Date.UTC(2024, month, 1) }));
        const m = await model({
            ...intervals, columns: field(flat ? 'day' : 'name'), rows: field(flat ? 'name' : 'day'),
            instances: { ...base.instances, day: { ...base.instances.day, timeUnit } },
        }, rows);
        const items = marks(m);
        assert.equal(items.length, 3);
        const axis = flat ? m.columns : m.rows;
        const leaf = axis.leaves[0];
        const { start, end } = scaleInsets(leaf);
        const [a, b] = leaf.scale!.domain;
        for (const p of items) {
            const t = (p.selection!.values.day - a) / (b - a);
            const point = start + t * (leaf.size - start - end);
            const from = flat ? p.x - m.frame.left : m.frame.top + leaf.size - p.y - p.height!;
            assert.ok(from >= point - 5.001 && from <= point + 1, timeUnit);
        }
    }
});
