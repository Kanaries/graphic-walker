import { test } from 'node:test';
import assert from 'node:assert/strict';
import { field, type WorksheetSpec } from '../src/types';
import { buildScene } from '../src/scene';
import { trailPath } from '../src/trail';
import { sceneToSVG } from '../src/vegaBackend';
import { fields, fullScene, model } from './helpers';

const spec: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'trail', columns: field('date'), rows: field('sales'), size: 'weight',
    instances: {
        ...fields(['region', 'category'], { sales: ['sales', 'sum'], weight: ['weight', 'sum'] }),
        date: { id: 'date', field: 'date', label: 'Date', display: 'continuous', scale: 'time' },
    },
};
const data = [
    { date: Date.UTC(2024, 3, 1), sales: 16, weight: 11, category: 'C' },
    { date: Date.UTC(2024, 0, 1), sales: 36, weight: 12, category: 'A' },
    { date: Date.UTC(2024, 1, 1), sales: 23, weight: 70, category: 'B' },
];
const outlines = (scene: ReturnType<typeof fullScene>) => scene.items.filter(p => p.layer === 'body' && p.kind === 'shape');
// Each pair of cubics describes a cap. Its endpoints span the diameter.
const radii = (path: string) => path.split(/[MLZ]/).filter(Boolean).map(cap => {
    const all = cap.split(/[C ]/).map(v => v.split(',').map(Number));
    const [x, y] = all[0], [endX, endY] = all[all.length - 1];
    return Math.round(Math.hypot(x - endX, y - endY) * 5000) / 10000;
});

test('a trail follows dates and gives every point its own width and tooltip in a single filled path', async () => {
    const scene = fullScene(await model(spec, data));
    const lines = outlines(scene);
    assert.equal(lines.length, 1);
    // Each segment traces its second cap before its first.
    assert.deepEqual(radii(lines[0].path!), [2, .3429, .3143, 2]);
    const targets = scene.items.filter(p => p.selection).sort((a, b) => a.x - b.x);
    assert.deepEqual(targets.map(p => p.selection!.values.__ws_weight), [12, 70, 11]);
    assert.ok(targets.every(p => p.fill === 'transparent' && p.tooltip?.includes('WEIGHT')));
    const svg = await sceneToSVG(scene);
    assert.ok(svg.includes(lines[0].path!));
});

test('nominal size varies within each color series and explicit size bounds scale the vertices', async () => {
    const both = ['East', 'West'].flatMap(region => data.map(row => ({ ...row, region })));
    const scene = fullScene(await model({ ...spec, size: 'category', color: 'region' }, both));
    const paths = outlines(scene);
    assert.equal(paths.length, 2);
    assert.notEqual(paths[0].fill, paths[1].fill);
    for (const p of paths) assert.deepEqual(radii(p.path!), [1.25, .5, 2, 1.25]);
    const custom = outlines(fullScene(await model({ ...spec, scales: { size: { range: [1, 3] } } }, data)));
    assert.deepEqual(radii(custom[0].path!), [1.5, .6714, .6571, 1.5]);
});

test('coincident points, a lone point, zero-width ends and clipping have finite geometry', () => {
    const start = { x: 5, y: 3, width: 4 };
    for (const sequence of [[start], [start, start], [start, { x: 8, y: 3, width: 0 }]]) {
        const path = trailPath(sequence);
        assert.match(path, /^M.*C.*Z$/);
        assert.ok(radii(path).includes(2));
        assert.doesNotMatch(path, /NaN|Infinity/);
    }
    const clip = { x0: 0, x1: 10, y0: 0, y1: 6 };
    const crossing = [{ ...start, x: -5 }, { ...start, x: 15 }];
    const path = trailPath(crossing, clip);
    assert.match(path, /^M/);
    for (const pair of path.matchAll(/[ML]([-0-9.]+),([-0-9.]+)/g)) {
        assert.ok(+pair[1] >= 0 && +pair[1] <= 10 && +pair[2] >= 0 && +pair[2] <= 6);
    }
    assert.equal(trailPath(crossing.map(p => ({ ...p, y: 20 })), clip), '');
});

test('a log trail starts at one pixel and an ordinal singleton takes the middle width', async () => {
    const repeated = data.map((row, i) => ({ ...row, category: 'A', weight: i ? 1 : 10 }));
    const logarithmic = fullScene(await model({ ...spec, scales: { size: { type: 'log' } } }, repeated));
    assert.deepEqual(radii(outlines(logarithmic)[0].path!), [.5, .5, 2, .5]);
    const widths = logarithmic.items.filter(p => p.layer === 'legend' && p.kind === 'rect' && p.width === 18).map(p => p.height);
    assert.equal(widths[0], 1);
    assert.equal(widths[widths.length - 1], 4);
    const singleton = fullScene(await model({ ...spec, size: 'category' }, repeated));
    assert.deepEqual(radii(outlines(singleton)[0].path!), [1.25, 1.25, 1.25, 1.25]);
});

test('raw trails retain repeated vertices at the same date and group colors before joining them', async () => {
    const raw: WorksheetSpec = { ...spec, shareRawRows: true, instances: {
        ...spec.instances, sales: { ...spec.instances.sales, aggregate: undefined }, weight: { ...spec.instances.weight, aggregate: undefined },
        tint: { id: 'tint', label: 'Tint', field: 'tint', display: 'continuous' },
    } };
    const a = { ...data[1], tint: 0, weight: 10 };
    const b = { ...a, sales: 5, weight: 20 };
    const c = { ...data[2], tint: 1, weight: 40 };
    const rows = [a, b, a, c];
    const scene = fullScene(await model(raw, rows));
    assert.equal(scene.items.filter(p => p.selection).length, 4);
    assert.deepEqual(radii(outlines(scene)[0].path!), [1, .5, .5, 1, 2, .5]);
    const m = await model({ ...raw, color: 'tint' }, rows);
    const colored = fullScene(m);
    const paths = outlines(colored);
    assert.equal(paths.length, 2);
    assert.notEqual(paths[0].fill, paths[1].fill);
    const firstId = colored.items.find(p => p.selection?.values.tint === 0)!.selection!.id;
    const selected = buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }, { selected: new Set([firstId]) });
    assert.ok(outlines(selected)[0].opacity! > outlines(selected)[1].opacity!);
});

test('a trail with a categorical y axis still connects points in x order', async () => {
    const horizontal = fullScene(await model({ ...spec, columns: field('sales'), rows: field('category') }, data));
    assert.deepEqual(radii(outlines(horizontal)[0].path!), [2, .3143, .3429, 2]);
});

test('a coincident trail segment draws both halves at the arriving vertex width', () => {
    const small = { x: 5, y: 3, width: 2 }, large = { ...small, width: 4 };
    for (const clip of [undefined, { x0: 5, x1: 10, y0: 0, y1: 6 }]) {
        assert.equal(trailPath([small, large], clip), trailPath([large], clip));
        assert.equal(trailPath([large, small], clip), trailPath([small], clip));
    }
});

for (const channel of ['color', 'opacity'] as const) for (const aggregate of [true, false]) {
    test(`trails group by the returned ${channel} measure and vary Size within a path, aggregate = ${aggregate}`, async () => {
        const measures = fields([], { tint: ['tint', 'sum'] });
        const instances = { ...spec.instances, ...measures };
        if (!aggregate) for (const id of ['sales', 'weight', 'tint']) instances[id] = { ...instances[id], aggregate: undefined };
        const scene = fullScene(await model({ ...spec, instances, [channel]: 'tint' }, data.map((row, i) => ({ ...row, tint: i === 1 ? 8 : 4 }))));
        const paths = outlines(scene);
        assert.equal(paths.length, 2);
        const key = channel === 'color' ? 'fill' : 'opacity';
        assert.notEqual(paths[0][key], paths[1][key]);
        assert.equal(scene.items.filter(p => p.selection).length, 3);
    });
}

test('a zero or missing size retains the one-pixel trail, and a trail without Size uses two', async () => {
    const instances = { ...spec.instances, weight: { ...spec.instances.weight, aggregate: undefined }, sales: { ...spec.instances.sales, aggregate: undefined } };
    for (const edge of [0, null]) {
        const rows = data.map((row, i) => ({ ...row, weight: i ? edge : 10 }));
        const scene = fullScene(await model({ ...spec, instances, shareRawRows: true }, rows));
        assert.deepEqual(radii(outlines(scene)[0].path!), [.5, .5, 2, .5]);
        assert.equal(scene.items.filter(item => item.selection).length, 3);
    }
    assert.deepEqual(radii(outlines(fullScene(await model({ ...spec, size: undefined }, data)))[0].path!), [1, 1, 1, 1]);
});

test('only visible trail segments are sent to the viewport, while a full image keeps every segment', async () => {
    const rows = Array.from({ length: 101 }, (_, date) => ({ date, weight: 4, sales: 1 + date % 3 }));
    const m = await model({ ...spec, pane: { width: 2000 } }, rows);
    const path = outlines(buildScene(m, { x: 800, y: 0, width: 320, height: m.height }))[0].path!;
    assert.equal(outlines(fullScene(m))[0].path!.split('M').length - 1, 100);
    assert.ok(path.includes('M') && path.split('M').length < 22);
});
