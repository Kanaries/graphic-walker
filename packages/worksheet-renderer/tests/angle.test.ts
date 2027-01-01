import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet } from '../src/compiler';
import { field, type WorksheetSpec } from '../src/types';
import { sceneToSVG } from '../src/vegaBackend';
import { fields, fullScene, model } from './helpers';

const pie: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'arc', angle: 'category', color: 'category',
    rows: { kind: 'empty' }, columns: { kind: 'empty' },
    instances: {
        ...fields(['category', 'region']),
        date: { id: 'date', field: 'date', label: 'Date', display: 'discrete', scale: 'time' },
    },
};

test('nominal sectors use lexical order, share their legend order and keep the original drawing order', async () => {
    const input = ['7', '20', 'a', null, 'A'];
    const m = await model(pie, input.map(category => ({ category })));
    assert.deepEqual(m.colors, [null, '20', '7', 'A', 'a']);
    assert.deepEqual(m.legends[0].entries.map(entry => entry.label), ['(null)', '20', '7', 'A', 'a']);
    const slices = m.panes[0].marks;
    assert.deepEqual(slices.map(mark => mark.record.category), input);
    assert.deepEqual(slices.map(mark => mark.start), [.4, .2, .8, 0, .6]);
    const marks = fullScene(m).items.filter(p => p.selection);
    assert.ok(marks.every(p => !p.tooltip!.includes('Share')));
    assert.deepEqual(marks[3].selection!.predicates, [{ field: 'category', value: null }]);
    const svg = await sceneToSVG(fullScene(m));
    assert.doesNotMatch(svg, /NaN|Infinity/);
    assert.match(svg, />20</);
});

test('the category has one angular position across cells and a lone category occupies a full turn', async () => {
    const data = [{ region: 'E', category: 'A' }, { region: 'E', category: 'B' }, { region: 'W', category: 'B' }];
    const facets = await model({ ...pie, rows: field('region') }, data);
    assert.deepEqual(facets.panes.flatMap(pane => pane.marks.map(m => [m.row, m.start, m.end])), [[0, 0, .5], [0, .5, 1], [1, .5, 1]]);
    const single = await model({ ...pie, color: undefined }, data.slice(0, 1));
    assert.deepEqual(single.panes[0].marks.map(m => [m.start, m.end]), [[0, 1]]);
    assert.equal(fullScene(single).items.filter(p => p.selection)[0].path!.match(/A/g)!.length, 2);
});

test('dates map elapsed time to a turn without restacking overlapping colors', async () => {
    const data = [
        { date: '2024-02-02', category: 'C' }, { date: '2024-02-01', category: 'B' },
        { date: '2024-02-05', category: 'A' }, { date: '2024-02-02', category: 'A' },
    ];
    const m = await model({ ...pie, angle: 'date' }, data);
    assert.deepEqual(m.panes[0].marks.map(mark => [mark.start, mark.end]), [[0, .25], [0, 0], [0, 1], [0, .25]]);
    const slices = fullScene(m).items.filter(p => p.selection);
    assert.equal(slices[0].path, slices[3].path);
    assert.notEqual(slices[0].fill, slices[3].fill);
    assert.match(slices[0].tooltip!, /Date: Feb 2, 2024/);
    assert.doesNotMatch(slices[0].tooltip!, /Share/);
    assert.deepEqual(slices[0].selection!.values, data[0]);
});

test('an aggregate still requires a numeric angle', () => {
    const invalid = { ...pie.instances.category, aggregate: 'sum' as const };
    assert.throws(() => compileWorksheet({ ...pie, color: undefined, instances: { ...pie.instances, category: invalid } }), /numeric angle/);
});

test('drilled periods span their own calendar intervals and leave gaps for missing periods', async () => {
    const date = { ...pie.instances.date, timeUnit: 'month' as const, timeOffset: -8 * 3_600_000 };
    const spec = { ...pie, angle: 'date', instances: { ...pie.instances, date } };
    const rows = ['01', '02', '04'].map((month, i) => ({ date: '2024-' + month + '-01T08:00:00Z', category: String(i) }));
    const m = await model(spec, rows);
    assert.deepEqual(m.panes[0].marks.map(k => [k.start, k.end]), [[0, 31 / 121], [31 / 121, 60 / 121], [91 / 121, 1]]);
    assert.equal(fullScene(m).items.filter(p => p.selection).length, 3);
    const one = await model(spec, rows.slice(1, 2));
    assert.deepEqual(one.panes[0].marks.map(k => [k.start, k.end]), [[0, 1]]);
});

test('the angle domain starts at the first bin, including a filtered single bin', async () => {
    const bin = { ...pie.instances.category, scale: 'bin' as const };
    const spec = { ...pie, color: undefined, instances: { ...pie.instances, category: bin } };
    const rows = [20, 40, 70].map(low => ({ category: [low, low + 10] }));
    assert.deepEqual((await model(spec, rows)).panes[0].marks.map(k => [k.start, k.end]), [[0, .2], [.4, .6], [1, 1.2]]);
    const one = await model(spec, rows.slice(1, 2));
    assert.deepEqual(one.panes[0].marks.map(k => [k.start, k.end]), [[0, 1]]);
    assert.equal(fullScene(one).items.filter(p => p.selection).length, 1);
});

test('a later date sliver does not hide the label in the visible part of a full disc', async () => {
    const m = await model({ ...pie, angle: 'date', text: 'category' }, [
        { category: 'start', date: 0 }, { category: 'full', date: 100 }, { category: 'sliver', date: 2 },
    ]);
    const labels = fullScene(m).items.filter(p => p.layer === 'body' && p.kind === 'text');
    assert.deepEqual(labels.map(p => p.text), ['full']);
});
