import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet } from '../src/compiler';
import { buildScene } from '../src/scene';
import { field, type WorksheetSpec } from '../src/types';
import { fields, fullScene, model } from './helpers';

const single: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, rows: { kind: 'empty' }, columns: { kind: 'empty' },
    instances: { ...fields(['region']), value: { id: 'value', field: 'v', label: 'Value', display: 'continuous' } },
    mark: 'text', text: 'value',
};
const records = (...values: (number | null)[]) => values.map(v => ({ v }));

test('unpositioned text keeps duplicate raw observations in order and scrolls without synthetic headers', async () => {
    const sheet = await model(single, records(4, 4, 2, 3));
    assert.deepEqual(sheet.rows.levels, []);
    assert.deepEqual(sheet.rows.captions, []);
    assert.equal(sheet.panes.length, 1);
    assert.deepEqual(fullScene(sheet).items.filter(p => p.selection).map(p => p.text), ['4', '4', '2', '3']);
    const { size } = sheet.rows.leaves[0];
    const page = buildScene(sheet, { x: 0, y: 2 * size, width: sheet.width, height: sheet.height - 2 * size });
    assert.deepEqual(page.items.filter(p => p.selection).map(p => p.text), ['2', '3']);
});

test('a bar or area can use an unpositioned cell, and only a positioned area needs a measure', async () => {
    for (const mark of ['bar', 'area'] as const) {
        const spec = { ...single, mark, text: undefined, color: 'region', stack: 'normalize' as const };
        const scene = fullScene(await model(spec, [{ region: 'East' }, { region: 'West' }]));
        const cells = scene.items.filter(p => p.selection);
        assert.equal(cells.length, 2);
        assert.ok(cells.every(p => p.kind === 'rect' && p.width! > 0 && p.height! > 0));
        assert.throws(() => compileWorksheet({ ...spec, color: undefined }), /one measure axis/);
        const oneAxis = { ...spec, rows: field('region') };
        if (mark === 'area') assert.throws(() => compileWorksheet(oneAxis), /one measure axis/);
        else assert.doesNotThrow(() => compileWorksheet(oneAxis));
    }
});

test('a radius measure stacks full rings, or draws from zero with stacking disabled', async () => {
    const radius = { ...single, mark: 'arc' as const, text: undefined, radius: 'value' };
    const raw = records(2, 1, 1);
    const unstacked = await model({ ...radius, stack: false }, raw);
    assert.deepEqual(unstacked.panes[0].marks.map(m => [m.start, m.end]), [[0, 1], [0, .5], [0, .5]]);
    const signed = await model(radius, records(3, -1, 0, null));
    const marks = fullScene(signed).items.filter(p => p.selection);
    assert.equal(marks.length, 3);
    assert.deepEqual(signed.panes[0].marks.slice(0, 3).map(m => [m.start, m.end]), [[.25, 1], [0, .25], [1, 1]]);
    assert.ok(marks.every(p => !/NaN|Infinity|Share/.test(p.path! + p.tooltip!)));
    assert.equal(marks[2].path, 'M0,0Z');
    const invalid = { ...radius.instances.region, aggregate: 'sum' as const };
    assert.throws(() => compileWorksheet({ ...radius, radius: 'region', instances: { ...radius.instances, region: invalid } }), /numeric radius/);
});

test('standalone text expands for a long total or name unless the host sets a width', async () => {
    const total = await model(single, records(12642501.91));
    const text = (m: typeof total) => fullScene(m).items.find(p => p.selection)?.text;
    assert.equal(text(total), total.format.number(12642501.91));
    const name = 'International operations and regional partnerships';
    const label = { ...single, text: 'region' };
    assert.equal(text(await model(label, [{ region: name }])), name);
    const fixed = await model({ ...label, band: { width: 64 } }, [{ region: name }]);
    assert.equal(fixed.columns.size, 64);
    assert.notEqual(text(fixed), name);
});

test('larger unstacked discs paint first without changing the source rows', async () => {
    const spec = { ...single, mark: 'arc' as const, text: undefined, radius: 'value', stack: false };
    const input = records(1, 3, 2);
    const m = await model(spec, input);
    assert.deepEqual(m.panes[0].marks.map(mark => mark.end), [1, 2 / 3, 1 / 3]);
    assert.deepEqual(input, records(1, 3, 2));
});
