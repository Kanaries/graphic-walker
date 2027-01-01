import { test } from 'node:test';
import assert from 'node:assert/strict';
import { continuousColor, darkTheme, lightTheme, rgb, withColorScale } from '../src/color';
import { compileWorksheet, executePlan } from '../src/compiler';
import { worksheetImageScene } from '../src/imageExport';
import { buildModel } from '../src/model';
import { buildScene } from '../src/scene';
import { field } from '../src/types';
import { sceneToSVG } from '../src/vegaBackend';
import { fields, reference } from './helpers';

test('labels over missing palette members use the surface text color in the viewport and image', async () => {
    const data = ['A', 'B', 'C'].map((key, i) => ({ key, amount: 20 + i }));
    for (const horizontal of [true, false]) {
        const plan = compileWorksheet({
            kind: 'worksheet', specVersion: 2, instances: fields(['key'], { total: ['amount', 'sum'] }),
            mark: 'bar', color: 'key', text: 'total', stack: true,
            columns: horizontal ? field('total') : { kind: 'empty' }, rows: horizontal ? { kind: 'empty' } : field('total'), pane: { width: 310, height: 310 },
        });
        const results = await executePlan(plan, reference(data));
        for (const empty of [
            undefined, 'transparent', '#0000', 'rgba(255, 255, 255, 0)', 'rgb(10 20 30 / 0%)',
            'rgb(0, 0, 0, 0)', 'rgba(0, 0, 0, 0%)', 'rgba(10.5, 20, 30, 0)',
        ]) {
            const domain = empty ? ['A', 'B', 'C'] : ['A', 'B'];
            const range = ['#161616', '#fefefe', ...(empty ? [empty] : [])];
            const m = buildModel(withColorScale(plan, results, { domain, range }), results);
            for (const theme of [lightTheme, darkTheme, { ...darkTheme, text: '#ffd655' }]) {
                const view = buildScene(m, { width: m.width, height: m.height, x: 0, y: 0 }, { theme });
                const image = worksheetImageScene(m, theme);
                for (const scene of [view, image]) {
                    const labels = scene.items.filter(p => p.layer === 'body' && p.kind === 'text');
                    const color = (value: string) => labels.find(p => p.text === value)?.fill;
                    assert.equal(color('20'), '#ffffff');
                    assert.equal(color('21'), '#1f2937');
                    assert.equal(color('22'), theme.text, empty ?? 'missing');
                    const bars = scene.items.filter(p => p.selection);
                    assert.equal(bars.length, 3);
                    assert.equal(bars.find(p => p.selection!.values.key === 'C')?.fill, empty ?? 'transparent');
                }
                if (!empty) assert.match(await sceneToSVG(image), new RegExp('fill="' + theme.text + '"[^>]*>22</text>'));
            }
        }
    }
});

test('transparent colors retain their RGB components in ordinary ramps', () => {
    assert.deepEqual(rgb('rgba(10.5, 20, 30, 0)'), [10.5, 20, 30]);
    assert.deepEqual(rgb('transparent'), [200, 205, 214]);
    const field = fields([], { sum: ['value', 'sum'] }).sum;
    const theme = { ...darkTheme, ramp: ['rgba(10, 20, 30, 0)', '#1e2832'] };
    assert.equal(continuousColor({ field, domain: [0, 10], diverging: false }, 5, theme), 'rgb(20,30,40)');
});
