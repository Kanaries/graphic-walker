import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { resultTables, tableToCSV } from '../src/export';
import { buildModel } from '../src/model';
import { numberValue, timeValue } from '../src/time';
import { field, nest, type Row, type WorksheetSpec } from '../src/types';
import { sceneToSVG } from '../src/vegaBackend';
import { fields, fullScene, model, reference } from './helpers';

const points: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'point', rows: field('y'), columns: field('x'),
    instances: {
        ...fields(['region']),
        x: { id: 'x', field: 'x', label: 'X', display: 'continuous', zero: false },
        y: { id: 'y', field: 'y', label: 'Y', display: 'continuous', zero: false },
        date: { id: 'date', field: 'date', label: 'Date', display: 'continuous', scale: 'time' },
    },
};

test('numeric conversion accepts the entire decimal and never invents zero for an empty value', () => {
    assert.deepEqual([' 1.20 ', '-.5', '1e-3', '+4.', '0', 0].map(numberValue), [1.2, -.5, .001, 4, 0, 0]);
    assert.equal(numberValue(BigInt(-7)), -7);
    assert.ok(Number.isNaN(numberValue(BigInt('1' + '0'.repeat(400)))));
    for (const raw of ['', '  ', null, undefined, false, true, [], ['3'], new Date(0), '5px', '0xF', 'Infinity', '1e999', NaN, Infinity]) {
        assert.ok(Number.isNaN(numberValue(raw)));
    }
    for (const empty of [null, undefined, ' ', '', 'bad', new Date(NaN), 1e20]) assert.ok(Number.isNaN(timeValue(empty)));
    assert.equal(timeValue(0), 0);
});

test('a bad coordinate cannot stretch the other axis, change a selected value or disappear from CSV', async () => {
    const data = [
        { x: ' 2.50 ', y: 4 }, { x: '5e0', y: 6 },
        { x: null, y: -40 }, { x: ' ', y: 999 }, { x: 'not a number', y: 200 }, { x: 80, y: '' },
    ];
    const plan = compileWorksheet(points);
    const results = await executePlan(plan, reference(data));
    const m = buildModel(plan, results, undefined, { number: n => n.toFixed(2) });
    assert.deepEqual(m.panes[0].xDomain, [2.5, 5]);
    assert.deepEqual(m.panes[0].yDomain, [4, 6]);
    assert.deepEqual(m.warnings!.map(({ axis, field, reason, count }) => [axis, field, reason, count]),
        [['x', 'x', 'missing', 2], ['x', 'x', 'invalid-number', 1], ['y', 'y', 'missing', 1]]);
    const items = fullScene(m).items.filter(p => p.selection);
    assert.equal(items.length, 2);
    assert.match(items[0].tooltip!, /X: 2\.50/);
    assert.deepEqual(items[0].selection!.predicates.find(p => p.field === 'x'), { field: 'x', value: ' 2.50 ' });
    assert.equal(tableToCSV(resultTables(plan, results)[0]), 'Y,X\n4, 2.50 \n6,5e0\n-40,\n999, \n200,not a number\n,80');
    const zoomed = buildModel(plan, results, undefined, undefined, { [m.columns.leaves[0].scale!.key!]: [2, 3] });
    assert.equal(fullScene(zoomed).items.filter(p => p.selection).length, 1);
    assert.deepEqual(zoomed.warnings, m.warnings);
});

test('missing and invalid values stay distinct from real zeros and wrong-sign log values', async () => {
    const data = ['0', '10', '100', '-10', '', 'oops', false].map((x, i) => ({ x, y: i }));
    const m = await model({ ...points, scales: { columns: { type: 'log' } } }, data);
    assert.deepEqual(m.panes[0].xDomain, [10, 100]);
    assert.deepEqual(fullScene(m).items.filter(p => p.selection).map(p => p.selection!.values.x), ['10', '100']);
    assert.deepEqual(m.warnings!.map(({ reason, count }) => [reason, count]), [['missing', 1], ['invalid-number', 2], ['zero', 1], ['negative', 1]]);
});

test('a facet with no usable dates does not draw epoch labels or fail other facets', async () => {
    const data: Row[] = [
        { date: 'invalid', y: 7, region: 'A' }, { date: ' ', y: 8, region: 'A' },
        { date: '2024-01-01', y: 2, region: 'B' }, { date: new Date(NaN), y: 3, region: 'B' },
    ];
    const spec: WorksheetSpec = { ...points, columns: nest(field('region'), field('date')), scaleScope: 'pane' };
    const plan = compileWorksheet(spec);
    const results = await executePlan(plan, reference(data));
    const m = buildModel(plan, results);
    assert.deepEqual(m.panes[0].xAxis!.scale!.ticks, []);
    assert.deepEqual(m.warnings!.map(({ reason, count }) => [reason, count]), [['missing', 1], ['invalid-date', 2]]);
    assert.equal(fullScene(m).items.filter(p => p.selection).length, 1);
    assert.doesNotMatch(await sceneToSVG(fullScene(m)), /1970|NaN|Infinity/);
    assert.match(tableToCSV(resultTables(plan, results)[0]), /Invalid Date/);
});

test('continuous channels use the same numeric values as the axis and omit blanks from their ranges', async () => {
    const data = [{ x: '2', y: 1 }, { x: ' 5 ', y: 2 }, { x: '', y: 3 }, { x: 'bad', y: 4 }];
    const own = { independent: true };
    const m = await model({ ...points, color: 'x', size: 'x', opacity: 'x', scales: { color: own, size: own, opacity: own } }, data);
    for (const range of [m.colorScale?.domain, m.channels.size?.domain, m.channels.opacity?.domain, ...Object.values(m.panes[0].domains!)]) {
        assert.deepEqual(range, [2, 5]);
    }
});

test('an impossible calendar day is not silently moved into the following month', () => {
    for (const value of ['2023-02-29', '2024-02-30', '2024-04-31T08:00:00+04:00']) assert.ok(Number.isNaN(timeValue(value)), value);
    assert.equal(timeValue('2024-02-29T23:00:00-05:00'), Date.UTC(2024, 2, 1, 4));
});

test('an unknown date leaves no position in either line orientation, but a known date with a bad measure creates a gap', async () => {
    for (const horizontal of [true, false]) {
        const spec: WorksheetSpec = {
            ...points, mark: 'line', columns: field(horizontal ? 'date' : 'y'), rows: field(horizontal ? 'y' : 'date'),
        };
        const segments = async (middle: Row) => {
            const m = await model(spec, [{ date: '2024-01-01', y: 1 }, middle, { date: '2024-01-03', y: 3 }]);
            const pane = m.panes[0];
            assert.deepEqual(horizontal ? pane.yDomain : pane.xDomain, [1, 3]);
            const { items } = fullScene(m);
            assert.equal(items.filter(item => item.selection).length, 2);
            return items.filter(item => item.kind === 'path' && item.path!.includes('L')).length;
        };
        assert.equal(await segments({ date: 'invalid', y: 999 }), 1);
        assert.equal(await segments({ date: '2024-01-02', y: 'bad' }), 0);
        const ends = await model(spec, [
            { date: '2024-01-01', y: null }, { date: '2024-01-02', y: 1 },
            { date: '2024-01-03', y: 3 }, { date: '2024-01-04', y: 'bad' },
        ]);
        assert.deepEqual(horizontal ? ends.panes[0].xDomain : ends.panes[0].yDomain, ['2024-01-01', '2024-01-04'].map(Date.parse));
    }
});

test('an absent or zero-total bar keeps its date, including the step and the outer half-step', async () => {
    const day = 86_400_000;
    for (const horizontal of [true, false]) for (const stack of ['stack', 'normalize'] as const) {
        const spec: WorksheetSpec = {
            ...points, mark: 'bar', stack, instances: { ...points.instances, ...fields([], { total: ['y', 'sum'] }) },
            columns: field(horizontal ? 'total' : 'date'), rows: field(horizontal ? 'date' : 'total'),
        };
        const absent = stack === 'normalize' ? 0 : null;
        const m = await model(spec, [1, absent, 3, absent].map((y, i) => ({ y, date: '2024-01-0' + (i + 1) })));
        const scale = (horizontal ? m.rows : m.columns).leaves[0].scale!;
        assert.equal(scale.step, day);
        assert.deepEqual(scale.domain, [Date.parse('2024-01-01') - day / 2, Date.parse('2024-01-04') + day / 2]);
        assert.equal(fullScene(m).items.filter(p => p.selection).length, 2);
    }
});

test('boolean colors keep their two levels, including the range of an independent pane', async () => {
    const spec: WorksheetSpec = {
        ...points, mark: 'circle', color: 'flag', scales: { color: { independent: true } },
        instances: { ...points.instances, flag: { id: 'flag', field: 'flag', label: 'Flag', display: 'continuous' } },
    };
    const make = (values: (boolean | number | null)[]) => model(spec, values.map((flag, i) => ({ x: i, y: i, flag })));
    const booleans = await make([true, false, null]);
    const numbers = await make([1, 0, null]);
    const fills = (m: typeof booleans) => fullScene(m).items.filter(p => p.selection).map(p => p.fill);
    assert.equal(new Set(fills(booleans)).size, 3);
    assert.deepEqual(fills(booleans), fills(numbers));
    assert.deepEqual(booleans.panes[0].domains?.color, [0, 1]);
    assert.deepEqual((await make([false, null])).colorScale?.domain, [0, 0]);
});

test('date colors still use the temporal scale and its offset', async () => {
    const dates = ['2024-01-01', '2024-01-04'];
    const m = await model({
        ...points, color: 'date', instances: { ...points.instances, date: { ...points.instances.date, timeOffset: 3600000 } },
    }, dates.map((date, i) => ({ x: i, y: i, date })));
    assert.deepEqual(m.colorScale?.domain, dates.map(date => Date.parse(date) + 3600000));
});

test('an observation excluded before the box summary is reported once and stays in the export', async () => {
    const spec: WorksheetSpec = { ...points, mark: 'boxplot', columns: field('region') };
    const input = [1, '3', 5, '', 'bad', null].map(y => ({ region: 'A', y }));
    const plan = compileWorksheet(spec);
    const results = await executePlan(plan, reference(input));
    const m = buildModel(plan, results);
    assert.equal(m.panes[0].marks[0].box!.count, 3);
    assert.equal(m.panes[0].marks[0].box!.median, 3);
    assert.deepEqual(m.warnings?.map(({ axis, field, reason, count }) => [axis, field, reason, count]),
        [['y', 'y', 'missing', 2], ['y', 'y', 'invalid-number', 1]]);
    assert.match(tableToCSV(resultTables(plan, results)[0]), /bad/);
    await assert.rejects(model(spec, [{ region: 'B', y: 'bad' }]), /Continuous field Y.*not a number: bad/);
});

test('numeric strings locate box groups and a bad coordinate is counted on each affected axis', async () => {
    const spec: WorksheetSpec = { ...points, mark: 'boxplot' };
    const m = await model(spec, [
        { x: '1', y: '2' }, { x: '1', y: 4 }, { x: '3', y: '8' }, { x: '3', y: 10 },
        { x: 'bad', y: 1000 }, { x: 'bad', y: null }, { x: '55', y: ' ' },
    ]);
    const boxes = m.panes[0].marks.filter(p => p.box);
    assert.deepEqual(boxes.map(p => [p.record.x, p.box!.median, p.box!.count]), [['1', 3, 2], ['3', 9, 2]]);
    assert.deepEqual(m.warnings!.map(w => [w.axis, w.reason, w.count]), [['x', 'invalid-number', 2], ['y', 'missing', 2]]);
    assert.ok(m.panes[0].xDomain![1] < 55 && m.panes[0].yDomain![1] < 1000);
    assert.ok(fullScene(m).items.some(p => p.selection?.predicates.some(q => q.field === 'x' && q.value === '3')));
});
