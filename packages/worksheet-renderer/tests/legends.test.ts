import { test } from 'node:test';
import assert from 'node:assert/strict';
import { opacityAt, pointArea, shapes } from '../src/channels';
import { darkTheme, lightTheme } from '../src/color';
import { buildModel } from '../src/model';
import { compileWorksheet, executePlan } from '../src/compiler';
import { worksheetImage, worksheetImageGrid, worksheetImageScene, worksheetImageSize } from '../src/imageExport';
import { metrics, textWidth } from '../src/layout';
import { axesAt } from '../src/zoom';
import { buildScene, type Scene } from '../src/scene';
import { exportVegaSpec, sceneToSVG } from '../src/vegaBackend';
import { field, nest, concat, type WorksheetSpec } from '../src/types';
import { fields, fullScene, model, reference } from './helpers';

const instances = fields(['region', 'product', 'segment'], { sales: ['sales', 'sum'], cost: ['cost', 'sum'], qty: ['qty', 'sum'] });
const base: WorksheetSpec = { kind: 'worksheet', specVersion: 2, instances, mark: 'point', columns: field('sales'), rows: field('cost') };
const many = Array.from({ length: 18 }, (_, i) => ({ region: i < 9 ? 'East' : 'West', product: 'group-' + i, sales: i + 2, cost: 18 - i, qty: i + 1 }));
const labels = (scene: Scene) => scene.items.filter(i => i.layer === 'legend' && i.kind === 'text').map(i => i.text);
const marks = (scene: Scene) => scene.items.filter(i => i.selection);

test('scrolling all three legends keeps the chart in view and the pointer on the same axes', async () => {
    const m = await model({ ...base, color: 'product', size: 'qty', shape: 'region' }, many);
    const expected = ['product', ...many.map(r => r.product), 'QTY', '1', '9.5', '18', 'region', 'East', 'West'];
    const full = fullScene(m);
    assert.deepEqual(labels(full), expected);
    assert.equal(m.height, m.legendHeight);
    const view = { width: m.width, height: 400, x: 0, y: 0 };
    const top = buildScene(m, view);
    const shifted = { ...view, y: m.height - view.height };
    const bottom = buildScene(m, shifted);
    assert.deepEqual(new Set([...labels(top), ...labels(bottom)]), new Set(expected));
    assert.deepEqual(labels(bottom).slice(-3), ['region', 'East', 'West']);
    assert.deepEqual(marks(bottom), marks(top));
    const [point] = marks(top);
    assert.deepEqual(axesAt(m, bottom.body, shifted, point.x, point.y), axesAt(m, top.body, view, point.x, point.y));
    for (const entry of full.items.filter(p => p.layer === 'legend' && p.text)) assert.ok(entry.y > 0 && entry.y < m.height);
    const svg = await sceneToSVG(full);
    for (const label of expected) assert.ok(svg.includes('>' + label + '</text>'), label);
});

test('a narrow viewport scrolls past the marks to complete shape and opacity legends without color', async () => {
    const m = await model({ ...base, opacity: 'product', shape: 'region' }, many);
    const view = { width: 145, height: 90, x: 0, y: 0 };
    const start = buildScene(m, view);
    assert.equal(start.legend, 'omitted');
    assert.ok(marks(start).length > 0);
    const end = buildScene(m, { ...view, x: m.width - view.width, y: m.height - view.height }, { theme: darkTheme });
    assert.equal(end.legend, 'side');
    assert.deepEqual(labels(end).slice(-3), ['region', 'East', 'West']);
    assert.deepEqual(end.items.filter(i => i.layer === 'legend' && i.symbol).map(i => [i.symbol, i.stroke]), [['circle', darkTheme.text], ['square', darkTheme.text]]);
});

test('a large legend materializes only visible entries and preserves the final long label in SVG', async () => {
    const long = 'Last member ' + '例'.repeat(48), longer = 'First member ' + '例'.repeat(170);
    const data = Array.from({ length: 4000 }, (_, i) => ({ ...many[0], product: i === 3999 ? long : i === 0 ? longer : 'group-' + i }));
    const spec: WorksheetSpec = { ...base, shape: 'product' };
    const m = await model(spec, data);
    assert.ok(m.height > 64000);
    const last = buildScene(m, { x: m.width - 140, y: m.height - 52, width: 140, height: 52 });
    assert.ok(labels(last).length <= 3 && last.items.some(item => item.tooltip === long && item.text?.endsWith('…')));
    assert.equal(marks(last).length, 0);
    const image = worksheetImageScene(m, lightTheme);
    assert.ok(image.height <= 16_000 && image.width <= 16_000);
    assert.deepEqual(labels(image).filter(s => s !== 'product'), m.legends[0].entries.map(e => e.label));
    assert.ok((await sceneToSVG(image)).includes(long));
    const small = worksheetImageScene(await model(spec, [many[0], data.at(-1)!]), lightTheme);
    assert.ok((await sceneToSVG(small)).includes(long));
});

const rows = [
    { region: 'West', product: 'C', segment: 'One', sales: 15, qty: 300 },
    { region: 'West', product: 'B', segment: 'One', sales: 20, qty: 100 },
    { region: 'East', product: 'B', segment: 'Two', sales: 10, qty: 2 },
    { region: 'East', product: 'A', segment: 'Two', sales: 5, qty: 1 },
    { region: 'West', product: 'D', segment: 'One', sales: 8, qty: 200 },
];
const independent = { independent: true };
for (const transpose of [false, true]) test('independent channels restart member ranks in sparse facets, transpose=' + transpose, async () => {
    const x = nest(field('region'), field('product')), y = nest(field('segment'), field('sales'));
    const spec: WorksheetSpec = { ...base, columns: transpose ? y : x, rows: transpose ? x : y, color: 'product', size: 'product', opacity: 'product', shape: 'product' };
    const shared = await model(spec, rows);
    const local = await model({ ...spec, scales: { color: independent, size: independent, opacity: independent, shape: independent } }, rows);
    assert.equal(local.panes.length, 2);
    assert.deepEqual(local.plan.tasks, shared.plan.tasks);
    assert.equal(local.legends.length, 8);
    const index = (scene: Scene) => marks(scene).filter(p => p.selection!.values.product === 'B').sort((a, b) => a.selection!.values.region.localeCompare(b.selection!.values.region));
    const look = (p: ReturnType<typeof marks>[number]) => [p.stroke, p.symbol, p.size, p.opacity ?? 1];
    const common = index(fullScene(shared)).map(look);
    assert.deepEqual(common[0], common[1]);
    const scene = fullScene(local);
    assert.deepEqual(index(scene).map(look), [[lightTheme.category[1], shapes[1], pointArea(1), 1], [lightTheme.category[0], shapes[0], pointArea(1 / 3), opacityAt(1 / 3)]]);
    assert.deepEqual(new Set(marks(scene).map(p => p.selection!.id)), new Set(marks(fullScene(shared)).map(p => p.selection!.id)));
    for (const block of local.legends) {
        const east = block.facets.includes('region = East');
        assert.ok(block.facets.includes(east ? 'segment = Two' : 'segment = One'));
        assert.deepEqual(block.entries.map(e => e.label), east ? ['A', 'B'] : ['B', 'C', 'D']);
    }
    assert.deepEqual(scene.items.filter(i => i.layer === 'legend' && i.symbol).map(i => i.symbol), local.legends.filter(b => b.channel === 'shape').flatMap(b => b.entries.map(e => shapes[e.level])));
});

test('independent ramps and sizes name real ranges, shared channels keep one legend and repeated measures have distinct headers', async () => {
    const spec: WorksheetSpec = { ...base, columns: nest(field('region'), field('product')), rows: concat(field('sales'), field('qty')),
        color: 'qty', size: 'qty', opacity: 'qty', shape: 'product', scales: { color: independent, size: independent, opacity: independent } };
    const m = await model(spec, rows);
    const ramps = m.legends.filter(b => b.channel === 'color');
    assert.equal(m.legends.filter(b => b.channel === 'shape').length, 1);
    assert.deepEqual(ramps.map(b => b.facets), [['SALES', 'region = East'], ['SALES', 'region = West'], ['QTY', 'region = East'], ['QTY', 'region = West']]);
    for (const b of ramps) {
        const domain = b.facets.includes('region = East') ? [1, 2] : [100, 300];
        assert.deepEqual(b.colorScale?.domain, domain);
        assert.deepEqual(b.entries.map(e => e.label), domain.map(String));
    }
    for (const b of m.legends.filter(b => b.channel === 'size' || b.channel === 'opacity')) {
        assert.deepEqual(b.entries.map(e => Number(e.label)), b.facets.includes('region = East') ? [1, 1.5, 2] : [100, 200, 300]);
    }
    const svg = await sceneToSVG(fullScene(m));
    for (const tag of ['region = East', 'region = West', '100', '300']) assert.ok(svg.includes('>' + tag + '</text>'));
});

test('only a mixed-sign pane needs a diverging ramp; a completely invalid pane has no numeric legend', async () => {
    const data = [...rows, { ...rows[0], region: 'East', qty: -1 }, { ...rows[0], region: 'South', qty: null }];
    const m = await model({ ...base, columns: nest(field('region'), field('product')), rows: field('sales'), color: 'qty', scales: { color: independent } }, data);
    assert.deepEqual(m.legends.map(b => [b.facets[0], b.colorScale?.diverging]), [['region = East', true], ['region = West', false]]);
    assert.equal(marks(fullScene(m)).length, data.length);
});

test('independent calendar legends keep real timestamps on every channel and do not overlap the next block', async () => {
    const spec: WorksheetSpec = {
        ...base, columns: nest(field('region'), field('sales')),
        instances: { ...instances, when: { id: 'when', field: 'when', label: 'Date', display: 'continuous', dimension: true, scale: 'time' } },
        color: 'when', size: 'when', opacity: 'when', scales: { color: independent, size: independent, opacity: independent },
    };
    const dates = ['2024-01-01T01:00:00Z', '2024-01-01T03:00:00Z', '2024-05-01T12:00:00Z', '2024-05-04T12:00:00Z'];
    const m = await model(spec, dates.map((when, i) => ({ when, region: i < 2 ? 'East' : 'West', sales: i + 1, cost: i + 3 })));
    assert.equal(m.legends.length, 6);
    const scene = fullScene(m);
    const labels = scene.items.filter(p => p.layer === 'legend' && p.kind === 'text');
    for (const block of m.legends) {
        const start = block.facets.includes('region = East') ? 0 : 2;
        const domain = dates.slice(start, start + 2).map(Date.parse);
        const entries = block.entries.map(e => e.label);
        assert.equal(entries[0], m.format.time(domain[0]));
        assert.equal(entries.at(-1), m.format.time(domain[1]));
        const drawn = labels.filter(p => p.y >= block.offset && p.y < block.offset + block.height);
        assert.deepEqual(drawn.map(p => p.text), [block.title, ...block.facets, ...entries]);
        if (block.kind === 'ramp') assert.ok(drawn.at(-1)!.y > drawn.at(-2)!.y);
    }
});

test('native worksheets retain natural order for category labels without a host preference', async () => {
    const m = await model({ ...base, color: 'product' }, many);
    assert.deepEqual(m.legends[0].entries.map(e => e.label), many.map(row => row.product));
});

test('screen legends stay bounded while tooltip and image retain long member, field and facet labels', async () => {
    const title = 'Survey question '.repeat(6).trim();
    const product = 'Product name '.repeat(9).trim();
    const region = 'New region '.repeat(10).trim();
    const plan = compileWorksheet({
        ...base, columns: nest(field('region'), field('sales')), color: 'product', fit: 'both',
        instances: { ...instances, product: { ...instances.product, label: title } }, scales: { color: independent },
    });
    const results = await executePlan(plan, reference([{ ...many[0], region, product }]));
    const m = buildModel(plan, results, { width: 800, height: 300 });
    assert.ok(m.frame.right <= metrics.legendMaxWidth);
    assert.ok(m.columns.size > 500);
    const screen = fullScene(m).items.filter(p => p.layer === 'legend' && p.text);
    assert.equal(screen.length, 3);
    for (const item of screen) {
        assert.ok(item.text!.endsWith('…'));
        assert.ok(item.x + textWidth(item.text!) <= m.width);
    }
    assert.deepEqual(screen.map(p => p.tooltip), [title, 'region = ' + region, product]);
    const image = worksheetImageScene(m, lightTheme);
    assert.deepEqual(labels(image), [title, 'region = ' + region, product]);
    assert.equal(worksheetImageSize(m, lightTheme).width, image.width);
    assert.equal(image.body.x1, fullScene(m).body.x1);
    assert.ok(image.width > m.width);
});

test('each independent trail legend uses its own member count', async () => {
    const spec: WorksheetSpec = {
        ...base, mark: 'trail', columns: nest(field('region'), field('sales')),
        size: 'product', scales: { size: independent },
    };
    const m = await model(spec, ['East', 'West'].flatMap(region => (region === 'East' ? ['A'] : ['A', 'B', 'C', 'D'])
        .map((product, i) => ({ region, product, sales: i + 1, cost: i + 2 }))));
    const samples = fullScene(m).items.filter(p => p.layer === 'legend' && p.kind === 'rect' && p.width === 18);
    assert.deepEqual(samples.map(p => p.height), [2.5, 1, 2, 3, 4]);
});

test('folded color lists keep all levels and the original plot and scroll positions', async () => {
    const domain = Array.from({ length: 15_000 }, (_, i) => 'group-' + i);
    const plan = { ...compileWorksheet({ ...base, color: 'product', size: 'qty', shape: 'region', fit: 'both' }), colorMapping: { domain, range: ['red', 'blue'] } };
    const m = buildModel(plan, await executePlan(plan, reference(many)), { width: 500, height: 400 });
    const viewport = { x: 0, y: 0, width: 500, height: 400 };
    const screen = buildScene(m, viewport);
    const size = worksheetImageSize(m, lightTheme);
    assert.ok(m.height > 250_000 && size.height < 16_000 && size.width < 16_000);
    assert.ok(size.width * size.height <= 100_000_000);
    const image = worksheetImageScene(m, lightTheme);
    assert.deepEqual({ width: image.width, height: image.height }, size);
    assert.deepEqual(marks(image), marks(screen));
    assert.deepEqual(labels(image).filter(label => label?.startsWith('group-')), domain);
    assert.deepEqual(labels(image).slice(-7), ['QTY', '1', '9.5', '18', 'region', 'East', 'West']);
    const swatches = image.items.filter(item => item.layer === 'legend' && item.width === 10);
    assert.deepEqual(swatches.map(i => i.fill), domain.map((_, i) => i % 2 ? 'blue' : 'red'));
    assert.deepEqual(buildScene(m, viewport), screen);
    assert.deepEqual(labels(buildScene(m, { ...viewport, y: m.height - viewport.height })).slice(-3), ['region', 'East', 'West']);
});

test('distinct endings of long answers survive SVG and standalone Vega when full labels fit', async () => {
    const products = ['A', 'B'].map(end => 'Survey answer '.repeat(18) + end);
    const m = await model({ ...base, color: 'product' }, products.map((product, i) => ({ ...many[i], product })));
    assert.ok(m.legendWidth! > 1024);
    const image = worksheetImageScene(m, lightTheme);
    assert.deepEqual(labels(image), ['product', ...products]);
    assert.equal(image.width, m.width - m.frame.right + m.legendWidth!);
    assert.deepEqual(marks(image), marks(fullScene(m)));
    const svg = await sceneToSVG(image), portable = JSON.stringify(exportVegaSpec(image));
    for (const product of products) {
        assert.ok(svg.includes('>' + product + '</text>'));
        assert.ok(portable.includes(JSON.stringify(product)));
    }
});

test('a wide PNG keeps complete answers when shorter text would not enable SVG', async () => {
    const product = 'Survey answer '.repeat(18) + 'A';
    const plan = compileWorksheet({ ...base, color: 'product', fit: 'both' });
    const m = buildModel(plan, await executePlan(plan, reference([{ ...many[0], product }])), { width: 12_500, height: 10_000 });
    assert.throws(() => worksheetImageScene(m, lightTheme), { code: 'vectorSize' });
    const image = worksheetImageScene(m, lightTheme, false);
    assert.deepEqual(labels(image), ['product', product]);
    assert.ok(image.width * image.height * .5 ** 2 < 64_000_000);
});

test('narrowing a folded column keeps all later columns inside the SVG area budget', async () => {
    const domain = Array.from({ length: 4000 }, (_, i) => 'group-' + i);
    domain[2000] = 'Survey answer '.repeat(22) + 'A';
    const plan = { ...compileWorksheet({ ...base, color: 'product', fit: 'both' }), colorMapping: { domain, range: ['red', 'blue'] } };
    const m = buildModel(plan, await executePlan(plan, reference(many)), { width: 9300, height: 400 });
    const image = worksheetImageScene(m, lightTheme);
    const items = image.items.filter(p => p.layer === 'legend' && p.text && p.text !== 'product');
    assert.equal(items.length, domain.length);
    assert.ok(items[2000].text?.endsWith('…'));
    assert.deepEqual(items.map(p => p.tooltip), domain);
    assert.ok(items.every(p => p.x + textWidth(p.text!) <= image.width));
    assert.deepEqual(marks(image), marks(fullScene(m)));
});

test('exceptionally long legend text is visibly abbreviated in a bounded image without resizing the plot', async () => {
    const product = 'Very long ' + '例'.repeat(10_000);
    const m = await model({ ...base, color: 'product' }, [{ ...many[0], product }]);
    const size = worksheetImageSize(m, lightTheme);
    assert.ok(size.width < 2000);
    const image = worksheetImageScene(m, lightTheme);
    assert.deepEqual(marks(image), marks(fullScene(m)));
    const text = image.items.find(p => p.tooltip === product)!;
    assert.ok(text.text?.startsWith('Very long ') && text.text.endsWith('…'));
    assert.ok(text.x + textWidth(text.text) <= image.width);
    assert.ok((await sceneToSVG(image)).includes(text.text));
});

test('tall independent lists retain their facet headers, sample order and numeric ramps in each column', async () => {
    const data = Array.from({ length: 1600 }, (_, i) => ({ ...many[i % many.length], product: 'item-' + i }));
    const m = await model({
        ...base, columns: nest(field('region'), field('sales')), size: 'product', color: 'qty', opacity: 'product', shape: 'product',
        scales: { color: independent, size: independent, opacity: independent, shape: independent },
    }, data);
    const image = worksheetImageScene(m, darkTheme);
    assert.ok(image.height < 16_000);
    const text = image.items.filter(p => p.layer === 'legend' && p.text);
    assert.deepEqual(text.filter(p => p.text!.startsWith('item-')).map(p => p.text), m.legends.filter(b => b.kind === 'list').flatMap(b => b.entries.map(e => e.label)));
    const facets = new Map<number, string>();
    for (const p of text) {
        assert.ok(p.y > 0 && p.y < image.height && p.x > image.body.x1 && p.x < image.width);
        if (p.text!.startsWith('region = ')) facets.set(p.x, p.text!);
        if (p.text!.startsWith('item-')) {
            const expected = 'region = ' + data[Number(p.text!.slice(5))].region;
            assert.equal(facets.get(p.x - 16) ?? facets.get(p.x - 24), expected);
        }
    }
    assert.equal(image.items.filter(p => p.layer === 'legend' && p.height === 10 && p.width !== 10).length, 80);
    assert.equal(image.items.filter(p => p.layer === 'legend' && p.symbol).length, data.length);
    assert.equal(image.items.filter(p => p.layer === 'legend' && p.kind === 'symbol' && !p.symbol).length, data.length);
    assert.equal(image.items.filter(p => p.layer === 'legend' && p.opacity !== undefined).length, data.length);
});

test('an oversized shared domain repeated over many independent panes fails before expanding the scene', async () => {
    const domain = Array.from({ length: 15_000 }, (_, i) => 'group-' + i);
    const spec = { ...base, columns: nest(field('region'), field('sales')), color: 'product', scales: { color: independent } };
    const plan = { ...compileWorksheet(spec), colorMapping: { domain, range: ['red', 'blue'] } };
    const rows = Array.from({ length: 200 }, (_, i) => ({ ...many[0], region: 'Region ' + i }));
    const m = buildModel(plan, await executePlan(plan, reference(rows)));
    assert.equal(m.legends.length, rows.length);
    assert.equal(m.legends[0].entries, m.legends.at(-1)!.entries);
    assert.throws(() => worksheetImageScene(m, lightTheme), { code: 'vectorSize' });
    await assert.rejects(worksheetImage(m, lightTheme, 'data-url'), { code: 'pngSize' });
    assert.ok(labels(buildScene(m, { x: 0, y: 0, width: 800, height: 400 })).length < 30);
});

test('an unreadable 450,000-entry PNG is rejected before copying or drawing the shared list', async () => {
    const domain = Array.from({ length: 15_000 }, (_, i) => 'group-' + i);
    const spec: WorksheetSpec = { ...base, columns: nest(field('region'), field('sales')), color: 'product', scales: { color: independent }, fit: 'both' };
    const plan = { ...compileWorksheet(spec), colorMapping: { domain, range: ['red', 'blue'] } };
    const rows = Array.from({ length: 30 }, (_, i) => ({ ...many[0], region: 'R' + i }));
    const m = buildModel(plan, await executePlan(plan, reference(rows)), { width: 500, height: 350 });
    assert.equal(m.legends.length, rows.length);
    assert.equal(m.legends[0].entries, m.legends.at(-1)!.entries);
    const size = worksheetImageSize(m, lightTheme);
    assert.equal(size.height, m.height);
    assert.ok(size.height > 64_000);
    await assert.rejects(worksheetImage(m, lightTheme, 'data-url'), { code: 'pngSize' });
    assert.throws(() => worksheetImageScene(m, lightTheme), { code: 'vectorSize' });
});

test('a tall chart keeps complete SVG and PNG legends when a second column exceeds the vector area', async () => {
    const domain = Array.from({ length: 3600 }, (_, i) => 'group-' + i);
    const plan = { ...compileWorksheet({ ...base, color: 'product', fit: 'both' }), colorMapping: { domain, range: ['red', 'blue'] } };
    const m = buildModel(plan, await executePlan(plan, reference(many)), { width: 1520, height: 62_000 });
    assert.ok(m.height > 64_000 && m.height * m.width <= 100_000_000);
    const image = worksheetImageScene(m, lightTheme);
    assert.ok(image.height <= 64_000 && image.width * image.height <= 100_000_000);
    assert.deepEqual(worksheetImageSize(m, lightTheme), { width: image.width, height: image.height });
    assert.deepEqual(labels(image), ['product', ...domain]);
    assert.deepEqual(marks(image), marks(fullScene(m)));
    assert.equal(m.legends[0].step, 18);
});

test('compact color rows remain readable when 4,000 labels must share the height of a tall plot', async () => {
    const domain = Array.from({ length: 4000 }, (_, i) => i + 'a'.repeat(50));
    const plan = { ...compileWorksheet({ ...base, color: 'product', fit: 'both' }), colorMapping: { domain, range: ['red', 'blue'] } };
    const m = buildModel(plan, await executePlan(plan, reference(many)), { width: 1000, height: 64_000 });
    const image = worksheetImageScene(m, lightTheme);
    assert.equal(image.height, 64_000);
    assert.deepEqual(labels(image), ['product', ...domain]);
    const rows = image.items.filter(p => p.layer === 'legend' && p.width === 10);
    assert.equal(rows.length, domain.length);
    assert.ok(rows.every((p, i) => !i || p.y - rows[i - 1].y >= metrics.fontSize + 3));
    assert.equal(m.legends[0].step, 18);
});

test('folding never makes a previously exportable wide plot exceed the PNG side limit', async () => {
    const domain = Array.from({ length: 500 }, (_, i) => 'group-' + i);
    const plan = { ...compileWorksheet({ ...base, color: 'product', fit: 'both' }), colorMapping: { domain, range: ['red', 'blue'] } };
    const m = buildModel(plan, await executePlan(plan, reference(many)), { width: 63_900, height: 400 });
    const { width, height } = worksheetImageSize(m, lightTheme);
    assert.ok(width <= 64_000 && height <= 64_000 && width * height * .25 ** 2 <= 64_000_000);
    assert.deepEqual({ width, height }, { width: m.width, height: m.height });
    const image = worksheetImageScene(m, lightTheme, false);
    assert.deepEqual(labels(image), ['product', ...domain]);
    assert.deepEqual(marks(image), marks(fullScene(m)));
    assert.equal(new Set(image.items.filter(p => p.layer === 'legend' && p.width === 10).map(p => p.x)).size, 1);
});

test('repeated measures retain the full multi-column domain in both the sheet and each exported cell', async () => {
    const domain = Array.from({ length: 4000 }, (_, i) => 'group-' + i);
    const spec: WorksheetSpec = { ...base, columns: concat(field('sales'), field('qty')), color: 'product', fit: 'both' };
    const plan = { ...compileWorksheet(spec), colorMapping: { domain, range: ['red', 'blue'] } };
    const results = await executePlan(plan, reference(many));
    const m = buildModel(plan, results, { width: 720, height: 400 });
    const grid = await worksheetImageGrid(m, results, lightTheme, 'svg');
    assert.equal(grid.charts.length, 2);
    for (const data of [grid.combinedData, ...grid.charts.map(c => c.data)]) {
        assert.deepEqual(Array.from(data.matchAll(/>(group-\d+)<\/text>/g), m => m[1]), domain);
    }
    for (const image of grid.charts) assert.ok(image.width < 16_000 && image.height < 16_000);
});
