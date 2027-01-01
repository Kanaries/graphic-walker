import { test } from 'node:test';
import assert from 'node:assert/strict';
import { field, nest, type WorksheetSpec } from '../src/types';
import { fields, fullScene, model, near, type Model } from './helpers';

const chart: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'bar', rows: field('sales'), columns: field('category'), color: 'region',
    instances: fields(['category', 'region', 'facet'], { sales: ['sales', 'sum'], cost: ['cost', 'sum'] }),
};
const rows = (values: number[]) => values.map((sales, i) => ({
    category: 'AABBCC'[i], region: i % 2 ? 'West' : 'East', sales, cost: [2, 6, 3, 3, 4, 4][i],
}));
const mixed = rows([4, -4, -6, 8, 0, 0]);
const intervals = (m: Model) => Object.fromEntries(m.panes.flatMap(p => p.marks.map(mark =>
    [String(mark.record.category) + mark.record.region, [mark.start, mark.end]])));
const hits = (m: Model) => fullScene(m).items.filter(p => p.selection);

for (const mark of ['bar', 'area', 'line', 'point', 'circle', 'tick', 'text'] as const) {
    test(mark + ' centers magnitudes at half the largest stack and retains original values in both orientations', async () => {
        for (const vertical of [true, false]) {
            const m = await model({ ...chart, mark, stack: 'center', rows: vertical ? chart.rows : chart.columns, columns: vertical ? chart.columns : chart.rows }, mixed);
            const axis = (vertical ? m.rows : m.columns).leaves[0].scale!;
            assert.deepEqual(axis.domain, [0, 14]);
            assert.equal(axis.labels!.some(l => l.includes('%')), false);
            assert.deepEqual(intervals(m), vertical
                ? { AEast: [7, 11], AWest: [3, 7], BEast: [8, 14], BWest: [0, 8], CEast: [7, 7], CWest: [7, 7] }
                : { AEast: [3, 7], AWest: [7, 11], BEast: [0, 6], BWest: [6, 14], CEast: [7, 7], CWest: [7, 7] });
            const marks = hits(m);
            assert.equal(marks.length, 6);
            assert.ok(marks.every(m => !m.tooltip!.includes('Share')));
            assert.ok(marks.some(m => m.tooltip!.includes('SALES: -6')));
        }
    });

    test(mark + ' leaves the original values and axis labels intact on a non-linear value scale', async () => {
        for (const type of ['log', 'sqrt', 'pow', 'symlog'] as const) for (const stack of ['center', 'normalize'] as const) {
            const m = await model({ ...chart, mark, stack, scales: { rows: { type, min: 1, max: 100 } } }, rows([4, 5, 3, 2, 6, 6]));
            assert.deepEqual(intervals(m).AEast, [0, 4]);
            assert.deepEqual(m.panes[0].yDomain, [1, 100]);
            assert.equal(m.rows.leaves[0].scale!.labels!.some(l => l.includes('%')), false);
            assert.equal(hits(m).length, 6);
            assert.ok(hits(m).every(m => !m.tooltip!.includes('Share')));
        }
    });
}

test('an explicit center uses X for two point coordinates, but keeps vertical bars on their length axis', async () => {
    const both: WorksheetSpec = { ...chart, stack: 'center', rows: field('cost'), columns: field('sales'), detail: ['category'] };
    const data = rows([4, 4, 9, 3, 1, 1]);
    const points = await model({ ...both, mark: 'point' }, data);
    assert.deepEqual(intervals(points), { AEast: [4, 8], AWest: [4, 8], BEast: [0, 9], BWest: [9, 12], CEast: [5, 6], CWest: [6, 7] });
    assert.deepEqual(points.panes[0].xDomain, [0, 12]);
    for (const stack of ['center', 'normalize'] as const) {
        const m = await model({ ...both, stack }, data);
        assert.deepEqual(m.panes[0].yDomain, [0, stack === 'center' ? 8 : 1]);
        assert.equal(hits(m).length, 6);
        assert.ok(hits(m).every(b => b.x >= m.frame.left && b.x + b.width! <= m.frame.left + m.columns.size));
        const noStack = await model({ ...both, stack, scales: { rows: { type: 'sqrt' } } }, data);
        assert.deepEqual(intervals(noStack).AEast, [0, 2]);
        assert.deepEqual(noStack.panes[0].yDomain, [0, 6]);
    }
});

test('stacked and normalized vertical intervals use the same series order, while none starts each mark at zero', async () => {
    for (const mark of ['bar', 'area'] as const) {
        const spec = { ...chart, mark };
        const data = rows([30, 6, 8, 15, 9, 7]);
        assert.deepEqual(intervals(await model(spec, data)).AEast, [6, 36]);
        assert.deepEqual(intervals(await model({ ...spec, stack: 'normalize' }, data)).AEast, [6 / 36, 1]);
        assert.deepEqual(intervals(await model({ ...spec, stack: false }, data)).AEast, [0, 30]);
        const signed = await model({ ...spec, stack: 'normalize' }, mixed);
        assert.deepEqual(intervals(signed).AEast, [.5, 1]);
        assert.equal(hits(signed).length, 4);
        assert.ok(hits(signed).every(h => !/NaN|Infinity/.test(h.tooltip!)));
    }
});

test('centered facets use the same maximum before resolving independent scales', async () => {
    const spec: WorksheetSpec = { ...chart, stack: 'center', columns: nest(field('facet'), field('category')) };
    const data = [2, 20, 3, 30, 1, 12].map((sales, i) => ({ category: 'AABBCC'[i], region: 'East', facet: i % 2 ? 'big' : 'small', sales }));
    for (const local of [false, true]) {
        const m = await model({ ...spec, scaleScope: local ? 'pane' : 'shared' }, data);
        for (const pane of m.panes) {
            const max = local && pane.records[0].facet === 'small' ? 16.5 : 30;
            assert.deepEqual(pane.yDomain, [0, max]);
            assert.ok(pane.marks.every(m => near(m.start + m.end, 30, 1e-8)));
        }
    }
});

test('sparse centered paths add only zero-thickness vertices at the adjacent stack edge', async () => {
    const sparse = rows([4, 5, 3, 2, 6, 6]).filter((_, i) => i !== 2 && i !== 5);
    for (const mark of ['area', 'line'] as const) {
        const m = await model({ ...chart, mark, stack: 'center' }, sparse);
        const paths = fullScene(m).items.filter(p => p.kind === 'path' && p.layer === 'body');
        assert.equal(paths.length, 2);
        const points = (path: string) => path.slice(1).replace(/Z$/, '').split('L');
        const [west, east] = paths.map(p => points(p.path!));
        assert.equal(west.length, 3);
        assert.equal(east.length, 3);
        // At B the absent East series coincides with the top of West. At C
        // the absent West series sits at the base of East, above the axis.
        assert.equal(west[1], east[1]);
        const y = (point: string) => +point.split(',')[1];
        const pixel = (y(west[0]) - y(east[0])) / 4;
        assert.ok(near(y(west[2]), y(east[0]) + 7.5 * pixel, .3));
        if (mark === 'area') {
            const fills = fullScene(m).items.filter(p => p.kind === 'shape' && p.layer === 'body').map(p => points(p.path!));
            assert.equal(fills[0][2], fills[0][3]);
            assert.equal(fills[1][1], fills[1][4]);
        }
        assert.equal(hits(m).length, 4);
        assert.equal(m.panes[0].records.length, 4);
    }
});

test('only real zero stacks use the middle tick, preserving missing and non-stack scale behaviour', async () => {
    const zeros = rows([0, 0, 0, 0, 0, 0]);
    for (const mark of ['bar', 'area', 'line', 'point'] as const) {
        const spec: WorksheetSpec = { ...chart, mark, stack: 'center' };
        const zero = await model(spec, zeros);
        assert.deepEqual(zero.rows.leaves[0].scale!.ticks, [0]);
        assert.equal(hits(zero).length, 6);
        const absent = await model(spec, zeros.map(row => ({ ...row, sales: null })));
        assert.equal(hits(absent).length, 0);
        assert.deepEqual(absent.panes[0].yDomain, [0, 1]);
        const some = await model(spec, zeros.map((row, i) => ({ ...row, sales: i === 0 ? null : 0 })));
        assert.equal(hits(some).length, 5);
        assert.deepEqual(some.rows.leaves[0].scale!.ticks, [0]);
        const negative = await model(spec, rows([-1, -2, -3, -4, -5, -6]));
        assert.deepEqual(negative.panes[0].yDomain, [0, 11]);
        assert.deepEqual(intervals(negative).AEast, [6, 7]);
        assert.ok(hits(negative).every(m => m.tooltip!.includes('SALES: -')));
    }
    const plain = await model({ ...chart, mark: 'point' }, zeros);
    assert.deepEqual(plain.panes[0].yDomain, [0, 1]);
    assert.deepEqual((await model(chart, rows([4]))).panes[0].yDomain, [0, 4]);
    assert.deepEqual((await model(chart, rows([-4]))).panes[0].yDomain, [-4, 0]);
});

test('zero bars on fixed endpoints retain their target in both directions, while marks beyond it stay clipped', async () => {
    const data = rows([0, 0]);
    for (const vertical of [true, false]) for (const stack of [true, false, 'center'] as const) {
        const spec = vertical ? chart : { ...chart, rows: chart.columns, columns: chart.rows };
        for (const bounds of [{ min: 0 }, { max: 0 }, { min: -1, max: 0 }, { min: 0, max: 1 },
            { min: .00001, max: 1 }, { min: -1, max: -.00001 }]) {
            const m = await model({ ...spec, stack, scales: vertical ? { rows: bounds } : { columns: bounds } }, data);
            const visible = (bounds.min ?? 0) <= 0 && (bounds.max ?? 0) >= 0;
            assert.equal(hits(m).length, visible ? 2 : 0);
            assert.ok(hits(m).every(h => (vertical ? h.height : h.width) === .5));
        }
    }
});

test('dual quantitative areas keep horizontal positions and stack vertical magnitudes without fabricating records', async () => {
    const spec: WorksheetSpec = {
        ...chart, mark: 'area', columns: field('cost'),
        instances: {
            ...chart.instances,
            cost: { ...chart.instances.cost, aggregate: undefined },
            sales: { ...chart.instances.sales, aggregate: undefined },
        },
    };
    const data = [-2, 0, -4, 3, 0, 5].map((sales, i) => ({ cost: [1, 2, 4][i % 3], sales, region: i < 3 ? 'East' : 'West' }));
    for (const stack of ['center', 'normalize', false] as const) {
        const m = await model({ ...spec, stack }, data);
        const pane = m.panes[0];
        assert.deepEqual(pane.xDomain, [1, 4]);
        assert.deepEqual(pane.yDomain, stack === 'center' ? [0, 9] : stack === 'normalize' ? [0, 1] : [-4, 5]);
        assert.equal(pane.records.length, data.length);
        const at = (x: number) => pane.marks.filter(p => p.record.cost === x).map(p => [p.record.region, p.start, p.end]);
        if (stack === 'center') {
            assert.deepEqual(at(1), [['West', 2, 5], ['East', 5, 7]]);
            assert.deepEqual(at(2), [['West', 4.5, 4.5], ['East', 4.5, 4.5]]);
            assert.deepEqual(at(4), [['West', 0, 5], ['East', 5, 9]]);
        } else if (stack === 'normalize') {
            assert.deepEqual(at(1), [['West', 0, .6], ['East', .6, 1]]);
            assert.deepEqual(at(4), [['West', 0, 5 / 9], ['East', 5 / 9, 1]]);
            assert.ok(hits(m).every(h => h.selection!.values.cost !== 2));
        } else {
            assert.deepEqual(at(1), [['East', 0, -2], ['West', 0, 3]]);
        }
        assert.equal(hits(m).length, stack === 'normalize' ? 4 : 6);
        const paths = fullScene(m).items.filter(p => p.kind === 'shape' && p.layer === 'body');
        assert.equal(paths.length, stack === 'normalize' ? 0 : 2);
    }
});

const shuffled = [
    { category: 'Jan', region: 'A', rank: 1, sales: 10, cost: 1 },
    { category: 'Jan', region: 'B', rank: 4, sales: 30, cost: 9 },
    { category: 'Feb', region: 'B', rank: 4, sales: 20, cost: 1 },
    { category: 'Feb', region: 'A', rank: 1, sales: 15, cost: 9 },
    { category: 'Mar', region: 'A', rank: 1, sales: 18, cost: 2 },
    { category: 'Mar', region: 'B', rank: 4, sales: 12, cost: 7 },
];

for (const channel of ['detail', 'text', 'measure', 'dimension'] as const) {
    test('stacked area boundaries keep the same layer across positions with ' + channel + ' grouping', async () => {
        const spec: WorksheetSpec = {
            ...chart, mark: 'area',
            color: channel === 'measure' ? 'cost' : channel === 'dimension' ? 'rank' : undefined,
            detail: channel === 'detail' || channel === 'measure' ? ['region'] : undefined,
            text: channel === 'text' ? 'region' : undefined,
            instances: { ...chart.instances, rank: { id: 'rank', field: 'rank', label: 'Rank', display: 'continuous', dimension: true } },
        };
        for (const stack of [true, 'normalize', 'center'] as const) for (const flat of [false, true]) {
            const m = await model({ ...spec, stack, ...(flat ? { columns: spec.rows, rows: spec.columns } : {}) }, shuffled);
            for (const position of ['Jan', 'Feb', 'Mar']) {
                const pair = m.panes[0].marks.filter(p => p.record.category === position);
                const layers = pair.map(p => channel === 'dimension' ? p.record.rank : p.record.region);
                const expected = channel === 'dimension' ? [1, 4] : ['A', 'B'];
                assert.deepEqual(layers, flat ? expected : expected.reverse());
                assert.equal(pair[0].end, pair[1].start);
            }
            const areas = fullScene(m).items.filter(p => p.kind === 'shape' && p.layer === 'body').map(p => p.path!.slice(1, -1).split('L'));
            assert.equal(areas.length, 2);
            assert.equal(areas[0].length, 6);
            assert.deepEqual(areas[0].slice(0, 3), areas[1].slice(3).reverse());
            assert.equal(hits(m).length, 6);
        }
    });
}

test('sparse centered paths keep their Details layer when a measure on color changes rank', async () => {
    const spec = { ...chart, color: 'cost', detail: ['region'], stack: 'center' as const };
    for (const mark of ['area', 'line'] as const) {
        const m = await model({ ...spec, mark }, shuffled.slice(0, 5));
        const paths = fullScene(m).items.filter(p => p.kind === 'path' && p.layer === 'body').map(p => p.path!.slice(1).split('L'));
        assert.equal(paths.length, 2);
        assert.ok(paths.every(p => p.length === 3));
        const at = (p: string) => +p.split(',')[1];
        assert.ok(paths[0].every((p, i) => at(p) > at(paths[1][i])));
        assert.equal(hits(m).length, 5);
    }
});

test('Details alone gives every categorical bar the same segment order', async () => {
    for (const stack of [true, 'center', 'normalize'] as const) {
        const m = await model({ ...chart, stack, color: undefined, detail: ['region'] }, shuffled);
        for (const position of ['Jan', 'Feb', 'Mar']) {
            const pair = m.panes[0].marks.filter(p => p.record.category === position);
            assert.deepEqual(pair.map(m => m.record.region), ['B', 'A']);
            assert.equal(pair[0].end, pair[1].start);
        }
    }
});
