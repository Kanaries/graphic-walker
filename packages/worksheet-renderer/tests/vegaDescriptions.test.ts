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

test('a partly scrolled pie describes only slices intersecting the window, in either scroll direction', async () => {
    const rows = ['East', 'West'].flatMap(region => ['A', 'B', 'C', 'D'].map(product => ({ region, product, amount: 1 })));
    for (const horizontal of [false, true]) {
        const empty = { kind: 'empty' } as const;
        const sheet = await model({ ...base, mark: 'arc', color: 'product', angle: 'sales',
            rows: horizontal ? empty : field('region'), columns: horizontal ? field('region') : empty }, rows);
        const quarter = sheet.panes[0].marks.filter(m => m.record.region === 'East').sort((a, b) => a.sector!.start - b.sector!.start);
        const products = (s: string[]) => s.filter(label => label.includes('region: East')).map(label => label.match(/product: (.)/)![1]).sort();
        const step = (horizontal ? sheet.columns : sheet.rows).leaves[0].size;
        const offset = step / 2 + 10;
        const scrolled = buildScene(sheet, { x: horizontal ? offset : 0, y: horizontal ? 0 : offset,
            width: horizontal ? sheet.width - offset : sheet.width, height: horizontal ? sheet.height : sheet.height - offset });
        assert.deepEqual(products(await live(scrolled)), (horizontal ? [0, 1] : [1, 2]).map(i => quarter[i].record.product).sort());
        const scene = fullScene(sheet);
        const [slice] = scene.items.filter(item => item.selection);
        const body = horizontal ? { ...scene.body, x1: slice.x - 10 } : { ...scene.body, y1: slice.y - 10 };
        assert.deepEqual(products(await live({ ...scene, body })), (horizontal ? [2, 3] : [0, 3]).map(i => quarter[i].record.product).sort());
    }
});

test('a pie centre inside the window does not expose hidden rings, empty slices or a clipped corner', async () => {
    const sheet = await model({ ...base, mark: 'arc', rows: { kind: 'empty' }, columns: { kind: 'empty' }, angle: 'sales', radius: 'sales',
        scales: { radius: { range: [30, 60] }, theta: { range: [0, Math.PI / 2] } } }, [{ amount: 1 }]);
    const scene = fullScene(sheet);
    const [slice] = scene.items.filter(item => item.selection);
    const { x, y } = slice;
    const window = (x0: number, y0: number, x1: number, y1: number) =>
        live({ ...scene, body: { x0: x + x0, y0: y + y0, x1: x + x1, y1: y + y1 } });
    assert.deepEqual(await window(-80, -4, 4, 80), []);
    assert.deepEqual(await window(50, -60, 60, -50), []);
    assert.deepEqual(await window(30, -40, 40, -30), [slice.tooltip]);
    const flat = fullScene(await model({ ...base, mark: 'arc', rows: { kind: 'empty' }, columns: { kind: 'empty' },
        angle: 'sales', scales: { theta: { range: [0, 0] } } }, data));
    assert.deepEqual(await live(flat), []);
});

test('large filled and outlined symbols remain readable at the visible edge but not in a clipped corner', async () => {
    for (const mark of ['circle', 'point'] as const) {
        const scene = fullScene(await model({ ...base, mark, size: 'sales', scales: { size: { range: [1600, 1600] } } }, data));
        const [item] = scene.items.filter(p => p.selection);
        const at = (dx: number, dy: number, symbol?: string) =>
            live({ ...scene, items: [{ ...item, symbol, x: scene.body.x0 - dx, y: scene.body.y0 - dy }] });
        assert.deepEqual(await at(19, -15), [item.tooltip]);
        assert.deepEqual(await at(-10, 19), [item.tooltip]);
        assert.deepEqual(await at(23, -15), []);
        assert.deepEqual(await at(18, 18), []);
        assert.deepEqual(await at(18, 18, 'square'), [item.tooltip]);
        for (const shape of ['cross', 'diamond', 'triangle-up', 'triangle-left']) assert.deepEqual(await at(19, 19, shape), [], shape);
        const { x, y } = item;
        for (const symbol of ['circle', 'diamond', 'cross', 'square', 'triangle-down', 'triangle-right']) {
            const inside = { ...scene, items: [{ ...item, symbol }], body: { x0: x - 1, x1: x + 1, y0: y - 1, y1: y + 1 } };
            assert.deepEqual(await live(inside), mark === 'circle' ? [item.tooltip] : []);
        }
    }
});

test('transparent area and trail hit targets keep their interactions but do not announce an invisible series', async () => {
    for (const mark of ['area', 'trail'] as const) {
        const scene = fullScene(await model({ ...base, mark, opacity: 'sales', scales: { opacity: { range: [0, 0] } } }, data));
        const hits = scene.items.filter(p => p.selection);
        assert.equal(hits.length, 2);
        assert.ok(hits.every(p => p.tooltip));
        assert.deepEqual(await live(scene), [], mark);
        if (mark === 'area') {
            const mixed = fullScene(await model({ ...base, mark, opacity: 'sales', scales: { opacity: { range: [0, 1] } } }, data));
            assert.equal((await live(mixed)).length, 2, 'a nonzero average opacity paints the entire area');
        }
    }
});

test('a scrolled text list describes the visible part of each value even after the left anchor has left the window', async () => {
    const rows = [{ product: 'A long label '.repeat(8).trim() }, { product: 'B' }];
    const empty = { kind: 'empty' } as const;
    const sheet = await model({ ...base, mark: 'text', text: 'product', columns: empty, rows: empty }, rows);
    const scroll = (x: number) => buildScene(sheet, { x, y: 0, width: 170, height: sheet.height });
    const scene = scroll(4);
    const hits = scene.items.filter(p => p.selection);
    assert.equal(hits.length, 2);
    assert.ok(hits.every(p => p.align === 'left' && p.x < scene.body.x0));
    assert.deepEqual(await live(scene), hits.map(p => p.tooltip));
    assert.deepEqual(await live(scroll(120)), [hits[0].tooltip]);
    assert.doesNotMatch(await sceneToSVG(scene), /aria-label=|product:/);
});

test('centred text remains readable when clipped at either side or across the baseline', async () => {
    const sheet = await model({ ...base, mark: 'text', columns: field('product'), text: 'sales' },
        [{ region: 'East', product: 'A', amount: 12345 }, { region: 'East', product: 'B', amount: 67890 }]);
    const offset = sheet.columns.leaves[0].size / 2 + 2;
    const scene = buildScene(sheet, { x: offset, y: 0, width: sheet.width - offset, height: sheet.height });
    const hits = scene.items.filter(p => p.selection);
    const [first] = hits;
    assert.equal(first.align, 'center');
    assert.ok(first.x < scene.body.x0);
    assert.deepEqual(await live(scene), hits.map(p => p.tooltip));
    const full = fullScene(sheet);
    const [item] = full.items.filter(p => p.selection);
    const clipped = (x: number, y: number) => live({ ...full, items: [item], body: { ...full.body, x1: item.x + x, y1: item.y + y } });
    assert.deepEqual(await clipped(-2, -2), [item.tooltip]);
    assert.deepEqual(await clipped(-100, 0), []);
    assert.deepEqual(await clipped(0, -30), []);
});

test('a transparent point on a painted line has a description, unlike an isolated invisible point', async () => {
    const spec = { ...base, mark: 'line', opacity: 'sales' } as const;
    const line = (rows: typeof data) => model({ ...spec, scales: { opacity: { range: [0, 1] } } }, rows).then(fullScene);
    const scene = await line(data);
    const hits = scene.items.filter(p => p.selection);
    assert.equal(hits.filter(p => p.opacity === 0).length, 1);
    assert.deepEqual(await live(scene), hits.map(p => p.tooltip));
    const gap = await line([...data, { region: 'Middle', amount: NaN }]);
    assert.deepEqual(await live(gap), [hits.find(p => p.opacity !== 0)!.tooltip]);
    const hidden = fullScene(await model({ ...spec, scales: { opacity: { range: [0, 0] } } }, data));
    assert.deepEqual(await live(hidden), []);
});
