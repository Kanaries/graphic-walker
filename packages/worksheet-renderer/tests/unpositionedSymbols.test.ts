import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lightTheme } from '../src/color';
import { compileWorksheet, executePlan } from '../src/compiler';
import { buildModel } from '../src/model';
import { buildScene } from '../src/scene';
import type { WorksheetSpec } from '../src/types';
import { fields, fullScene, model, reference } from './helpers';

const single: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, rows: { kind: 'empty' }, columns: { kind: 'empty' },
    instances: { ...fields(['region']), size: { id: 'size', field: 'sales', label: 'Sales', display: 'continuous' } },
    mark: 'point', color: 'region', size: 'size',
};
const data = [{ region: 'A', sales: 0 }, { region: 'B', sales: 4 }, { region: 'C', sales: 2 }];
const records = (sheet: Awaited<ReturnType<typeof model>>) => fullScene(sheet).items.filter(p => p.selection);

for (const mark of ['point', 'circle', 'line', 'tick'] as const) {
    const symbol = mark === 'point' || mark === 'circle';
    const small = symbol ? 100 : 10, large = symbol ? 2500 : 50;
    const chart = (range: [number, number]): WorksheetSpec => ({ ...single, mark, scales: { size: { range } } });
    test(`an unpositioned ${mark} has room for the specified size, including in reversed ranges`, async () => {
        for (const range of [[small, large], [large, small]] as [number, number][]) {
            const m = await model(chart(range), data);
            const items = records(m);
            assert.equal(items.length, 3);
            assert.ok(m.rows.size >= 50);
            if (mark !== 'tick') assert.ok(m.columns.size >= 50);
            for (const item of items) {
                const size = range[0] + (range[1] - range[0]) * item.selection!.values.sales / 4;
                if (mark === 'tick') {
                    assert.equal(item.height, size);
                    assert.ok(item.y >= m.frame.top && item.y + size <= m.frame.top + m.rows.size);
                } else {
                    assert.equal(item.size, symbol ? size : size ** 2);
                    const radius = (Math.sqrt(item.size!) + (item.strokeWidth ?? 0)) / 2;
                    assert.ok(item.x - radius >= m.frame.left && item.x + radius <= m.frame.left + m.columns.size);
                    assert.ok(item.y - radius >= m.frame.top && item.y + radius <= m.frame.top + m.rows.size);
                }
            }
        }
    });

    test(`a smaller standalone ${mark} is on top without reordering source rows`, async () => {
        for (const range of [undefined, [large, small] as [number, number]]) {
            const m = await model(range ? chart(range) : { ...single, mark }, data);
            const items = records(m);
            assert.deepEqual(items.map(p => p.selection!.values.region), range ? ['A', 'C', 'B'] : ['B', 'C', 'A']);
            assert.deepEqual(m.panes[0].records.map(r => r.region), ['A', 'B', 'C']);
        }
    });

    test(`a fitted standalone ${mark} keeps its size ratios when the slot is smaller than its range`, async () => {
        const spec = chart([small, large]);
        const band = await model({ ...spec, band: { width: 34, height: 20 } }, data);
        assert.equal(band.columns.size, 34);
        assert.equal(band.rows.size, 20);
        const plan = compileWorksheet({ ...spec, fit: 'both' });
        const fit = buildModel(plan, await executePlan(plan, reference(data)), { width: 140, height: 20 });
        for (const m of [band, fit]) {
            const sizes = records(m).map(p => mark === 'tick' ? p.height! : Math.sqrt(p.size!));
            assert.ok(sizes[0] <= 20 && sizes[0] > sizes[1] && sizes[1] > sizes[2]);
            assert.ok(Math.abs(sizes[0] / sizes[2] - 5) < 1e-6);
        }
    });
}

test('scrolling a large standalone point preserves its projected size and centre', async () => {
    const m = await model({ ...single, scales: { size: { range: [100, 40000] } } }, data);
    const page = buildScene(m, { x: 50, y: 40, width: 130, height: 120 });
    const points = page.items.filter(p => p.selection);
    assert.equal(points.length, 3);
    assert.deepEqual(points.map(p => p.size), [40000, 20050, 100]);
    assert.equal(points[0].x, m.frame.left + m.columns.size / 2 - 50);
    assert.equal(points[0].y, m.frame.top + m.rows.size / 2 - 40);
});

test('a missing size keeps its default area and equal sizes keep their existing order', async () => {
    const m = await model({ ...single, scales: { size: { range: [1, 100], independent: true } } }, [
        { region: 'A', sales: 0 }, { region: 'B', sales: null }, { region: 'C', sales: 100 }, { region: 'D', sales: 100 },
    ]);
    assert.deepEqual(records(m).map(p => [p.selection!.values.region, p.size]), [['C', 100], ['D', 100], ['B', 44], ['A', 1]]);
});

test('a discrete size range fits shaped points and their custom outline into a narrow window', async () => {
    const plan = compileWorksheet({ ...single, size: 'region', shape: 'region', scales: { size: { range: [100, 2500] } }, fit: 'both' });
    const m = buildModel(plan, await executePlan(plan, reference(data)), { width: 25, height: 28 });
    const scene = buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }, { theme: { ...lightTheme, pointStrokeWidth: 5 } });
    const points = scene.items.filter(p => p.selection);
    assert.deepEqual(points.map(p => p.symbol), ['triangle-up', 'square', 'circle']);
    assert.equal(points[0].strokeWidth, 5);
    for (const point of points) assert.ok(Math.sqrt(point.size!) + 2 * point.strokeWidth! <= Math.min(m.columns.size, m.rows.size));
});

test('an extreme line width stays finite and the natural cell stays exportable', async () => {
    const m = await model({ ...single, mark: 'line', scales: { size: { range: [1, 1e200] } } }, data);
    assert.ok(m.width * m.height < 64_000_000);
    for (const p of records(m)) assert.ok(p.size! > 0 && Math.sqrt(p.size!) <= Math.min(m.columns.size, m.rows.size));
});
