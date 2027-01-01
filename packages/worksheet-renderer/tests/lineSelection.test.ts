import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lightTheme } from '../src/color';
import { buildScene, type Scene } from '../src/scene';
import { concat, field, nest, type Row, type WorksheetSpec } from '../src/types';
import { exportVegaSpec, sceneData } from '../src/vegaBackend';
import { fields, fullScene, model } from './helpers';

const base: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'line',
    instances: fields(['region', 'city', 'year', 'period', 'color', 'name'], { sum: ['value', 'sum'], mean: ['value', 'mean'] }),
    rows: field('sum'), columns: field('period'),
};
const strokes = (scene: Scene) => [...sceneData(scene).values()].flat().filter(p => p.kind === 'path' && p.selection);

test('a line selects the pane and series while its points still select individual observations', async () => {
    const rows: Row[] = [];
    for (const region of ['East', 'West']) for (const year of [2024, 2025]) for (const color of ['A', 'B']) {
        for (const name of [null, 'null']) for (const period of [1, 2]) rows.push({ region, city: 'Springfield', year, period, color, name, value: period });
    }
    const sheet = await model({
        ...base, rows: nest(field('region'), field('city'), concat(field('sum'), field('mean'))),
        columns: nest(field('year'), field('period')), color: 'color', detail: ['name'],
    }, rows);
    const scene = fullScene(sheet);
    const lines = strokes(scene);
    assert.equal(lines.length, 32);
    assert.equal(new Set(lines.map(p => p.selection!.id)).size, lines.length);
    const hit = lines[0].selection!;
    const group = { region: 'East', city: 'Springfield', year: 2024, color: 'A', name: null };
    assert.deepEqual(hit.values, group);
    assert.deepEqual(Object.fromEntries(hit.predicates.map(p => [p.field, p.value])), group);
    assert.deepEqual(hit.rowPath.map(p => p.value), ['East', 'Springfield']);
    assert.deepEqual(hit.columnPath.map(p => p.value), [2024]);
    const select = (id: string) => buildScene(sheet, { x: 0, y: 0, width: sheet.width, height: sheet.height }, { selected: new Set([id]) });
    const active = select(hit.id);
    assert.deepEqual(strokes(active).filter(p => p.opacity === undefined).map(p => p.selection!.id), [hit.id]);
    const points = active.items.filter(p => p.kind === 'symbol' && p.opacity === undefined && p.selection).map(p => p.selection!);
    assert.deepEqual(points.map(p => p.values.period), [1, 2]);
    assert.ok(points.every(p => p.paneId === hit.paneId && p.id !== hit.id && p.predicates.some(f => f.field === 'period')));
    const point = select(points[0].id);
    assert.deepEqual(point.items.filter(p => p.kind === 'symbol' && p.selection && p.opacity === undefined).map(p => p.selection!.id), [points[0].id]);
    assert.deepEqual(strokes(point).filter(p => p.opacity === undefined).map(p => p.selection!.id), [hit.id]);
});

test('raw line selection omits positional, tooltip and measure fields and never ships in a standalone spec', async () => {
    const sheet = await model({
        ...base, shareRawRows: true, instances: { ...base.instances, value: { id: 'value', field: 'value', label: 'Value', display: 'continuous' } },
        rows: field('value'), color: 'value', tooltip: ['name'],
    }, [{ period: 1, value: 2, name: 'one' }, { period: 2, value: 5, name: 'two' }]);
    const scene = fullScene(sheet);
    const lines = strokes(scene);
    assert.equal(lines.length, 1);
    assert.deepEqual(lines[0].selection!.predicates, []);
    assert.deepEqual(lines[0].selection!.values, {});
    assert.deepEqual(scene.items.filter(p => p.selection).map(p => p.selection!.values.value), [2, 5]);
    lines[0].selection!.values.hidden = 'private field';
    const spec = exportVegaSpec(scene);
    assert.ok(!JSON.stringify(spec).includes('private field'));
    const paths = spec.data!.find(d => d.name === 'body_path')!;
    assert.ok('values' in paths && Array.isArray(paths.values) && paths.values.some(p => p.path === lines[0].path));
});

test('isolated points, gaps, grid lines and area outlines cannot trigger a line selection', async () => {
    const gap = [{ period: 1, value: 2 }, { period: 2, value: null }, { period: 3, value: 4 }];
    assert.equal(strokes(fullScene(await model(base, gap))).length, 0);
    assert.equal(strokes(fullScene(await model({ ...base, mark: 'area' }, [gap[0], gap[2]]))).length, 0);
    const m = await model(base, [...gap, { period: 4, value: 6 }]);
    const line = buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }, { theme: { ...lightTheme, gridDash: [2, 2] } });
    assert.ok(line.items.some(p => p.kind === 'path' && p.under));
    assert.equal(strokes(line).length, 1);
});

test('series reuse dimension channels once and skip invisible strokes even when the axes are transposed', async () => {
    const rows = ['A', 'B'].flatMap(color => [1, 2].map(period => ({ period, color, value: period })));
    const spec = { ...base, columns: field('sum'), rows: field('period'), size: 'color', opacity: 'color' };
    const lines = strokes(fullScene(await model(spec, rows)));
    assert.deepEqual(lines.map(p => p.selection!.predicates), [
        [{ field: 'color', value: 'A' }], [{ field: 'color', value: 'B' }],
    ]);
    const hidden = await model({ ...spec, scales: { opacity: { range: [0, 0] } } }, rows);
    assert.equal(strokes(fullScene(hidden)).length, 0);
});
