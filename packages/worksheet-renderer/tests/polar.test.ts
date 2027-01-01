import { test } from 'node:test';
import assert from 'node:assert/strict';
import { field, resultKey, type WorksheetSpec } from '../src/types';
import { compileWorksheet } from '../src/compiler';
import { buildModel } from '../src/model';
import { buildScene } from '../src/scene';
import { sectorGeometry } from '../src/polar';
import { sceneToSVG } from '../src/vegaBackend';
import { fields, fullScene, model, type Model } from './helpers';

const arc: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'arc', angle: 'value', radius: 'cost', color: 'category',
    rows: { kind: 'empty' }, columns: { kind: 'empty' },
    instances: {
        ...fields(['category', 'region', 'label']),
        value: { id: 'value', field: 'value', label: 'Value', display: 'continuous' },
        cost: { id: 'cost', field: 'cost', label: 'Cost', display: 'continuous' },
        date: { id: 'date', field: 'date', label: 'Date', display: 'discrete', scale: 'time' },
        bin: { id: 'bin', field: 'bin', label: 'Bin', display: 'discrete', scale: 'bin' },
    },
};
const slices = (m: Model) => fullScene(m).items.filter(p => p.kind === 'shape' && p.selection);
const labels = (m: Model) => fullScene(m).items.filter(p => p.layer === 'body' && p.kind === 'text').map(p => p.text);
const angles = (m: Model) => m.panes.flatMap(p => p.marks.map(mark => [mark.start, mark.end]));
const radii = (m: Model) => m.panes.flatMap(p => p.marks.map(mark => mark.radii));
const records = [
    { category: 'B', value: 4, cost: 10 }, { category: 'A', value: 6, cost: 10 }, { category: 'C', value: 10, cost: 20 },
];

test('two numeric polar channels start at zero even with tied radii and preserve paint order', async () => {
    const m = await model(arc, records);
    assert.deepEqual(angles(m), [[0, .4], [0, .6], [0, 1]]);
    assert.deepEqual(radii(m), [[0, .5], [0, .5], [0, 1]]);
    const shapes = slices(m);
    assert.deepEqual(shapes.map(s => s.selection!.values.category), ['B', 'A', 'C']);
    assert.ok(shapes.every(s => !s.tooltip!.includes('Share')));
    assert.match(shapes[0].path!, /A35,35/);
    assert.match(shapes[2].path!, /A70,70/);
    const selection = shapes[1].selection!;
    assert.deepEqual(selection.predicates.map(p => p.field), ['category', 'value', 'cost']);
    const focus = buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }, { selected: new Set([selection.id]) });
    assert.deepEqual(focus.items.filter(p => p.selection).map(p => p.opacity), [.25, undefined, .25]);
});

test('nonlinear scales paint smaller discs last but keep the default order for two measures', async () => {
    const data = [5, 9, 22].map((cost, i) => ({ category: 'ABC'[i], value: cost + 1, cost }));
    for (const type of ['sqrt', 'pow', 'log', 'symlog'] as const) {
        const scales = { radius: { type, min: type === 'log' ? 1 : 0 } };
        const discs = await model({ ...arc, angle: undefined, scales }, data);
        assert.deepEqual(slices(discs).map(p => p.selection!.values.cost), [22, 9, 5]);
        const sectors = await model({ ...arc, scales }, data);
        assert.deepEqual(slices(sectors).map(p => p.selection!.values.cost), [5, 9, 22]);
    }
});

test('categorical radii stack angles per ring using the largest stack as their shared domain', async () => {
    const spec = { ...arc, radius: 'region' };
    const m = await model(spec, records.map((r, i) => ({ ...r, region: i === 2 ? 'West' : 'East', value: i === 2 ? 5 : r.value })));
    assert.deepEqual(angles(m), [[.6, 1], [0, .6], [0, .5]]);
    assert.deepEqual(radii(m), [[0, .5], [0, .5], [.5, 1]]);
    const shapes = slices(m);
    assert.match(shapes[2].path!, /A70,70 0 0 1 .*L.*A35,35 0 0 0 /);
    assert.match(shapes[2].tooltip!, /region: West\nShare: 100%/);
    const svg = await sceneToSVG(fullScene(m));
    assert.match(svg, /A35,35 0 0 0 /);
    assert.doesNotMatch(svg, /NaN|Infinity/);
});

test('categorical angles stack numeric radii within each angle, separately from colors', async () => {
    const m = await model({ ...arc, angle: 'region' }, records.map((r, i) => ({ ...r, region: i === 2 ? 'West' : 'East', cost: i === 2 ? 5 : r.cost })));
    assert.deepEqual(angles(m), [[0, .5], [0, .5], [.5, 1]]);
    assert.deepEqual(radii(m), [[.5, 1], [0, .5], [0, .25]]);
    assert.ok(slices(m).every(s => !s.tooltip!.includes('Share')));
});

test('both channels can use categorical bands, including a lone radius without an angle', async () => {
    const rows = [{ category: '7', region: 'East' }, { category: '20', region: 'East' }, { category: '7', region: 'West' }];
    const m = await model({ ...arc, angle: 'region', radius: 'category' }, rows);
    assert.deepEqual(m.colors, ['20', '7']);
    assert.deepEqual(angles(m), [[0, .5], [0, .5], [.5, 1]]);
    assert.deepEqual(radii(m), [[.5, 1], [0, .5], [.5, 1]]);
    const rings = await model({ ...arc, angle: undefined, radius: 'category' }, rows);
    assert.deepEqual(angles(rings), [[.5, 1], [0, .5]]);
    assert.equal(slices(rings)[0].path!.match(/A/g)!.length, 4);
});

test('manual domains, one-sided ranges and reversed ranges position the actual outlines', async () => {
    const spec: WorksheetSpec = { ...arc, scales: { theta: { min: 0, max: 20, range: [Math.PI / 2] }, radius: { min: 0, max: 40, range: [20, 60] } } };
    const m = await model(spec, records);
    assert.deepEqual(angles(m), [[0, .2], [0, .3], [0, .5]]);
    assert.deepEqual(radii(m), [[0, .25], [0, .25], [0, .5]]);
    assert.deepEqual(sectorGeometry(spec)(m.panes[0].marks[2], 70), { start: .25, end: .625, inner: 20, outer: 40 });
    assert.match(slices(m)[2].path!, /^M40.00,-0.00A40,40 .*A20,20 0 0 0/);
    const reverse: WorksheetSpec = { ...arc, scales: { theta: { range: [Math.PI, 0] }, radius: { range: [60, 20] } } };
    const reversed = await model(reverse, records);
    assert.deepEqual(sectorGeometry(reverse)(reversed.panes[0].marks[0], 70), { start: .3, end: .5, inner: 40, outer: 60 });
});

test('nonlinear scales suppress automatic stacking and nonzero domains start at the physical origin', async () => {
    const spec: WorksheetSpec = { ...arc, scales: { theta: { type: 'sqrt' }, radius: { type: 'log', range: [10, 70] } } };
    const m = await model(spec, records);
    assert.equal(angles(m)[0][1], Math.sqrt(4) / Math.sqrt(10));
    assert.deepEqual(radii(m), [[0, 0], [0, 0], [0, 1]]);
    assert.deepEqual(sectorGeometry(spec)(m.panes[0].marks[2], 70), { start: 0, end: 1, inner: 0, outer: 70 });
    assert.match(slices(m)[0].path!, /^M0,0L.*A10,10 /);
    const solo = await model({ ...spec, radius: undefined }, records);
    assert.deepEqual(angles(solo), angles(m));
    assert.ok(slices(solo).every(s => !s.tooltip!.includes('Share')));
});

test('signed polar domains use the zero on each scale and leave zero spans empty', async () => {
    const m = await model(arc, [{ value: 3, cost: -2 }, { value: -1, cost: 6 }, { value: 0, cost: 5 }, { value: 1, cost: 0 }]);
    assert.deepEqual(angles(m), [[.25, 1], [0, .25], [.25, .25], [.25, .5]]);
    assert.deepEqual(radii(m), [[0, .25], [.25, 1], [.25, .875], [.25, .25]]);
    assert.deepEqual(slices(m).map(p => p.path === 'M0,0Z'), [false, false, true, true]);
    const empty = await model(arc, [{ value: 0, cost: 0 }]);
    assert.equal(slices(empty)[0].path, 'M0,0Z');
});

test('polar domains exclude records missing either coordinate and report log omissions', async () => {
    const m = await model({ ...arc, scales: { radius: { type: 'log' } } }, [
        ...records, { value: 999, cost: 0 }, { value: 998, cost: -1 }, { value: 997, cost: null },
        { value: 'bad', cost: 999 }, { value: 996, cost: '' }, { value: 995, cost: 'bad' },
    ]);
    assert.deepEqual(slices(m).map(p => p.selection!.values.value), [4, 6, 10]);
    assert.deepEqual(angles(m).slice(0, 3), [[0, .4], [0, .6], [0, 1]]);
    assert.deepEqual(radii(m).slice(0, 3), [[0, 0], [0, 0], [0, 1]]);
    assert.deepEqual(m.warnings?.map(w => [w.axis, w.field, w.reason, w.count]), [['radius', 'cost', 'zero', 1], ['radius', 'cost', 'negative', 1]]);
    const negative = await model({ ...arc, scales: { radius: { type: 'log', max: 0 } } }, [{ value: 1, cost: -10 }, { value: 1, cost: -1 }]);
    assert.deepEqual(radii(negative), [[0, 0], [0, 1]]);
});

test('each scale may be shared or independent across member cells within one pane', async () => {
    const rows = records.map((r, i) => ({ ...r, region: i === 2 ? 'West' : 'East' }));
    const spec = { ...arc, columns: field('region') };
    const shared = await model(spec, rows);
    assert.deepEqual(angles(shared), [[0, .4], [0, .6], [0, 1]]);
    assert.deepEqual(radii(shared), [[0, .5], [0, .5], [0, 1]]);
    const radial = await model({ ...spec, scales: { radius: { independent: true } } }, rows);
    assert.deepEqual(angles(radial), angles(shared));
    assert.deepEqual(radii(radial), [[0, 1], [0, 1], [0, 1]]);
    const angular = await model({ ...spec, scales: { theta: { independent: true } } }, rows);
    assert.deepEqual(angles(angular), [[0, 4 / 6], [0, 1], [0, 1]]);
    assert.deepEqual(radii(angular), radii(shared));
});

test('a binned or drilled radius spans the source interval and keeps calendar gaps', async () => {
    const bins = await model({ ...arc, radius: 'bin' }, records.map((r, i) => ({ ...r, bin: [[20, 30], [50, 60], [70, 80]][i] })));
    assert.deepEqual(radii(bins), [[0, .2], [.6, .8], [1, 1.2]]);
    const spec = { ...arc, radius: 'date', instances: { ...arc.instances, date: { ...arc.instances.date, timeUnit: 'month' as const } } };
    const dates = await model(spec, records.map((r, i) => ({ ...r, date: Date.UTC(2024, [0, 1, 3][i], 1) })));
    assert.deepEqual(radii(dates), [[0, 31 / 121], [31 / 121, 60 / 121], [91 / 121, 1]]);
    assert.match(slices(dates)[1].tooltip!, /Date: 2024-02/);
});

test('overlapping labels follow visible sectors even when a later sliver, blank or shorter radius overlaps', async () => {
    const spec = { ...arc, text: 'label' };
    const big = { value: 1, cost: 100, label: 'big' };
    assert.deepEqual(labels(await model(spec, [big, { ...big, label: 'last' }])), ['last']);
    assert.deepEqual(labels(await model(spec, [big, { ...big, label: null }])), []);
    assert.deepEqual(labels(await model(spec, [big, { ...big, value: .02, label: 'sliver' }])), ['big']);
    assert.deepEqual(labels(await model(spec, [big, { ...big, cost: 40, label: 's' }])).sort(), ['big', 's']);
    assert.deepEqual(labels(await model(spec, [{ ...big, cost: 40, label: 's' }, big])), ['big']);
});


test('a log bin that touches zero keeps a finite span on the selected side', async () => {
    const bins = [[-100, -10], [-10, 0], [0, 10], [10, 100]];
    const data = bins.map(bin => ({ bin, value: 1, cost: 1 }));
    const positive = await model({ ...arc, radius: 'bin', scales: { radius: { type: 'log' } } }, data);
    assert.deepEqual(slices(positive).map(s => s.selection!.values.bin), bins.slice(2));
    assert.deepEqual(radii(positive).slice(2), [[0, .5], [.5, 1]]);
    assert.equal(positive.warnings?.[0].count, 2);
    const negative = await model({ ...arc, angle: 'bin', scales: { theta: { type: 'log', max: 0 } } }, data);
    assert.deepEqual(slices(negative).map(s => s.selection!.values.bin), bins.slice(0, 2));
    assert.deepEqual(angles(negative).slice(0, 2), [[0, .5], [.5, 1]]);
    assert.equal(negative.warnings?.[0].count, 2);
});

test('oversized radial ranges cannot paint over a neighbouring cell', async () => {
    const spec: WorksheetSpec = { ...arc, scales: { radius: { range: [0, 200] } } };
    const data = records.map((r, i) => ({ ...r, region: i ? 'West' : 'East' }));
    assert.match(slices(await model(spec, data))[2].path!, /A200,200 /);
    for (const axis of ['rows', 'columns']) {
        const m = await model({ ...spec, [axis]: field('region') }, data);
        const half = Math.min(m.rows.leaves[0].size, m.columns.leaves[0].size) / 2;
        assert.ok(slices(m).every(s => Number(s.path!.match(/A([\d.]+),/)![1]) < half));
    }
});

test('ordinary slices and thin rings keep their labels when adjacent sectors do not overlap', async () => {
    const names = ['North', 'South', 'West'];
    const rows = names.map((label, i) => ({ category: i, label, value: [5, 45, 50][i], cost: 1 }));
    const pie = await model({ ...arc, text: 'label', radius: undefined }, rows);
    assert.deepEqual(labels(pie).sort(), names);
    const rings = await model({ ...arc, text: 'label', angle: undefined }, rows);
    assert.deepEqual(labels(rings).sort(), names);
});

test('the color legend uses the stack order for nominal values that include numbers', async () => {
    const rows = ['Q2', 'Q10', 'Q1'].map(category => ({ category, value: 1, cost: 1, region: 'East' }));
    for (const spec of [{ ...arc, radius: undefined }, { ...arc, angle: undefined }, { ...arc, radius: 'region' }]) {
        const m = await model(spec, rows);
        const order = m.panes[0].marks.slice().sort((a, b) => a.start - b.start).map(x => x.record.category);
        assert.deepEqual(order, ['Q1', 'Q10', 'Q2']);
        assert.deepEqual(m.legends[0].entries.map(entry => entry.label), order);
    }
});

test('unstacked angles and radii use independent zero baselines and do not advertise a share', async () => {
    const data = [{ value: 47, category: 'A' }, { value: 28, category: 'B' }];
    for (const angle of [true, false]) {
        const spec: WorksheetSpec = { ...arc, angle: angle ? 'value' : undefined, radius: angle ? undefined : 'value', stack: false };
        const m = await model(spec, data);
        assert.deepEqual(angles(m), [[0, 1], [0, 28 / 47]]);
        assert.equal(slices(m).length, 2);
        assert.ok(slices(m).every(s => !s.tooltip!.includes('Share')));
        const mixed = await model(spec, [{ value: -4, category: 'A' }, { value: 2, category: 'B' }, { value: 8, category: 'C' }]);
        const byName = Object.fromEntries(mixed.panes[0].marks.map(m => [m.record.category, [m.start, m.end]]));
        assert.deepEqual(byName, { A: [0, 1 / 3], B: [1 / 3, .5], C: [1 / 3, 1] });
    }
});

test('center aligns the midpoint of each ring or slice with half the largest magnitude total', async () => {
    const data = [
        { category: 'A', region: 'East', value: 20 }, { category: 'B', region: 'East', value: -27 },
        { category: 'A', region: 'West', value: 15 }, { category: 'B', region: 'West', value: 13 },
        { category: 'A', region: 'North', value: 0 },
    ];
    for (const theta of [true, false]) {
        const spec: WorksheetSpec = { ...arc, angle: theta ? 'value' : 'region', radius: theta ? 'region' : 'value' };
        const at = theta ? angles : radii;
        const centered = await model({ ...spec, stack: 'center' }, data);
        assert.deepEqual(at(centered), [[0, 20 / 47], [20 / 47, 1], [9.5 / 47, 24.5 / 47], [24.5 / 47, 37.5 / 47], [.5, .5]]);
        assert.equal(slices(centered).filter(m => m.path !== 'M0,0Z').length, 4);
        if (theta) assert.match(slices(centered)[4].tooltip!, /\(0\): —/);
        assert.ok(slices(centered).some(m => m.tooltip!.includes('Value: -27')));
        const normalized = await model({ ...spec, stack: 'normalize' }, data);
        assert.deepEqual(at(normalized), [[0, 20 / 47], [20 / 47, 1], [0, 15 / 28], [15 / 28, 1], [0, 0]]);
        const none = await model({ ...spec, stack: false }, data);
        assert.deepEqual(at(none), [[27 / 47, 1], [0, 27 / 47], [27 / 47, 42 / 47], [27 / 47, 40 / 47], [27 / 47, 27 / 47]]);
        assert.ok(slices(none).every(s => !s.tooltip!.includes('Share')));
    }
});

test('when both polar channels are measures center only stacks theta and groups by the radius', async () => {
    const data = [
        { category: 'A', value: 47, cost: 4 }, { category: 'A', value: 12, cost: 8 }, { category: 'B', value: 16, cost: 8 },
    ];
    const m = await model({ ...arc, stack: 'center' }, data);
    assert.deepEqual(angles(m), [[0, 1], [9.5 / 47, 21.5 / 47], [21.5 / 47, 37.5 / 47]]);
    assert.deepEqual(radii(m), [[0, .5], [0, 1], [0, 1]]);
    assert.equal(slices(m).length, 3);
});

test('centered half rings keep concentric rims when the totals give fractional radii', async () => {
    const m = await model({ ...arc, angle: 'region', radius: 'value', stack: 'center' }, [
        { category: 'A', value: 47, region: 'East' }, { category: 'A', value: 28, region: 'West' },
    ]);
    const half = slices(m)[1].path!;
    const rims = [...half.matchAll(/[ML]([^,]+),([^A]+)A([^,]+),[^ ]+ 0 [01] [01] ([^,]+),([^LZ]+)/g)];
    assert.equal(rims.length, 2);
    for (const rim of rims) {
        const [x, y, r, u, v] = rim.slice(1).map(Number);
        const halfChord = Math.hypot(x - u, y - v) / 2;
        // SVG resolves the centre at this distance from the diameter midpoint.
        const offset = Math.sqrt(Math.max(0, r * r - halfChord * halfChord));
        assert.ok(offset < .01, half);
    }
});

test('a near-full sector stays visible when the ends would round to the same pixel', async () => {
    const m = await model(arc, [
        { category: 'A', value: 100000, cost: 1 }, { category: 'B', value: 99999, cost: 1 },
    ]);
    const shapes = slices(m);
    assert.equal(shapes.length, 2);
    assert.equal(shapes[1].path!.match(/A/g)?.length, 2);
    assert.equal(shapes[1].selection!.values.value, 99999);
    assert.doesNotMatch(await sceneToSVG(fullScene(m)), /NaN|Infinity/);
});

test('shorter unstacked sectors and discs are painted last in either input order', async () => {
    for (const angle of [false, true]) for (const sign of [1, -1]) for (const reverse of [true, false]) {
        const data = [{ category: 'A', value: sign * 28 }, { category: 'B', value: sign * 47 }];
        const m = await model({ ...arc, stack: false, angle: angle ? 'value' : undefined, radius: angle ? undefined : 'value' }, reverse ? data.reverse() : data);
        assert.deepEqual(angles(m)[0], [0, 1]);
        const [a, b] = angles(m)[1];
        assert.ok(Math.abs(b - a - 28 / 47) < 1e-8);
        assert.deepEqual(slices(m).map(p => p.selection!.values.category), ['B', 'A']);
        assert.ok(slices(m).every(p => !p.tooltip!.includes('Share')));
    }
});

test('unstacked arcs use their drawn span for reversed ranges with a physical zero', async () => {
    const data = [{ category: 'B', value: 47 }, { category: 'A', value: 28 }];
    for (const angle of [true, false]) {
        const spec: WorksheetSpec = {
            ...arc, stack: false, angle: angle ? 'value' : undefined, radius: angle ? undefined : 'value',
            scales: angle ? { theta: { type: 'log', range: [Math.PI * 2, Math.PI] } } : { radius: { type: 'log', range: [90] } },
        };
        const m = await model(spec, data);
        const shapes = slices(m);
        assert.deepEqual(shapes.map(p => p.selection!.values.category), ['A', 'B']);
        const [first, second] = m.panes[0].marks.map(mark => sectorGeometry(spec)(mark, 70));
        if (angle) assert.deepEqual([first.end, second.end], [1, .5]);
        else assert.deepEqual([first.outer, second.outer], [90, 70]);
    }
});

test('no angle or radius always divides each pie into equal slices', async () => {
    const data = [{ category: 'A', region: 'East' }, { category: 'B', region: 'East' }, { category: 'A', region: 'West' }];
    for (const stack of [true, false, 'normalize', 'center'] as const) {
        const m = await model({ ...arc, angle: undefined, radius: undefined, stack, columns: field('region') }, data);
        assert.deepEqual(angles(m), [[0, .5], [.5, 1], [0, 1]]);
        assert.deepEqual(slices(m).map(p => p.tooltip!.split('Share: ')[1]), ['50%', '50%', '100%']);
    }
});

test('unstacked arcs leave shorter portions of each ring or slice selectable', async () => {
    const data = [
        { region: 'East', category: 'A', value: 20 }, { region: 'West', category: 'C', value: 15 },
        { region: 'East', category: 'B', value: 27 }, { region: 'West', category: 'D', value: 13 },
    ];
    for (const theta of [true, false]) for (const sign of [1, -1]) {
        const spec: WorksheetSpec = { ...arc, stack: false, angle: theta ? 'value' : 'region', radius: theta ? 'region' : 'value' };
        const m = await model(spec, data.map(d => ({ ...d, value: d.value * sign })));
        const marks = slices(m);
        assert.deepEqual(marks.map(p => p.selection!.values.region), ['East', 'West', 'East', 'West']);
        assert.deepEqual(marks.map(p => p.selection!.values.category), ['B', 'C', 'A', 'D']);
        assert.ok(marks.every(p => p.path !== 'M0,0Z' && !p.tooltip!.includes('Share')));
        assert.match(marks[2].tooltip!, /Value: -?20/);
        const first = sectorGeometry(spec)(m.panes[0].marks[0], 70);
        assert.deepEqual(first, theta ? { start: 0, end: 1, inner: 0, outer: 35 } : { start: 0, end: .5, inner: 0, outer: 70 });
    }
});

test('explicitly unstacked numeric angles and radii put smaller nested sectors on top', async () => {
    const data = [
        { category: 'A', value: 20, cost: 5 }, { category: 'B', value: 27, cost: 9 },
        { category: 'C', value: 13, cost: 2 }, { category: 'D', value: 15, cost: 4 },
    ];
    const order = (m: Model) => slices(m).map(p => p.selection!.values.category);
    assert.deepEqual(order(await model({ ...arc, stack: false }, data)), ['B', 'A', 'D', 'C']);
    assert.deepEqual(order(await model({ ...arc, stack: true }, data)), ['A', 'B', 'C', 'D']);
});

test('centering a single measure fills each independent pie and centers shared facets together', async () => {
    const data = [
        { region: 'East', category: 'A', value: 20 }, { region: 'East', category: 'B', value: 27 },
        { region: 'West', category: 'A', value: 15 }, { region: 'West', category: 'B', value: 13 },
    ];
    for (const theta of [true, false]) for (const independent of [undefined, true, false]) {
        const m = await model({
            ...arc, columns: field('region'), stack: 'center', angle: theta ? 'value' : undefined, radius: theta ? undefined : 'value',
            scales: independent === undefined ? undefined : { [theta ? 'theta' : 'radius']: { independent } },
        }, data);
        const [a, b, c, d] = angles(m);
        assert.deepEqual([a, b], [[0, 20 / 47], [20 / 47, 1]]);
        assert.deepEqual([c, d], independent === false ? [[9.5 / 47, 24.5 / 47], [24.5 / 47, 37.5 / 47]] : [[0, 15 / 28], [15 / 28, 1]]);
        assert.equal(slices(m).length, 4);
    }
});

test('unstacked polar order keeps relative areas when a shared range exceeds the facet boundary', async () => {
    const spec: WorksheetSpec = { ...arc, stack: false, columns: field('region'), pane: { width: 160, height: 160 }, scales: { radius: { range: [0, 240] } } };
    const m = await model(spec, [
        { region: 'East', category: 'A', value: 20, cost: 10 }, { region: 'East', category: 'B', value: 27, cost: 5 },
        { region: 'West', category: 'C', value: 27, cost: 5 },
    ]);
    const shapes = slices(m);
    assert.deepEqual(shapes.map(p => p.selection!.values.category), ['A', 'B', 'C']);
    assert.deepEqual(shapes.map(s => visibleRadii(s.path!)[1]), [79.5, 39.75, 39.75]);
});

const visibleRadii = (path: string) => {
    const arcs = [...path.matchAll(/A([^,]+),/g)].map(m => Number(m[1]));
    assert.ok(arcs.length && arcs.every(Number.isFinite));
    return [arcs[0] === arcs.at(-1) ? 0 : arcs.at(-1)!, arcs[0]];
};

test('radial bins keep equal widths through the final edge inside a single cell and in shared facets', async () => {
    for (const count of [3, 10]) for (const facets of [false, true]) {
        const rows = Array.from({ length: count }, (_, i) => ({
            value: 1, category: String(i), region: 'A', bin: [i * 10, (i + 1) * 10],
        }));
        if (facets) rows.push({ ...rows[0], region: 'B' });
        const m = await model({ ...arc, radius: 'bin', pane: { width: 504, height: 504 }, ...(facets && { columns: field('region') }) }, rows);
        const rings = slices(m).map(p => visibleRadii(p.path!));
        assert.equal(rings.length, rows.length);
        const step = rings[0][1];
        assert.ok(step > 230 / count && step <= 251.5 / count + 1e-6);
        rings.forEach(([inner, outer], i) => {
            assert.ok(Math.abs(outer - inner - step) < 1e-6);
            assert.ok(Math.abs(outer - step * (i % count + 1)) < 1e-6);
        });
    }
});

test('an outlying radius keeps the ratios, source values and stroke inside the exported sheet', async () => {
    const data = [22, 9, 5].map((cost, i) => ({ cost, value: 1, category: String(i) }));
    const m = await model({ ...arc, scales: { radius: { max: 15 } } }, data);
    const shapes = slices(m);
    const drawn = shapes.map(p => visibleRadii(p.path!)[1]);
    assert.equal(drawn.length, 3);
    assert.ok(drawn[0] + .5 <= Math.min(m.rows.size, m.columns.size) / 2 + 1e-6);
    for (const [i, { cost }] of data.entries()) {
        assert.ok(Math.abs(drawn[i] / drawn[0] - cost / 22) < 1e-6);
        assert.equal(shapes[i].selection!.values.cost, cost);
    }
    const svg = await sceneToSVG(fullScene(m));
    assert.ok(!/NaN|Infinity/.test(svg));
});

test('dense radius-only rings leave their fill visible between neighbouring outlines', async () => {
    const data = Array.from({ length: 500 }, (_, i) => ({ category: String(i), cost: 10 }));
    const m = await model({ ...arc, angle: undefined }, data);
    const shapes = slices(m);
    assert.equal(shapes.length, 500);
    for (const shape of shapes) {
        const [inner, outer] = visibleRadii(shape.path!);
        assert.ok(outer - inner > 0);
        assert.ok(!shape.stroke || shape.strokeWidth! < outer - inner);
    }
});

test('a host returning aggregate measures as BigInt keeps the corresponding slices', () => {
    const value = { ...arc.instances.value, aggregate: 'sum' as const };
    const plan = compileWorksheet({ ...arc, radius: undefined, instances: { ...arc.instances, value } });
    const data = [{ category: 'A', [resultKey(value)]: BigInt(5) }, { category: 'B', [resultKey(value)]: BigInt(3) }];
    const m = buildModel(plan, new Map([[plan.tasks[0].id, data]]));
    assert.equal(slices(m).length, 2);
    assert.deepEqual(m.panes[0].marks.map(m => m.end - m.start), [5 / 8, 3 / 8]);
});

test('tied aggregate colors and normalized radius bands accept host integer measures', () => {
    const value = { ...arc.instances.value, aggregate: 'sum' as const };
    const cost = { ...arc.instances.cost, aggregate: 'sum' as const };
    for (const radius of [undefined, 'cost']) {
        const plan = compileWorksheet({ ...arc, color: 'value', detail: ['category'], stack: 'normalize',
            radius, instances: { ...arc.instances, value, cost } });
        const data = ['A', 'B'].map(category => ({ category, [resultKey(value)]: BigInt(5), [resultKey(cost)]: BigInt(4) }));
        const m = buildModel(plan, new Map([[plan.tasks[0].id, data]]));
        const numeric = data.map(row => ({ category: row.category, [resultKey(value)]: 5, [resultKey(cost)]: 4 }));
        const reference = buildModel(plan, new Map([[plan.tasks[0].id, numeric]]));
        assert.deepEqual(angles(m), angles(reference));
        assert.deepEqual(radii(m), radii(reference));
        assert.equal(slices(m).length, 2);
    }
});
