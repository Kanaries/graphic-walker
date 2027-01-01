import assert from 'node:assert/strict';
import { test } from 'node:test';
import { darkTheme, withColorScale } from '../src/color';
import { compileWorksheet, executePlan } from '../src/compiler';
import { worksheetImageScene } from '../src/imageExport';
import { buildModel } from '../src/model';
import { buildScene, type Scene } from '../src/scene';
import { field, type WorksheetSpec } from '../src/types';
import { fields, reference } from './helpers';

const spec: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'rect', rectFromBaseline: true,
    instances: fields(['member', 'region'], { total: ['amount', 'sum'] }),
    columns: field('total'), rows: field('region'), color: 'member', text: 'member',
    pane: { width: 260, height: 120 },
};
const rows = [{ member: 'A', region: 'A', amount: 19 }, { member: 'Z', region: 'A', amount: 4 }];
async function draw(options: Partial<WorksheetSpec>, fill?: string, source = rows) {
    const plan = compileWorksheet({ ...spec, ...options });
    const results = await executePlan(plan, reference(source));
    const mapping = fill ? { domain: ['A', 'Z'], range: ['red', fill] } : { domain: ['A'], range: ['red'] };
    const m = buildModel(withColorScale(plan, results, mapping), results);
    return [buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }, { theme: darkTheme }), worksheetImageScene(m, darkTheme)];
}
const marks = (scene: Scene) => scene.items.filter(p => p.selection && p.kind === 'rect');
const labels = (scene: Scene) => scene.items.filter(p => p.layer === 'body' && p.kind === 'text');

test('a transparent inner rectangle cannot intercept a visible interval in either query order', async () => {
    for (const fill of [undefined, 'transparent', '#1230', 'rgb(1 2 3 / 0%)', 'rgba(10, 20, 30, 0)']) {
        for (const source of [rows, [...rows].reverse()]) for (const scene of await draw({}, fill, source)) {
            const rects = marks(scene);
            assert.equal(rects.length, 2);
            const member = (name: string) => rects.find(p => p.selection!.values.member === name)!;
            assert.ok(member('Z').zindex! < member('A').zindex!, fill);
            assert.equal(member('Z').fill, fill ?? 'transparent');
        }
    }
});

test('a zero opacity channel loses the inner target while a translucent fill stays on top', async () => {
    for (const hide of [false, true]) {
        const options = hide ? { opacity: 'member', scales: { opacity: { range: [1, 0] as [number, number] } } } : {};
        for (const scene of await draw(options, 'rgba(0, 0, 0, 0.2)')) {
            const rects = marks(scene);
            const top = rects.sort((a, b) => b.zindex! - a.zindex!)[0];
            assert.equal(top.selection!.values.member, hide ? 'A' : 'Z');
        }
    }
});

test('a shared cell gives its label and pointer to the painted member, even without a size or opacity channel', async () => {
    for (const mark of ['rect', 'bar', 'area'] as const) {
        const options: Partial<WorksheetSpec> = { mark, columns: { kind: 'empty' }, rows: { kind: 'empty' } };
        for (const source of [rows, [...rows].reverse()]) for (const scene of await draw(options, undefined, source)) {
            assert.equal(marks(scene).length, 2);
            assert.equal(marks(scene).at(-1)!.selection!.values.member, 'A', mark);
            assert.deepEqual(labels(scene).map(p => p.text), ['A'], mark);
        }
        for (const scene of await draw(options, undefined, [rows[1]])) {
            assert.equal(marks(scene)[0].selection!.values.member, 'Z');
            assert.equal(labels(scene)[0].text, 'Z');
            assert.equal(labels(scene)[0].fill, darkTheme.text);
        }
    }
});

test('a nearby unpainted date cannot claim the only place for a painted label', async () => {
    const date = { id: 'date', field: 'date', label: 'Date', display: 'continuous', scale: 'time' } as const;
    const source = rows.map((row, i) => ({ ...row, date: 20 + i * 8, amount: i ? 222 : 111 }));
    const options: Partial<WorksheetSpec> = {
        mark: 'bar', columns: field('date'), text: 'total', instances: { ...spec.instances, date },
        scales: { columns: { min: 0, max: 200, range: [0, 200] } },
    };
    for (const scene of await draw(options, undefined, source)) {
        const texts = labels(scene);
        assert.deepEqual(texts.map(p => p.text).sort(), ['111', '222']);
        assert.equal(texts.find(p => p.text === '111')?.align, 'left');
        assert.equal(texts.find(p => p.text === '222')?.align, 'right');
    }
});

test('paint order also distinguishes intervals with subpixel area', async () => {
    const day = 86_400_000;
    const source = rows.map(row => ({ ...row, date: day }));
    const options: Partial<WorksheetSpec> = {
        rows: field('date'),
        instances: { ...spec.instances, date: { id: 'date', field: 'date', label: 'Date', display: 'continuous', scale: 'time', timeUnit: 'day' } },
        scales: { columns: { min: 0, max: 20, range: [0, 2] }, rows: { min: 0, max: 100 * day, range: [0, 20] } },
    };
    for (const scene of await draw(options, 'blue', source)) {
        const [larger, smaller] = marks(scene).sort((a, b) => b.width! - a.width!);
        assert.ok(larger.width! * larger.height! < 1);
        assert.ok(smaller.width! > 0 && smaller.width! < larger.width!);
        assert.ok(smaller.zindex! > larger.zindex!);
    }
});

for (const horizontal of [false, true]) {
    const date = { id: 'date', field: 'date', label: 'Date', display: 'continuous', scale: 'time' } as const;
    const options: Partial<WorksheetSpec> = {
        mark: 'bar', stack: false, instances: { ...spec.instances, date }, text: 'total',
        rows: field(horizontal ? 'date' : 'total'), columns: field(horizontal ? 'total' : 'date'),
        pane: { width: 240, height: 240 },
        scales: {
            rows: { min: 0, max: 200, range: [200, 0] },
            columns: { min: 0, max: 200, range: [0, 200] },
        },
    };

    test('a measured bar keeps its label beside a nearby empty date, horizontal=' + horizontal, async () => {
        const source = [20, 111, 112, 160].map((amount, i) => ({
            member: i === 2 ? 'Z' : 'A', region: 'A', date: 40 + i * 8, amount,
        }));
        for (const fill of [undefined, '#0000']) for (const data of [source, [...source].reverse()]) {
            for (const scene of await draw(options, fill, data)) {
                assert.equal(marks(scene).length, 4);
                assert.ok(labels(scene).some(p => p.text === '111'), JSON.stringify(labels(scene).map(p => p.text)));
            }
        }
    });

    test('an empty measured bar cannot steal the pointer at a shared date, horizontal=' + horizontal, async () => {
        const source = rows.map((row, i) => ({ ...row, date: 45, amount: i ? 60 : 120 }));
        for (const data of [source, [...source].reverse()]) for (const scene of await draw(options, 'transparent', data)) {
            const rects = marks(scene);
            assert.equal(rects.length, 2);
            const order = (id: string) => rects.find(p => p.selection!.values.member === id)!.zindex ?? 0;
            assert.ok(order('A') > order('Z'));
        }
    });
}
