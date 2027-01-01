import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pointArea, opacityAt } from '../src/channels';
import { compileWorksheet, executePlan } from '../src/compiler';
import { lightTheme } from '../src/color';
import { worksheetImageScene } from '../src/imageExport';
import { buildModel } from '../src/model';
import { field, type FieldInstance, type WorksheetSpec } from '../src/types';
import { sceneToSVG } from '../src/vegaBackend';
import { fields, fullScene, model, reference } from './helpers';

const date: FieldInstance = { id: 'when', field: 'when', label: 'Date', display: 'continuous', dimension: true, scale: 'time' };
const number: FieldInstance = { ...date, label: 'Number', scale: 'linear' };
const chart = (channel: FieldInstance): WorksheetSpec => ({
    kind: 'worksheet', specVersion: 2, mark: 'circle', columns: field('category'), rows: field('value'),
    color: 'when', size: 'when', opacity: 'when',
    instances: { ...fields(['category'], { value: ['sales', 'sum'] }), when: channel },
});
const data = (values: unknown[]) => values.map((when, index) => ({ category: index, when, sales: index + 1 }));
const marks = (m: Awaited<ReturnType<typeof model>>) => fullScene(m).items.filter(item => item.selection).sort((a, b) => a.x - b.x);

test('time channels cover elapsed time, including dates before and across the epoch', async () => {
    for (const start of [Date.UTC(1900, 0, 1), -1000, Date.UTC(2024, 0, 1)]) {
        const values = [new Date(start), start + 1000, new Date(start + 4000).toISOString()];
        const m = await model(chart(date), data(values));
        const points = marks(m);
        assert.deepEqual(points.map(p => p.size), [0, .25, 1].map(pointArea));
        assert.deepEqual(points.map(p => p.opacity ?? 1), [0, .25, 1].map(opacityAt));
        assert.deepEqual(points.map(p => p.fill), ['rgb(205,222,242)', 'rgb(161,185,219)', 'rgb(28,74,150)']);
        assert.equal(m.colorScale!.diverging, false);
        assert.deepEqual(m.channels.size!.domain, [start, start + 4000]);
        assert.deepEqual(m.legends[1].entries.map(e => e.level), [0, .5, 1]);
    }
});

test('dates are formatted once in the legend, tooltips and exported gradient', async () => {
    const offset = 13 * 3600000;
    const days = ['2024-01-01', '2024-01-02', '2024-01-05'];
    const plan = compileWorksheet(chart({ ...date, timeOffset: offset }));
    const time = (ms: number) => new Date(ms).toISOString();
    const m = buildModel(plan, await executePlan(plan, reference(data(days))), undefined, { time });
    const scene = worksheetImageScene(m, lightTheme), svg = await sceneToSVG(scene);
    const first = time(Date.parse(days[0]) + offset), last = time(Date.parse(days[2]) + offset);
    const midpoint = time(Date.parse('2024-01-03') + offset);
    assert.deepEqual(m.legends.map(b => b.entries.map(e => e.label)), [[first, last], [first, midpoint, last], [first, midpoint, last]]);
    assert.ok(marks(m)[0].tooltip!.includes('Date: ' + first));
    const legend = scene.items.filter(p => p.layer === 'legend');
    const labels = legend.filter(p => p.kind === 'text' && p.text !== 'Date').slice(0, 2);
    assert.equal(legend.filter(p => p.text === 'Date').length, 3);
    assert.deepEqual(legend.filter(p => p.kind === 'symbol').map(p => p.size), [0, .5, 1].map(pointArea));
    assert.deepEqual(labels.map(p => p.text), [first, last]);
    assert.ok(labels[0].y < labels[1].y, 'long endpoint labels should occupy different lines');
    assert.ok(svg.includes(first) && svg.includes(last));
    assert.equal(svg.split(midpoint).length - 1, 2, 'both opacity and size labels survive export');
    assert.ok(svg.includes(marks(m)[1].fill!));
    assert.doesNotMatch(svg, /NaN|Infinity/);
});

test('a signed quantitative dimension follows numeric order, even with negative numeric strings', async () => {
    const values = ['-5', '-4', '-2'];
    const m = await model(chart(number), data(values));
    const points = marks(m);
    assert.deepEqual(points.map(p => p.size), [0, .2, .6].map(pointArea));
    assert.deepEqual(points.map(p => p.opacity ?? 1), [0, 1 / 3, 1].map(opacityAt));
    assert.deepEqual(points.map(p => p.fill), ['rgb(205,222,242)', 'rgb(146,173,211)', 'rgb(28,74,150)']);
    assert.equal((await model(chart(number), data([-1, 0, 2]))).colorScale!.diverging, false);
});

test('invalid values never extend the channel domain or create a spurious epoch legend', async () => {
    for (const field of [date, number]) {
        const invalid = [null, ' ', 'bad', undefined];
        const valid = field.scale === 'time' ? ['2024-01-01', '2024-02-01'] : ['5', '9'];
        const expected = field.scale === 'time' ? valid.map(Date.parse) : valid.map(Number);
        const m = await model(chart(field), data([...invalid, ...valid]));
        for (const scale of [m.colorScale, m.channels.size, m.channels.opacity]) assert.deepEqual(scale!.domain, expected);
        assert.ok(marks(m).slice(0, invalid.length).every(p => p.fill === '#c8cdd6' && p.size === 44 && p.opacity == null));
        if (field.scale === 'time') {
            for (const p of marks(m).slice(0, invalid.length)) {
                assert.ok(p.tooltip!.includes('Date: ' + m.format.words.missing));
                assert.doesNotMatch(p.tooltip!, /NaN|Invalid Date/);
            }
        }
        const empty = await model(chart(field), data(invalid));
        assert.deepEqual(empty.legends, []);
        assert.equal(marks(empty).length, invalid.length);
        assert.ok(marks(empty).every(p => p.fill === '#c8cdd6'));
    }
});

test('a numeric dimension on color splits boxes while preserving its gradient and predicates', async () => {
    const input = [1, 2, 4].flatMap(when => [1, 2, 4, 9].map(sales => ({ category: 'A', sales, when })));
    const spec = chart(number);
    const m = await model({
        ...spec, mark: 'boxplot', size: undefined, opacity: undefined,
        instances: { ...spec.instances, value: { ...spec.instances.value, aggregate: undefined } },
    }, input);
    assert.deepEqual(m.panes[0].marks.map(mark => [mark.record.when, mark.box!.count]), [[1, 4], [2, 4], [4, 4]]);
    const boxes = marks(m).filter(p => p.width! > 4 && p.height! > 4);
    assert.deepEqual(boxes.map(p => p.fill), ['rgb(205,222,242)', 'rgb(146,173,211)', 'rgb(28,74,150)']);
    assert.deepEqual(boxes[1].selection!.predicates, [{ field: 'category', value: 'A' }, { field: 'when', value: 2 }]);
    assert.equal(m.legends[0].kind, 'ramp');
});
