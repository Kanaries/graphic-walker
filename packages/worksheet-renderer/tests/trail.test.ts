import { test } from 'node:test';
import assert from 'node:assert/strict';
import { field, type WorksheetSpec } from '../src/types';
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
const radii = (path: string) => [...path.matchAll(/A([0-9.]+),/g)].map(m => Number(m[1]));

test('a trail follows dates and gives every point its own width and tooltip in a single filled path', async () => {
    const scene = fullScene(await model(spec, data));
    const lines = outlines(scene);
    assert.equal(lines.length, 1);
    // Each segment ends with the cap at its second point, then the cap at its first.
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
        assert.match(path, /^M.*A2,2 .*Z$/);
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
