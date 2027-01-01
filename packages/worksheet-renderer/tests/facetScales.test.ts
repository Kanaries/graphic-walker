import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { metrics } from '../src/layout';
import { buildModel } from '../src/model';
import { buildScene } from '../src/scene';
import { field, nest, type WorksheetSpec } from '../src/types';
import { sceneToSVG } from '../src/vegaBackend';
import { axesAt } from '../src/zoom';
import { fields, fullScene, model, reference } from './helpers';

const instances = fields(['region', 'category'], { sales: ['sales', 'sum'], cost: ['cost', 'sum'] });
const data = [
    { region: 'East', category: 'A', sales: 30, cost: 8 },
    { region: 'East', category: 'B', sales: 15, cost: 4 },
    { region: 'West', category: 'A', sales: 15, cost: 1 },
];

for (const axis of ['x', 'y'] as const) test('a separate ' + axis + ' scale per facet positions both maxima at the end and labels each domain', async () => {
    const members = nest(field('region'), field('category'));
    const vertical = axis === 'y';
    const spec: WorksheetSpec = {
        kind: 'worksheet', specVersion: 2, instances, mark: 'point',
        rows: vertical ? field('sales') : members, columns: vertical ? members : field('sales'),
        scaleScope: vertical ? { rows: 'pane' } : { columns: 'pane' },
    };
    const key = vertical ? 'yDomain' : 'xDomain';
    const m = await model(spec, data);
    assert.deepEqual(m.panes.map(p => p[key]), [[0, 30], [0, 15]]);
    const shared = await model({ ...spec, scaleScope: 'shared' }, data);
    assert.deepEqual(shared.panes.map(p => p[key]), [[0, 30], [0, 30]]);
    const scene = fullScene(m);
    const points = scene.items.filter(p => p.selection);
    assert.equal(points.length, 3);
    const leaf = (vertical ? m.rows : m.columns).leaves[0];
    const end = vertical ? m.frame.top + metrics.scalePadEnd : m.frame.left + leaf.size - metrics.scalePadEnd;
    const start = vertical ? m.frame.top + leaf.size - metrics.scalePadStart : m.frame.left + metrics.scalePadStart;
    assert.deepEqual(points.map(p => p[axis]), [end, (start + end) / 2, end]);
    const labels = scene.items.filter(p => p.text === '0');
    assert.equal(labels.length, 2);
    assert.equal(labels.filter(p => p.layer === 'body').length, 1);
    if (vertical) {
        // The tick stays on zero while the text clears the frozen strip.
        assert.equal(scene.items.filter(p => p.y === start && p.width === 4 && p.height === 1).length, 2);
        assert.ok(labels.every(p => p.y === start - 2 && p.y + 3 < scene.body.y1));
    } else assert.ok(labels.every(p => p.x === start));
    const svg = await sceneToSVG(scene);
    assert.equal(svg.match(/>SALES<\/text>/g)?.length, 2);
    const viewport = { x: 0, y: 0, width: m.width, height: m.height };
    const hit = points.map(p => axesAt(m, scene.body, viewport, p.x, p.y)[axis]!);
    assert.deepEqual(hit.map(p => p.leaf.scale!.domain[1]), [30, 30, 15]);
    assert.equal(hit[0].leaf.scale!.key, hit[1].leaf.scale!.key);
    assert.notEqual(hit[0].leaf.scale!.key, hit[2].leaf.scale!.key);
    // The gap reserved for the second axis must not zoom the adjacent pane.
    const between = vertical ? m.columns.groups[1].offset - 1 : m.rows.groups[1].offset - 1;
    assert.deepEqual(axesAt(m, scene.body, viewport, vertical ? m.frame.left + between : points[0].x, vertical ? points[0].y : m.frame.top + between), {});
});

test('pane zoom, scrolling and fitting use the populated intersection, including on a sparse grid', async () => {
    const spec: WorksheetSpec = {
        kind: 'worksheet', specVersion: 2, instances, mark: 'point', scaleScope: 'pane', fit: 'both',
        columns: nest(field('region'), field('cost')), rows: nest(field('category'), field('sales')),
    };
    const plan = compileWorksheet(spec), results = await executePlan(plan, reference(data));
    const target = { width: 660, height: 440 };
    const m = buildModel(plan, results, target);
    assert.equal(m.width, target.width);
    assert.equal(m.height, target.height);
    assert.equal(m.panes.length, 3);
    assert.deepEqual(m.panes.map(p => [p.xDomain[1], p.yDomain[1]]), [[8, 30], [4, 15], [1, 15]]);
    const zoom = { [m.panes[0].yAxis!.scale!.key!]: [10, 20] as const };
    const changed = buildModel(plan, results, target, undefined, zoom);
    assert.deepEqual(changed.panes.map(p => p.yDomain), [[10, 20], [0, 15], [0, 15]]);
    assert.equal(fullScene(changed).items.filter(p => p.selection).length, 2);
    const viewport = { ...target, x: m.columns.groups[1].offset, y: 0, height: m.frame.top + m.rows.groups[0].size + m.frame.bottom };
    const scene = buildScene(m, viewport);
    assert.equal(scene.visiblePanes, 1);
    const point = scene.items.find(p => p.selection)!;
    const axes = axesAt(m, scene.body, viewport, point.x, point.y);
    assert.deepEqual(axes.x?.leaf.scale!.domain, [0, 1]);
    assert.deepEqual(axes.y?.leaf.scale!.domain, [0, 15]);
    assert.ok(scene.items.some(p => p.layer === 'rowHeader' && p.text === 'SALES'));
    assert.ok(scene.items.some(p => p.layer === 'xAxis' && p.text === 'COST'));
});

test('a narrow fit target keeps positive intervals when the axis strips alone exceed the window', async () => {
    const plan = compileWorksheet({
        kind: 'worksheet', specVersion: 2, instances, mark: 'point', scaleScope: 'pane', fit: 'both',
        columns: nest(field('region'), field('cost')), rows: nest(field('category'), field('sales')),
    });
    const m = buildModel(plan, await executePlan(plan, reference(data)), { width: 100, height: 80 });
    assert.ok(m.columns.leaves.every(leaf => leaf.size >= metrics.slotMinWidth));
    assert.ok(m.rows.leaves.every(leaf => leaf.size >= metrics.slotMinHeight));
    assert.equal(fullScene(m).items.filter(p => p.selection).length, 3);
});

test('fitting many discrete members reserves only the local axis strips', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ region: Math.floor(i / 25), category: i % 25, sales: (i + 1) * 30 }));
    const plan = compileWorksheet({
        kind: 'worksheet', specVersion: 2, instances, mark: 'point', scaleScope: { rows: 'pane' }, fit: 'both',
        columns: nest(field('region'), field('category')), rows: field('sales'),
    });
    const results = await executePlan(plan, reference(rows));
    const m = buildModel(plan, results, { width: 900, height: 420 });
    assert.ok(Math.abs(m.width - 900) < 1e-6);
    assert.equal(fullScene(m).items.filter(p => p.selection).length, 100);
    const tight = buildModel(plan, results, { width: 100, height: 420 });
    assert.ok(tight.columns.leaves.every(leaf => leaf.size >= 12));
    const stretch = buildModel({ ...plan, spec: { ...plan.spec, fit: undefined, stretch: 'both' } }, results, { width: 900, height: 540, scrollbar: 16 });
    assert.ok(stretch.width > 900);
    assert.equal(stretch.height, 524);
    assert.equal(stretch.panes[3].yAxis?.size, stretch.rows.leaves[0].size);
    assert.equal(stretch.panes[3].yDomain[1], 3000);
});
