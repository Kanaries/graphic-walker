import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, View } from 'vega';
import { exportVegaSpec } from '../src/vegaBackend';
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
