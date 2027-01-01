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
