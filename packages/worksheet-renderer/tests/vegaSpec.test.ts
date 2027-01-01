import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, View } from 'vega';
import type { Primitive, Scene } from '../src/scene';
import { exportVegaSpec, sceneData, sceneToSVG, vegaSpec } from '../src/vegaBackend';
import { field } from '../src/types';
import { fields, fullScene, model } from './helpers';

test('the exported Vega spec renders independently and omits interaction data without modifying the live scene', async () => {
    const sheet = await model({
        kind: 'worksheet', specVersion: 2, instances: fields(['region'], { sales: ['amount', 'sum'] }),
        rows: field('region'), columns: field('sales'), mark: 'bar',
    }, [{ region: 'East', amount: 17 }, { region: 'West', amount: 6 }]);
    const scene = fullScene(sheet);
    const mark = scene.items.find(p => p.selection)!;
    mark.selection!.values.hidden = 'private field';
    mark.tooltip = 'private tooltip';
    const spec = exportVegaSpec(scene);
    assert.ok(!JSON.stringify(spec).includes('private'));
    assert.equal(mark.selection!.values.hidden, 'private field');
    assert.equal(mark.tooltip, 'private tooltip');
    const view = new View(parse(spec), { renderer: 'none' });
    try {
        await view.runAsync();
        assert.equal(view.data('body_rect').length, 2);
        const svg = await view.toSVG();
        assert.match(svg, /East/);
        assert.match(svg, /West/);
    } finally {
        view.finalize();
    }
});

test('only passive body labels let the pointer through and a viewport update clears them', async () => {
    const empty: Scene = {
        width: 100, height: 100, background: 'white', visiblePanes: 1, legend: 'none',
        body: { x0: 0, y0: 0, x1: 100, y1: 100 }, items: [],
    };
    const text: Primitive = { kind: 'text', layer: 'body', x: 10, y: 20, fill: 'black' };
    const scene: Scene = { ...empty, items: [
        { ...text, text: 'Title', tooltip: 'Full title' },
        { ...text, text: 'Label' },
        { ...text, text: 'Value', selection: { id: 'a', paneId: '1', rowPath: [], columnPath: [], predicates: [], values: {} } },
        { ...text, text: 'Header', layer: 'rowHeader' },
    ] };
    const view = new View(parse(vegaSpec(empty)), { renderer: 'none' });
    const update = async (current: Scene) => {
        for (const [name, items] of sceneData(current)) view.data(name, items);
        await view.runAsync();
    };
    try {
        await update(scene);
        assert.deepEqual(view.data('body_label').map(d => d.text), ['Label']);
        assert.deepEqual(view.data('body_text').map(d => d.text), ['Title', 'Value']);
        assert.deepEqual(view.data('rowHeader_text').map(d => d.text), ['Header']);
        await update(empty);
        assert.equal(view.data('body_label').length, 0);
        assert.equal(view.data('body_text').length, 0);
    } finally {
        view.finalize();
    }

    // Exporting mixed text must not split, duplicate or reorder it.
    const svg = await sceneToSVG(scene);
    assert.deepEqual([...svg.matchAll(/<text\b[^>]*>([^<]+)<\/text>/g)].map(m => m[1]), ['Title', 'Label', 'Value', 'Header']);
    const exported = new View(parse(exportVegaSpec(scene)), { renderer: 'none' });
    try {
        await exported.runAsync();
        assert.deepEqual(exported.data('body_text').map(d => d.text), ['Title', 'Label', 'Value']);
    } finally {
        exported.finalize();
    }
});
