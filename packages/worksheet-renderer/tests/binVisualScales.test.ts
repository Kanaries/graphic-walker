import { test } from 'node:test';
import assert from 'node:assert/strict';
import { concat, field, nest, resultKey, type WorksheetSpec } from '../src/types';
import { compileWorksheet } from '../src/compiler';
import { buildModel } from '../src/model';
import { buildScene } from '../src/scene';
import { sceneToSVG } from '../src/vegaBackend';
import { fields, fullScene, model, near, type Model } from './helpers';

const chart = (independent = false): WorksheetSpec => ({
    specVersion: 2, kind: 'worksheet', mark: 'circle',
    instances: {
        ...fields(['group', 'category'], { y: ['amount', 'sum'] }),
        bins: { field: 'interval', label: 'Bin', id: 'bins', display: 'continuous', dimension: true, scale: 'bin' },
    },
    columns: nest(field('group'), field('category')), rows: field('y'),
    size: 'bins', opacity: 'bins',
    scales: { size: { range: [9, 361], independent }, opacity: { range: [.2, .9], independent } },
});
const data = (intervals: unknown[], group = 'a') => intervals.map((interval, i) => ({ group, category: String(i), interval, amount: i + 1 }));
const marks = (m: Model) => fullScene(m).items.filter(p => p.selection).sort((a, b) => a.x - b.x);
const close = (values: (number | undefined)[], expected: number[]) => {
    assert.equal(values.length, expected.length);
    values.forEach((v, i) => assert.ok(v !== undefined && near(v, expected[i], 1e-9), String(v) + ' vs ' + expected[i]));
};

test('binned size and opacity use the lower bound while each distinct interval gets its own legend label', async () => {
    const c = chart();
    const interval = [2, 3];
    const intervals = [interval, [2, 19], [3, 19], [19, 25], [25, 100], [...interval]];
    const m = await model(c, data(intervals));
    const points = marks(m);
    assert.deepEqual(points.map(p => p.selection!.values.interval), intervals);
    close(points.map(p => p.size), [2, 2, 3, 19, 25, 2].map(v => 9 + 352 * v / 25));
    close(points.map(p => p.opacity), [2, 2, 3, 19, 25, 2].map(v => .2 + .7 * (v - 2) / 23));
    for (const legend of m.legends) {
        assert.deepEqual(legend.entries.map(e => e.label), ['2 – 3', '2 – 19', '3 – 19', '19 – 25', '25 – 100']);
        assert.equal(legend.entries[0].level, legend.entries[1].level);
    }
});

test('each visible facet keeps its own intervals, or uses all of them with a shared scale', async () => {
    const a = data([[10, 20], [20, 30], [70, 80]]);
    const b = data([[-100, -90], [-90, -80], [-40, -30]], 'b');
    for (const independent of [false, true]) {
        const m = await model(chart(independent), [...a, ...b]);
        assert.equal(m.legends.length, independent ? 4 : 2);
        assert.ok(m.legends.every(l => l.entries.length === (independent ? 3 : 6)));
        if (independent) {
            assert.deepEqual(m.panes.map(p => p.domains), [
                { size: [0, 70], opacity: [10, 70] }, { size: [-100, 0], opacity: [-100, -40] },
            ]);
            close(marks(m).map(p => p.opacity), [.2, .2 + .7 / 6, .9, .2, .2 + .7 / 6, .9]);
            close(marks(m).map(p => p.size), [9 + 352 / 7, 9 + 704 / 7, 361, 9, 44.2, 220.2]);
        } else {
            assert.deepEqual(m.channels.size!.domain, [-100, 70]);
            assert.deepEqual(m.channels.opacity!.domain, [-100, 70]);
        }
        const last = m.columns.groups[1];
        const scrolled = buildScene(m, { x: last.offset, y: 0, width: m.frame.left + last.size, height: m.height });
        assert.deepEqual(scrolled.items.filter(p => p.selection).map(p => [p.size, p.opacity]),
            marks(m).slice(3).map(p => [p.size, p.opacity]));
        assert.doesNotMatch(await sceneToSVG(fullScene(m)), /NaN|Infinity/);
    }
});

test('invalid intervals do not invent categories, scale ends or legend members, and a constant bin stays selectable', async () => {
    const invalid = [null, [null, 2], [Infinity, Infinity], [2, 1], [], [1], '10', 2];
    // A remote computation can return malformed pairs the local query engine would reject.
    const plan = compileWorksheet(chart());
    const fromHost = (intervals: unknown[]) => buildModel(plan, new Map([[plan.tasks[0].id,
        data(intervals).map(row => ({ ...row, [resultKey(plan.spec.instances.y)]: row.amount }))]]));
    const m = fromHost([...invalid, [42, 42]]);
    assert.equal(marks(m).length, 1);
    assert.equal(m.columns.leaves.length, 1);
    assert.deepEqual(marks(m)[0].selection!.values.interval, [42, 42]);
    assert.deepEqual(m.legends.map(l => l.entries.map(e => e.label)), [['42 – 42'], ['42 – 42']]);
    assert.doesNotMatch(await sceneToSVG(fullScene(m)), /NaN|Infinity/);
    const empty = fromHost(invalid);
    assert.equal(marks(empty).length, 0);
    assert.equal(empty.legends.length, 0);
});

test('a narrow fixed domain never produces non-finite paths or oversized legend symbols', async () => {
    for (const mark of ['point', 'circle', 'tick', 'line', 'trail', 'bar', 'boxplot', 'rect', 'text'] as const) {
        for (const max of [50, 1e-300]) {
            const spec = chart();
            spec.mark = mark;
            spec.scales!.size = { min: 0, max, range: [9, 361] };
            const scene = fullScene(await model(spec, data([[10, 20], [70, 80], [90, 100]])));
            assert.doesNotMatch(await sceneToSVG(scene), /NaN|Infinity/, mark);
            const symbols = scene.items.filter(p => p.layer === 'legend' && p.kind === 'symbol');
            assert.ok(symbols.every(p => p.size! <= 256), mark);
        }
    }
});

test('bars and ticks can shrink below an explicit size range without growing through the next slot', async () => {
    for (const mark of ['bar', 'tick'] as const) {
        const spec = chart();
        spec.mark = mark;
        spec.scales!.size = { min: 10, max: 100, range: [2, 19] };
        const m = await model(spec, data([[0, 10], [10, 20], [100, 110], [200, 210]]));
        close(marks(m).map(p => p.width), [1, 2, 19, 19]);
    }
});

const missing = data([[0, 1], [8, 10], null]).map((row, i) => ({ ...row, amount: [1, 2, 100][i] }));

test('a missing style bin leaves category bars in both orientations, including all-null facets', async () => {
    for (const flip of [false, true]) for (const independent of [false, true]) {
        const c = chart(independent);
        c.mark = 'bar';
        if (flip) [c.columns, c.rows] = [c.rows, c.columns];
        const m = await model(c, [...missing, ...data([null, null], 'b')]);
        const bars = marks(m).filter(p => p.selection!.values.interval === null);
        assert.equal(bars.length, 3);
        assert.ok(bars.every(p => (flip ? p.height : p.width) === 5 && p.opacity === .96));
        assert.equal(m.legends.length, 2);
        assert.ok(m.legends.every(l => l.entries.length === 2));
        assert.ok((flip ? m.panes[0].xDomain : m.panes[0].yDomain)[1] >= 100);
    }
    const allMissing = await model({ ...chart(), mark: 'bar' }, data([null, null]));
    assert.equal(allMissing.legends.length, 0);
    assert.deepEqual(marks(allMissing).map(p => [p.width, p.opacity]), [[5, .96], [5, .96]]);
});

test('a category bar includes every contribution in ordinary, centred and normalized stacks', async () => {
    const pile = missing.map(r => ({ ...r, category: 'A' }));
    for (const stack of [true, 'normalize', 'center'] as const) {
        const m = await model({ ...chart(), mark: 'bar', stack }, pile);
        const values = m.panes[0].marks.map(mark => mark.end - mark.start).sort((a, b) => a - b);
        close(values, [1, 2, 100].map(value => value / (stack === 'normalize' ? 103 : 1)));
        assert.equal(marks(m).length, 3);
    }
});

test('filtered styles participate in explicit stacks before invalid marks are excluded from the scene and legends', async () => {
    const pile = missing.map(r => ({ ...r, category: 'A' }));
    for (const kind of ['point', 'circle', 'tick', 'bar'] as const) {
        const c = chart();
        if (kind === 'bar') c.columns = { kind: 'empty' };
        const m = await model({ ...c, mark: kind, stack: 'normalize' }, pile);
        assert.equal(marks(m).length, 2, kind);
        assert.deepEqual(m.panes[0].yDomain, [0, 1], kind);
        close(m.panes[0].marks.map(mark => mark.end - mark.start).sort((a, b) => a - b), [1 / 103, 2 / 103]);
    }
});

test('a null bin retains path vertices and series, and an ignored rectangle size does not filter its data', async () => {
    const rows = missing.flatMap(row => ['A', 'B'].map(category => ({ ...row, category })));
    for (const mark of ['line', 'trail', 'area'] as const) {
        const m = await model({ ...chart(), mark }, rows);
        const scene = fullScene(m);
        assert.equal(marks(m).length, 6, mark);
        assert.equal(marks(m).filter(p => p.selection!.values.interval === null).length, 2, mark);
        assert.equal(scene.items.filter(p => p.layer === 'body' && !p.under && p.kind === (mark === 'line' ? 'path' : 'shape')).length, 3, mark);
        assert.doesNotMatch(await sceneToSVG(scene), /NaN|Infinity/);
    }
    for (const mark of ['rect', 'boxplot'] as const) {
        const m = await model({ ...chart(), mark, opacity: undefined }, missing);
        assert.equal(m.panes[0].records.length, 3, mark);
        assert.equal(m.legends[0].entries.length, 2, mark);
    }
    const filtered = await model({ ...chart(), mark: 'rect' }, missing);
    assert.equal(filtered.panes[0].records.length, 2);
});

test('a missing opacity bin affects the stack, but never paints an arc or defines a legend or an unstacked domain', async () => {
    const empty = { kind: 'empty' } as const;
    const pie = { ...chart(), mark: 'arc', size: undefined, angle: 'y', columns: empty, rows: empty } as const;
    // With only opacity to order the stack, Vega puts the missing member first.
    for (const stack of [true, 'normalize', 'center'] as const) {
        const m = await model({ ...pie, stack }, missing);
        const slices = m.panes[0].marks;
        assert.equal(slices.length, 2);
        close(slices.map(s => s.angleShare), [1 / 103, 2 / 103]);
        close(slices.map(s => s.start), [100 / 103, 101 / 103]);
        assert.equal(marks(m).length, 2);
        assert.equal(m.legends[0].entries.length, 2);
    }
    // A final missing member still contributes to totals. An ordinary scale
    // ends at the last visible endpoint. A normalized scale always ends at 1.
    for (const stack of [true, 'normalize', false] as const) {
        const m = await model({ ...pie, stack, color: 'category' }, missing);
        // Overlapping unstacked slices are painted largest first.
        const ordered = [...m.panes[0].marks].sort((a, b) => a.record.category.localeCompare(b.record.category));
        close(ordered.map(s => s.end), stack === false ? [.5, 1] : [1, 3].map(x => x / (stack === 'normalize' ? 103 : 3)));
        if (stack) close(m.panes[0].marks.map(s => s.angleShare), [1 / 103, 2 / 103]);
        assert.deepEqual(m.colors, ['0', '1']);
    }
});

test('a mixed view applies size limits and invalid filters per mark, independent of branch order', async () => {
    for (const first of ['bar', 'point'] as const) {
        const c = chart(true);
        c.columns = concat(field('category'), field('group'));
        c.views = [[{ mark: first }, { mark: first === 'bar' ? 'point' : 'tick' }]];
        c.mark = first;
        c.scales!.size = { min: 0, max: 4, range: [2, 19], independent: true };
        const m = await model(c, missing);
        const point = marks(m).find(p => p.kind === 'symbol' && p.selection!.values.interval[0] === 8)!;
        assert.equal(point.size, 36);
        const other = marks(m).filter(p => p.kind === 'rect');
        assert.deepEqual(other.map(p => p.width).sort((a, b) => a! - b!), first === 'bar' ? [2, 5, 19] : [2, 19]);
        const legends = m.legends.filter(l => l.channel === 'size');
        assert.deepEqual(legends.map(l => l.entries[1].level), first === 'bar' ? [1, 2] : [2, 1]);
    }
});
