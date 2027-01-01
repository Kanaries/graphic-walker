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

test('each unpositioned text row fits the largest font even with a fixed column width', async () => {
    for (const band of [undefined, { width: 180 }]) {
        const spec = { ...single, size: 'value', band, scales: { size: { range: [12, 60] as [number, number] } } };
        const sheet = await model(spec, records(6, 6, 6));
        const labels = fullScene(sheet).items.filter(p => p.selection);
        assert.equal(labels.length, 3);
        for (const [i, label] of labels.entries()) {
            assert.equal(label.fontSize, 60);
            const { size, offset } = sheet.rows.leaves[i];
            assert.ok(label.y - 60 * .85 >= offset && label.y + 60 * .22 <= offset + size);
        }
        const fixed = await model({ ...spec, band: { height: 20 } }, records(6));
        assert.equal(fixed.rows.leaves[0].size, 20);
    }
});

test('larger unpositioned cells leave the smaller selection on top and use the supplied size range', async () => {
    for (const mark of ['rect', 'bar', 'area'] as const) for (const range of [undefined, [4, 16] as [number, number]]) {
        const spec = { ...single, mark, size: 'value', color: 'region', text: undefined, scales: { size: { range } } };
        const input = [{ region: 'A', v: 0 }, { region: 'B', v: 4 }];
        const sheet = await model(spec, input);
        const rects = fullScene(sheet).items.filter(p => p.selection);
        assert.deepEqual(rects.map(p => p.selection!.values.region), ['B', 'A']);
        assert.ok(rects[0].width! > rects[1].width! && rects[0].height! > rects[1].height!);
        if (range) assert.deepEqual(rects.map(p => [p.width, p.height]), [[16, 16], [4, 4]]);
        assert.deepEqual(input.map(row => row.region), ['A', 'B']);
    }
});

test('an unpositioned line uses its width as the diameter of its dot', async () => {
    const spec = { ...single, mark: 'line' as const, text: undefined, size: 'value', scales: { size: { range: [2, 10] as [number, number] } } };
    const dots = fullScene(await model(spec, records(0, 4))).items.filter(p => p.selection);
    assert.deepEqual(dots.map(p => p.size).sort((a, b) => a! - b!), [4, 100]);
});

test('a long free-text record cannot move shorter rows outside the initial viewport', async () => {
    const long = 'Long record '.repeat(1400);
    const m = await model({ ...single, text: 'region' }, [{ region: 'Hello' }, { region: long }, { region: 'World' }]);
    const page = buildScene(m, { x: 0, y: 0, width: 320, height: m.height });
    const lines = page.items.filter(p => p.selection);
    assert.equal(lines.length, 3);
    assert.ok(lines.every(p => p.x >= 0 && p.x < 120));
    assert.equal(lines[0].text, 'Hello');
    assert.ok(lines[1].text!.endsWith('…'));
    assert.equal(lines[1].selection!.values.region, long);
    assert.equal(lines[2].text, 'World');
});
