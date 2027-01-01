import { test } from 'node:test';
import assert from 'node:assert/strict';
import { continuousColor, lightTheme, withColorScale } from '../src/color';
import { compileWorksheet, executePlan } from '../src/compiler';
import { worksheetImageScene } from '../src/imageExport';
import { buildModel } from '../src/model';
import { buildScene, type Scene } from '../src/scene';
import { field } from '../src/types';
import { sceneToSVG } from '../src/vegaBackend';
import { fields, fullScene, reference } from './helpers';

const ramp = (scene: Scene) => scene.items.filter(p => p.layer === 'legend' && p.kind === 'rect' && p.height === 10);
async function sheet(min: number, max: number, stops?: number[]) {
    const plan = compileWorksheet({
        kind: 'worksheet', specVersion: 2, mark: 'circle', color: 'sum',
        columns: field('group'), rows: { kind: 'empty' },
        instances: fields(['group'], { sum: ['amount', 'sum'] }),
    });
    const data = [min, ...(stops ?? []), max].map((amount, i) => ({ group: String(i), amount }));
    const results = await executePlan(plan, reference(data));
    const interpolate = (t: number) => t === .5 ? '#31ed08' : t < .5 ? '#803f9d' : '#ee7c21';
    return buildModel(withColorScale(plan, results, { min, max, stops, interpolate }), results);
}

test('an uneven color domain shows the exact middle color in narrow views and exports', async () => {
    for (const [min, max] of [[-10, 100], [100, -10], [-1, 1000], [1000, -1]]) {
        const m = await sheet(min, max, [0]);
        const full = fullScene(m);
        const image = worksheetImageScene(m, lightTheme);
        const width = m.frame.right;
        const narrow = buildScene(m, { width, height: m.height, x: m.width - width, y: 0 });
        assert.ok(full.items.some(p => p.selection && p.fill === '#31ed08'));
        for (const scene of [full, narrow, image]) {
            const colors = ramp(scene);
            const i = colors.findIndex(p => p.fill === '#31ed08');
            assert.ok(i >= 0, `missing interior stop at zero in [${min}, ${max}]`);
            assert.ok(Math.abs(i + .5 - (0 - min) / (max - min) * colors.length) <= .5 + 1e-8);
            assert.ok(colors.length <= width);
        }
        const svg = await sceneToSVG(image);
        assert.ok((svg.match(/fill="#31ed08"/g) ?? []).length >= 2);
    }
});

test('only ordered interior stops change legend sampling', async () => {
    for (const stops of [undefined, [], [30, 20], [-1], [101]]) {
        const m = await sheet(0, 100, stops);
        const colors = ramp(fullScene(m));
        assert.equal(colors.length, 40);
        colors.forEach((p, i) => assert.equal(p.fill, continuousColor(m.colorScale!, 100 * (i + .5) / 40)));
    }
});

test('stops in the same pixel paint in domain order and a wide export stays bounded', async () => {
    const m = await sheet(-1, 1000, [0, 1]);
    const colors = ramp(fullScene(m));
    assert.equal(colors[0].fill, continuousColor(m.colorScale!, 1));
    assert.notEqual(colors[0].fill, continuousColor(m.colorScale!, 0));
    const wide = worksheetImageScene({ ...m, legendWidth: 12_000 }, lightTheme);
    assert.ok(wide.width >= 12_000);
    assert.equal(ramp(wide).length, 256);
});
