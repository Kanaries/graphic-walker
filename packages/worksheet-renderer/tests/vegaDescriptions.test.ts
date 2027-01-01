import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, View } from 'vega';
import { buildScene, type Scene } from '../src/scene';
import { field } from '../src/types';
import { exportVegaSpec, sceneData, sceneToSVG, vegaSpec } from '../src/vegaBackend';
import { fields, fullScene, model } from './helpers';

const base = {
    kind: 'worksheet', specVersion: 2, instances: fields(['region', 'product'], { sales: ['amount', 'sum'] }),
    rows: field('region'), columns: field('sales'),
} as const;
const data = [{ region: 'East', amount: 17 }, { region: 'West', amount: 6 }];
const labels = (svg: string) => [...svg.matchAll(/aria-label="([^"]*)"/g)].map(match => match[1].replace(/&#xA;/g, '\n'));

async function live(scene: Scene) {
    const view = new View(parse(vegaSpec(scene)), { renderer: 'none' });
    try { return labels(await view.toSVG()); }
    finally { view.finalize(); }
}

test('live SVG describes the values on data marks exactly once, excluding guides and passive labels', async () => {
    for (const mark of ['bar', 'rect', 'tick', 'circle', 'point', 'line', 'area', 'trail', 'text', 'arc'] as const) {
        const spec = mark === 'arc' ? { ...base, mark, angle: 'sales', color: 'region', rows: { kind: 'empty' }, columns: { kind: 'empty' } } as const
            : { ...base, mark, text: 'sales' };
        const scene = fullScene(await model(spec, data));
        const expected = scene.items.filter(item => item.selection).map(item => item.tooltip);
        assert.equal(expected.length, 2, mark);
        assert.deepEqual(await live(scene), expected, mark);
    }
});

test('a box is one observation, while outliers and distinct rows with the same selection id remain separate', async () => {
    const rows = [0, 2, 3, 4, 5, 6, 30].map((amount, product) => ({ region: 'West', product, amount }));
    const scene = fullScene(await model({ ...base, mark: 'boxplot', detail: ['product'] }, rows));
    const marks = scene.items.filter(item => item.selection);
    const box = marks.find(item => item.kind === 'rect')!;
    const outlier = marks.find(item => item.kind === 'symbol')!;
    assert.ok(marks.length > 2);
    // Make the second row before Vega assigns its internal id to the first tuple.
    const repeated = { ...box, selection: { ...box.selection! } };
    assert.deepEqual(await live(scene), [box.tooltip, outlier.tooltip]);
    assert.deepEqual(await live({ ...scene, items: [box, repeated] }), [box.tooltip, box.tooltip]);
});

test('a live view describes only the current window, including partially visible bars and excluding invisible or superseded values', async () => {
    const rows = Array.from({ length: 48 }, (_, i) => ({ region: 'Region ' + (100 + i), amount: i + 1 }));
    const sheet = await model({ ...base, mark: 'line' }, rows);
    const first = buildScene(sheet, { x: 0, y: 0, width: sheet.width, height: 160 });
    const last = buildScene(sheet, { x: 0, y: sheet.height - 160, width: sheet.width, height: 160 });
    const empty = { ...first, items: [] };
    const view = new View(parse(vegaSpec(empty)), { renderer: 'none' });
    try {
        for (const scene of [first, last, empty]) {
            for (const [name, items] of sceneData(scene)) view.data(name, items);
            await view.runAsync();
            const expected = scene.items.filter(item => item.selection && item.y >= scene.body.y0 && item.y <= scene.body.y1);
            if (scene !== empty) assert.ok(expected.length > 0 && expected.length < rows.length);
            assert.deepEqual(labels(await view.toSVG()), expected.map(item => item.tooltip));
        }
    } finally { view.finalize(); }

    const scene = fullScene(await model({ ...base, mark: 'bar' }, data));
    const [east, west] = scene.items.filter(item => item.selection);
    const body = { ...scene.body, x0: east.x + east.width! / 2 };
    assert.deepEqual(await live({ ...scene, body, items: [east, { ...west, opacity: 0 }] }), [east.tooltip]);
});

test('live descriptions are formatted display text and never copy hidden columns or interaction data into static exports', async () => {
    const scene = fullScene(await model({ ...base, mark: 'bar' }, data));
    const mark = scene.items.find(item => item.selection)!;
    mark.selection!.values.hidden = 'private column';
    mark.tooltip = '数值 & <17> "private tooltip"';
    const displayed = await live(scene);
    assert.match(displayed[0], /数值 &amp; &lt;17&gt; &quot;private tooltip&quot;/);
    assert.doesNotMatch(displayed.join(), /private column/);
    assert.doesNotMatch(await sceneToSVG(scene), /private|aria-label=/);
    assert.doesNotMatch(JSON.stringify(exportVegaSpec(scene)), /private|description/);
});
