import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { buildModel } from '../src/model';
import { scaleInsets } from '../src/layout';
import { field, type WorksheetSpec } from '../src/types';
import { axesAt } from '../src/zoom';
import { fields, fullScene, model, near, reference, type Model } from './helpers';

const base: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'point', columns: field('bin'), rows: field('value'),
    instances: {
        ...fields(['category']),
        bin: { id: 'bin', field: 'bin', label: 'Bin', display: 'continuous', scale: 'bin' },
        other: { id: 'other', field: 'other', label: 'Other', display: 'continuous', scale: 'bin' },
        value: { id: 'value', field: 'value', label: 'Value', display: 'continuous' },
        date: { id: 'date', field: 'date', label: 'Date', display: 'continuous', scale: 'time' },
    },
};
const data = [
    { bin: [50, 60], other: [1, 11], value: 6, date: Date.UTC(2024, 0, 3), category: 'A' },
    { bin: [0, 10], other: [21, 31], value: 3, date: Date.UTC(2024, 0, 2), category: 'B' },
    { bin: [20, 30], other: [51, 61], value: 9, date: Date.UTC(2024, 0, 1), category: 'C' },
];
const marks = (m: Model) => fullScene(m).items.filter(p => p.selection);
function coordinates(m: Model, shape = 'shape') {
    const path = fullScene(m).items.find(p => p.kind === shape && p.path)!.path!;
    return path.match(/-?[\d.]+,-?[\d.]+/g)!.map(pair => pair.split(',').map(Number));
}

test('log scales locate the arithmetic midpoint of the data and text uses the lower bound', async () => {
    const rows = [{ bin: [1, 11], value: 1 }, { bin: [21, 31], value: 2 }, { bin: [51, 61], value: 3 }];
    for (const mark of ['point', 'line', 'text', 'area'] as const) {
        const m = await model({ ...base, mark, scales: { columns: { type: 'log' } } }, rows);
        const right = mark === 'text' ? 51 : 61;
        assert.deepEqual(m.panes[0].xDomain, [1, right]);
        const { start, end } = scaleInsets(m.columns.leaves[0]);
        const width = m.columns.size - start - end;
        const first = marks(m)[0];
        const fraction = (first.x - m.frame.left - start) / width;
        assert.ok(near(fraction, Math.log(mark === 'text' ? 1 : 6) / Math.log(right), 1e-6), mark);
    }
});

test('rectangles span the complete intervals on both axes, including a log scale', async () => {
    const m = await model({ ...base, rows: field('other'), mark: 'rect', scales: { rows: { type: 'log' } } }, data);
    const { start, end } = scaleInsets(m.columns.leaves[0]);
    const width = m.columns.size - start - end;
    const inset = scaleInsets(m.rows.leaves[0]);
    const height = m.rows.size - inset.start - inset.end;
    const items = marks(m);
    assert.equal(items.length, 3);
    for (const p of items) {
        const { bin, other } = p.selection!.values;
        assert.ok(near(p.x - m.frame.left - start, width * bin[0] / 60, 1e-6));
        assert.ok(near(p.width!, width / 6, 1e-6));
        assert.ok(near(p.height!, height * Math.log(other[1] / other[0]) / Math.log(61), 1e-6));
    }
});

test('an area over two bins reaches the upper X edge and follows Y bin order', async () => {
    const m = await model({ ...base, rows: field('other'), mark: 'area' }, data);
    const vertices = coordinates(m);
    const { start, end } = scaleInsets(m.columns.leaves[0]);
    const half = (m.columns.size - start - end) / 12;
    assert.equal(vertices.length, 6);
    assert.ok(vertices[0][1] > vertices[1][1] && vertices[1][1] > vertices[2][1]);
    for (let i = 0; i < 3; i++) {
        const [x, y] = vertices[i], [endX, endY] = vertices[5 - i];
        assert.equal(y, endY);
        assert.ok(near(endX - x, half, .11));
    }
    assert.equal(marks(m).length, 3);
});

test('areas pairing a date and a bin reach the time-domain minimum in either orientation', async () => {
    for (const swap of [false, true]) {
        const m = await model({ ...base, mark: 'area', columns: field(swap ? 'date' : 'bin'), rows: field(swap ? 'bin' : 'date') }, data);
        const vertices = coordinates(m);
        const dates = vertices.map(p => p[swap ? 0 : 1]);
        assert.equal(dates.length, 6);
        const origin = swap ? Math.min(...dates) : Math.max(...dates);
        assert.ok(dates.slice(3).every(v => v === origin));
        assert.ok(dates[0] !== origin);
    }
});

test('binned lines follow the date when present, then the bin against a number and X against categories', async () => {
    for (const [x, y, horizontal] of [['value', 'bin', false], ['bin', 'date', false], ['bin', 'category', true], ['bin', 'other', true]] as const) {
        const m = await model({ ...base, mark: 'line', columns: field(x), rows: field(y) }, data);
        const order = coordinates(m, 'path').map(p => horizontal ? p[0] : -p[1]);
        assert.ok(order[0] < order[1] && order[1] < order[2], x + '/' + y);
    }
});

test('missing intervals cannot create an area vertex or discard a valid pair', async () => {
    const m = await model({ ...base, rows: field('other'), mark: 'area' }, [
        ...data, { bin: null, other: [31, 41] }, { bin: [0, 10], other: null },
    ]);
    assert.equal(marks(m).length, 3);
    assert.ok(fullScene(m).items.every(p => !/NaN|Infinity/.test(p.path ?? '')));
    assert.deepEqual(m.warnings?.map(w => w.code === 'axis-value-omitted' && [w.axis, w.reason, w.count]),
        [['x', 'missing', 1], ['y', 'missing', 1]]);
});

test('two bin ranges with the same midpoint retain separate box summaries and selection keys', async () => {
    const m = await model({ ...base, mark: 'boxplot' }, [
        { bin: [0, 10], value: 2 }, { bin: [0, 10], value: 4 }, { bin: [1, 9], value: 20 }, { bin: [1, 9], value: 24 },
    ]);
    assert.deepEqual(m.panes[0].marks.map(p => [p.record.bin, p.box!.median]), [[[0, 10], 3], [[1, 9], 22]]);
    assert.equal(new Set(marks(m).map(p => p.selection!.id)).size, 2);
});

test('zoom clips intervals and excludes empty space without changing the bin selection', async () => {
    const spec = { ...base, rows: field('other'), mark: 'rect' as const };
    const plan = compileWorksheet(spec);
    const results = await executePlan(plan, reference(data));
    const m = buildModel(plan, results);
    const key = m.columns.leaves[0].scale!.key!;
    const zoom = (low: number, high: number) => buildModel(plan, results, undefined, undefined, { [key]: [low, high] });
    assert.equal(marks(zoom(11, 19)).length, 0);
    const partial = zoom(22, 28);
    const selected = marks(partial);
    assert.equal(selected.length, 1);
    assert.deepEqual(selected[0].selection!.values.bin, [20, 30]);
    assert.equal(selected[0].x, partial.frame.left);
    assert.equal(selected[0].width, partial.columns.size);
});

test('Size shrinks both sides of a binned heat map cell without moving its center', async () => {
    const spec: WorksheetSpec = { ...base, mark: 'rect', rows: field('other') };
    const values = data.map((row, i) => ({ ...row, value: i * 5 }));
    const full = marks(await model(spec, values));
    const sized = marks(await model({ ...spec, size: 'value' }, values));
    assert.equal(sized.length, 3);
    for (const [i, item] of sized.entries()) {
        const ratio = [.3, .65, 1][i];
        assert.ok(near(item.width!, full[i].width! * ratio, 1e-6));
        assert.ok(near(item.height!, full[i].height! * ratio, 1e-6));
        assert.ok(near(item.x + item.width! / 2, full[i].x + full[i].width! / 2, 1e-6));
        assert.ok(near(item.y + item.height! / 2, full[i].y + full[i].height! / 2, 1e-6));
    }
});

test('binned text tables keep the full number format at both edges of the axis', async () => {
    const values = data.map(row => ({ ...row, value: 12345 }));
    const table: WorksheetSpec = { ...base, rows: field('category'), mark: 'text', text: 'sum',
        instances: { ...base.instances, ...fields([], { sum: ['value', 'sum'] }) } };
    const items = marks(await model(table, values)).sort((a, b) => a.x - b.x);
    assert.deepEqual(items.map(p => p.text), ['12,345', '12,345', '12,345']);
    assert.deepEqual(items.map(p => p.align), ['left', 'center', 'right']);
});

test('vertical text stays clear of the axis while zoom still targets the exact bin start', async () => {
    const m = await model({ ...base, rows: field('bin'), columns: field('category'), mark: 'text', text: 'value' }, data);
    const { body } = fullScene(m);
    const viewport = { x: 0, y: 0, width: m.width, height: m.height };
    for (const item of marks(m)) {
        const center = item.y - .36 * item.fontSize!;
        assert.ok(center + item.fontSize! / 2 <= body.y1);
        assert.ok(center - item.fontSize! / 2 >= body.y0);
        const at = axesAt(m, body, viewport, item.x, center);
        assert.ok(near(at.y!.t, item.selection!.values.bin[0] / 50, 1e-6));
    }
});

test('a sparse tail cannot spread adjacent boxes outside their bins on either shelf', async () => {
    for (const flat of [false, true]) for (const scale of ['linear', 'log', 'sqrt'] as const) {
        for (const groups of [['A'], ['A', 'B', 'C']]) {
            const size = groups.length > 1 ? 700 : 200;
            const data = [0, 10, 20, 90].flatMap(start => groups.flatMap(category => [1, 3, 5].map(value =>
                ({ bin: [start, start + 10], category, value }))));
            const m = await model({
                ...base, mark: 'boxplot', color: 'category', pane: { width: size, height: size },
                columns: field(flat ? 'value' : 'bin'), rows: field(flat ? 'bin' : 'value'),
                scales: { [flat ? 'rows' : 'columns']: { type: scale } },
            }, data);
            const leaf = (flat ? m.rows : m.columns).leaves[0];
            const { start, end } = scaleInsets(leaf);
            const map = scale === 'log' ? Math.log10 : (x: number) => scale === 'sqrt' ? Math.sign(x) * Math.sqrt(Math.abs(x)) : x;
            const [lo, hi] = leaf.scale!.domain.map(map);
            const edge = (v: number) => start + (map(v) - lo) / (hi - lo) * (leaf.size - start - end);
            const items = marks(m);
            assert.equal(new Set(items.map(p => p.selection!.id)).size, groups.length * 4);
            for (const item of items) {
                const [a, b] = item.selection!.values.bin;
                const from = flat ? m.frame.top + leaf.size - item.y - item.height! : item.x - m.frame.left;
                const to = from + (flat ? item.height! : item.width!);
                assert.ok(from >= edge(a) - 1e-6 && to <= edge(b) + 1e-6,
                    JSON.stringify({ flat, scale, groups, a, b, from, to, lo: edge(a), hi: edge(b) }));
            }
        }
    }
});

test('a bin crossing zero cannot force a positive log domain when only negative midpoints can be drawn', async () => {
    const rows = [-25, -15, -5].map(lo => ({ bin: [lo, lo + 10], value: 1 }));
    const m = await model({ ...base, scales: { columns: { type: 'log' } } }, rows);
    assert.ok(m.panes[0].xDomain![1] < 0);
    assert.deepEqual(marks(m).map(p => p.selection!.values.bin), [[-25, -15], [-15, -5]]);
    assert.deepEqual(m.warnings, [{ code: 'log-axis-omitted', axis: 'x', field: 'bin', label: 'Bin', reason: 'zero', count: 1 }]);
    for (const [lo, hi] of [[-11, 9], [-9, 11]]) {
        const alone = await model({ ...base, scales: { columns: { type: 'log' } } }, [{ bin: [lo, hi], value: 1 }]);
        assert.equal(marks(alone).length, 1);
        assert.equal(Math.sign(alone.panes[0].xDomain![0]), Math.sign(lo + hi));
    }
});

test('missing bin bounds from a computation service leave an empty view and exportable records', async () => {
    for (const mark of ['point', 'bar', 'rect', 'boxplot'] as const) {
        const rows = [[null, null], [null, 20], [30, null]].map(bin => ({ bin, value: 2 }));
        const plan = compileWorksheet({ ...base, mark });
        const m = buildModel(plan, await executePlan(plan, async () => rows));
        assert.equal(marks(m).length, 0);
        assert.deepEqual(m.warnings, [{ code: 'axis-value-omitted', axis: 'x', field: 'bin', label: 'Bin', reason: 'missing', count: 3 }]);
        if (mark !== 'boxplot') assert.deepEqual(m.panes[0].records.map(r => r.bin), rows.map(r => r.bin));
    }
});
