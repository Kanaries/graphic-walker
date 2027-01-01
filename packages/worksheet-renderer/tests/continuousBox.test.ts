import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { resultTables, tableToCSV } from '../src/export';
import { buildModel } from '../src/model';
import { field, nest, type Row, type WorksheetSpec } from '../src/types';
import { sceneToSVG } from '../src/vegaBackend';
import { fields, fullScene, model, near, reference, type Model } from './helpers';

const base: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'boxplot', columns: field('group'), rows: field('value'),
    instances: {
        ...fields(['region', 'series', 'id']),
        group: { id: 'group', field: 'group', label: 'Group', display: 'continuous', zero: false },
        value: { id: 'value', field: 'value', label: 'Value', display: 'continuous', zero: false },
        time: { id: 'time', field: 'time', label: 'Time', display: 'continuous', scale: 'time' },
    },
};
const observations = (groups: number[]) => groups.flatMap(group =>
    [1, 2, 3, 4, 5, 20].map((value, id) => ({ group, time: Date.UTC(2024, 0, group), value, id })));
const objects = (m: Model) => fullScene(m).items.filter(p => p.selection);
const bodies = (m: Model) => objects(m).filter(p => p.kind === 'rect' && p.width! > 2 && p.height! > 2);
const center = (body: ReturnType<typeof bodies>[number], flat: boolean) => flat ? body.y + body.height! / 2 : body.x + body.width! / 2;

test('numeric and temporal group spacing follows the data, also after a zoom and a transpose', async () => {
    for (const [group, flat] of [['group', false], ['time', false], ['time', true]] as const) {
        const spec: WorksheetSpec = { ...base, columns: field(flat ? 'value' : group), rows: field(flat ? group : 'value') };
        const plan = compileWorksheet(spec);
        const results = await executePlan(plan, reference(observations([1, 3, 9])));
        const m = buildModel(plan, results);
        const scale = (flat ? m.rows : m.columns).leaves[0].scale!;
        const boxes = bodies(m);
        assert.equal(boxes.length, 3);
        const [a, b, c] = boxes.map(p => center(p, flat));
        assert.ok(near((c - b) / (b - a), 3, 1e-6));
        assert.equal(b > a, !flat);
        const zoom = group === 'time' ? [Date.UTC(2024, 0, 1), Date.UTC(2024, 0, 4)] as const : [1, 4] as const;
        const zoomed = buildModel(plan, results, undefined, undefined, { [scale.key!]: [...zoom] });
        assert.equal(bodies(zoomed).length, 2);
        assert.equal(objects(zoomed).filter(p => p.kind === 'symbol').length, 2);
        assert.equal(tableToCSV(resultTables(plan, results)[0]).split('\n').length, 19);
        assert.doesNotMatch(await sceneToSVG(fullScene(zoomed)), /NaN|Infinity/);
    }
});

test('boxes and outliers share a position within each numeric member, including color and detail predicates', async () => {
    const spec: WorksheetSpec = { ...base, color: 'series', detail: ['id'], columns: nest(field('region'), field('group')) };
    const data = ['A', 'B'].flatMap(region => ['East', 'West'].flatMap(series =>
        observations([1, 3]).map(r => ({ ...r, series, region }))));
    const m = await model(spec, data);
    assert.equal(m.panes.length, 2);
    const boxes = bodies(m);
    const outliers = objects(m).filter(p => p.kind === 'symbol');
    assert.equal(boxes.length, 8);
    assert.equal(outliers.length, 8);
    assert.equal(new Set(boxes.map(p => p.selection!.id)).size, 8);
    for (const box of boxes) {
        const { group, series, region } = box.selection!.values;
        const outside = outliers.find(p => {
            const v = p.selection!.values;
            return v.group === group && v.series === series && v.region === region;
        })!;
        assert.ok(near(outside.x, center(box, false), 1e-6));
        assert.deepEqual(box.selection!.predicates, [{ field: 'region', value: region }, { field: 'group', value: group }, { field: 'series', value: series }]);
        assert.deepEqual(outside.selection!.values, { region, series, group, value: 20, id: 5 });
        assert.ok(outside.selection!.predicates.some(p => p.field === 'id' && p.value === 5));
        assert.match(box.tooltip!, /Median: 3\.5/);
        assert.match(box.tooltip!, /Records: 6/);
    }
    const ordered = boxes.slice().sort((a, b) => a.x - b.x);
    assert.ok(ordered.slice(1).every((box, i) => box.x >= ordered[i].x + ordered[i].width!));
});

test('a channel repeating the numeric member does not reserve empty slots', async () => {
    const rows = observations([1, 3, 9]);
    const direct = await model(base, rows);
    const byMember = await model({
        ...base, instances: { ...base.instances, member: { id: 'member', label: 'Group', field: 'group', display: 'discrete' } }, color: 'member',
    }, rows);
    assert.deepEqual(bodies(byMember).map(p => [p.x, p.width]), bodies(direct).map(p => [p.x, p.width]));
    assert.ok(bodies(byMember).every(p => p.selection!.predicates.length === 1));
});

test('a logarithmic grouping axis preserves equal decades on either side of zero', async () => {
    for (const values of [[1, 10, 100, 1000], [-1000, -100, -10, -1]]) {
        const m = await model({ ...base, scales: { columns: { type: 'log' } } }, observations(values));
        const boxes = bodies(m);
        const [a, b, c, d] = boxes.map(p => center(p, false));
        assert.ok(near(b - a, d - c, 1e-6) && b - a > boxes[0].width!);
        assert.ok(boxes[0].width! > 4);
        assert.ok(boxes[0].x >= m.frame.left && boxes[3].x + boxes[3].width! <= m.frame.left + m.columns.size);
    }
});

test('dates can be observations and groups in the same box plot, with the display offset applied once', async () => {
    const hour = 3600000;
    const spec: WorksheetSpec = { ...base, columns: field('time'), rows: field('end'), instances: {
        ...base.instances, end: { id: 'end', field: 'end', label: 'End', display: 'continuous', scale: 'time', timeOffset: 8 * hour },
    } };
    const data = observations([1, 9]).map(({ time, value }) => ({ time, end: Date.UTC(2024, 0, value) }));
    const m = await model(spec, data);
    assert.equal(m.panes[0].marks.filter(p => p.box).length, 2);
    assert.deepEqual(m.panes[0].yDomain, [Date.UTC(2024, 0, 1, 8), Date.UTC(2024, 0, 20, 8)]);
    const first = bodies(m)[0];
    assert.equal(first.selection!.values.median, Date.UTC(2024, 0, 3, 20));
    assert.match(first.tooltip!, /Median: Jan 3, 2024.*20:00/);
    assert.deepEqual(first.selection!.predicates, [{ field: 'time', value: Date.UTC(2024, 0, 1) }]);
    assert.match(objects(m).find(p => p.kind === 'symbol')!.tooltip!, /End: Jan 20, 2024.*08:00/);
});

test('unusable positions and observations cannot stretch the opposite scale or split a group', async () => {
    const data: Row[] = [
        ...observations([1, 3]), { time: 'invalid', value: 999 }, { time: Date.UTC(2030, 0, 1), value: null },
    ];
    const m = await model({ ...base, columns: field('time') }, data);
    assert.deepEqual(m.panes[0].xDomain, [Date.UTC(2024, 0, 0), Date.UTC(2024, 0, 4)]);
    assert.deepEqual(m.panes[0].yDomain, [1, 20]);
    assert.deepEqual(m.panes[0].marks.filter(p => p.box).map(p => p.box!.count), [6, 6]);
});

test('one numeric position has useful width under a wide manual scale', async () => {
    const m = await model({ ...base, scales: { columns: { min: 0, max: 10_000 } } }, observations([5000]));
    assert.equal(m.columns.leaves[0].scale!.step, undefined);
    assert.equal(bodies(m)[0].width, 12);
});

test('at one date grouped boxes stay in their pane', async () => {
    const data = Array.from({ length: 10 }, (_, i) => observations([1]).map(row => ({ ...row, region: String(i) }))).flat();
    const m = await model({ ...base, columns: field('time'), color: 'region', pane: { width: 80 } }, data);
    const boxes = bodies(m);
    assert.equal(boxes.length, 10);
    assert.ok(boxes.every(b => b.x >= m.frame.left && b.x + b.width! <= m.frame.left + m.columns.size));
});

test('a date used for both axes retains its raw value for grouping and predicates', async () => {
    const offset = 8 * 3600000;
    const spec: WorksheetSpec = { ...base, columns: field('time'), rows: field('observed'), instances: {
        ...base.instances, time: { ...base.instances.time, timeOffset: offset },
        observed: { ...base.instances.time, id: 'observed', timeOffset: offset },
    } };
    const data = [{ time: '2024-01-01T00:00:00Z' }, { time: '2024-01-02T00:00:00Z' }];
    const m = await model(spec, data);
    const marks = m.panes[0].marks;
    assert.deepEqual(marks.map(p => p.record.time), data.map(row => row.time));
    assert.deepEqual(marks.map(p => p.box!.median), data.map(row => Date.parse(row.time) + offset));
    const first = objects(m).find(p => p.selection!.values.time === data[0].time)!;
    assert.deepEqual(first.selection!.predicates, [{ field: 'time', value: data[0].time }]);
});

test('explicit pane width survives dense numeric groups and the end group stays inside the pane', async () => {
    const data = Array.from({ length: 20 }, (_, i) => observations([5]).map(row => ({ ...row, region: String(i) }))).flat();
    for (const zero of [false, true]) {
        const m = await model({
            ...base, color: 'region', pane: { width: 80 },
            instances: { ...base.instances, group: { ...base.instances.group, zero } },
        }, data);
        assert.equal(m.columns.size, 80);
        // Each box has one median across its full width. Whiskers can be taller than the body.
        const boxes = objects(m).filter(p => p.kind === 'rect' && p.height === 2);
        assert.equal(boxes.length, 20);
        assert.ok(boxes.every(b => b.x >= m.frame.left && b.x + b.width! <= m.frame.left + m.columns.size));
    }
});

test('explicit size ranges expand past the default box width when dates leave enough room', async () => {
    for (const days of [[1], [1, 5, 9]]) {
        const data = ['A', 'B'].flatMap(series => observations(days).map(row => ({ ...row, series })));
        const m = await model({
            ...base, columns: field('time'), size: 'series', scales: { size: { range: [10, 40] } }, pane: { width: 600 },
        }, data);
        const widths = bodies(m).map(p => p.width!).sort((a, b) => a - b);
        assert.deepEqual(widths, [...days.map(() => 10), ...days.map(() => 40)]);
    }
});

test('stretch reserves room across dates while an explicit narrow pane keeps every slot inside it', async () => {
    const days = Array.from({ length: 10 }, (_, i) => i + 1);
    const data = Array.from({ length: 100 }, (_, i) => observations(days).map(row => ({ ...row, series: String(i) }))).flat();
    const spec = { ...base, columns: field('time'), color: 'series' };
    const plan = compileWorksheet({ ...spec, stretch: 'both' });
    const result = await executePlan(plan, reference(data));
    const auto = buildModel(plan, result, { width: 600, height: 360 });
    const medians = (m: Model) => objects(m).filter(p => p.kind === 'rect' && p.height === 2).sort((a, b) => a.x - b.x);
    const items = medians(auto);
    assert.equal(items.length, 1000);
    // Members must stay grouped by date and leave a visible gap between groups.
    for (let i = 100; i < items.length; i += 100) {
        assert.ok(items[i].x - items[i - 1].x > 3);
        assert.notEqual(items[i].selection!.values.time, items[i - 1].selection!.values.time);
    }
    const narrow = await model({ ...spec, pane: { width: 80 } }, data);
    const marks = medians(narrow);
    assert.equal(narrow.columns.size, 80);
    assert.equal(marks.length, 1000);
    assert.ok(marks.every(b => b.x >= narrow.frame.left && b.x + b.width! <= narrow.frame.left + 80));
});

test('a year of daily distributions stays legible without a grouping channel', async () => {
    const data = observations(Array.from({ length: 365 }, (_, i) => i + 1));
    const plan = compileWorksheet({ ...base, columns: field('time'), stretch: 'both' });
    const m = buildModel(plan, await executePlan(plan, reference(data)), { width: 600, height: 360 });
    const boxes = bodies(m);
    assert.equal(boxes.length, 365);
    assert.ok(boxes.every(b => b.width! >= 2.99));
});

test('one close pair of ages, dates or floating-point observations does not flatten distant boxes', async () => {
    const ages = [.42, .67, .75, .83, .92, ...Array.from({ length: 80 }, (_, i) => i + 1)];
    for (const [axis, values] of [['group', ages], ['time', [1, 2, 366]], ['group', [.3, .1 + .2, 3, 4]]] as const) {
        const m = await model({ ...base, columns: field(axis), pane: { width: 750 } }, observations([...values]));
        const boxes = bodies(m);
        assert.equal(boxes.length, values.length);
        assert.ok(boxes.every(b => b.width! >= 5 && b.x >= m.frame.left && b.x + b.width! <= m.frame.left + m.columns.size));
        const centers = boxes.map(b => center(b, false));
        // A close pair keeps its actual data spacing, not the width used for the body.
        assert.ok(centers[2] - centers[1] > 0);
        assert.ok(centers[centers.length - 1] - centers[centers.length - 2] > centers[1] - centers[0]);
    }
});

test('facets use the combined count of dates only when the date range is shared', async () => {
    const data = ['A', 'B', 'C'].flatMap((region, i) =>
        observations(Array.from({ length: 90 }, (_, day) => i * 90 + day + 1)).map(r => ({ ...r, region })));
    for (const scaleScope of ['shared', 'independent', 'pane'] as const) {
        const plan = compileWorksheet({
            ...base, scaleScope, columns: nest(field('region'), field('time')), stretch: 'both',
        });
        const m = buildModel(plan, await executePlan(plan, reference(data)), { width: 600, height: 360 });
        assert.equal(bodies(m).length, 270);
        assert.ok(bodies(m).every(b => b.width! >= 2.99));
        assert.equal(m.columns.size > 3000, scaleScope === 'shared');
    }
});
