import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { chartToQuery } from '../../utils/workflow';
import { chart, dim, drawn, mea } from './testing';

const category = dim('Cat'), region = dim('Region');
const orders = ['East', 'West'].flatMap(Region => ['A', 'B', 'C'].map((Cat, i) => ({ Cat, Region, Sales: (i + 1) * 10 })));
const data = [...orders, orders[0]];

test.each([true, false])('bars on two category axes retain intersections and source predicates, aggregated = %s', async defaultAggregated => {
    const c = chart({ columns: [category], rows: [region] }, { geoms: ['bar'], defaultAggregated });
    const { sent, csv, model } = await drawn(c, data);
    expect(sent[0].workflow).toEqual(chartToQuery(c).workflow);
    const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const bars = items.filter(p => p.selection);
    expect(bars).toHaveLength(defaultAggregated ? 6 : 7);
    expect(csv[0].split('\n')).toHaveLength(bars.length + 1);
    expect(new Set(bars.map(p => p.selection!.id)).size).toBe(6);
    for (const bar of bars) {
        const { Cat, Region } = bar.selection!.values;
        const col = model.columns.leaves.find(l => l.path[0].value === Cat)!;
        const row = model.rows.leaves.find(l => l.path[0].value === Region)!;
        expect(bar.x + bar.width! / 2).toBeCloseTo(model.frame.left + col.offset + col.size / 2);
        expect(bar.y + bar.height! / 2).toBeCloseTo(model.frame.top + row.offset + row.size / 2);
        expect(bar.width).toBeCloseTo(col.size * .9);
        expect(bar.height).toBeCloseTo(row.size * .9);
        expect(bar.selection!.predicates).toEqual([{ field: 'Region', value: Region }, { field: 'Cat', value: Cat }]);
        expect(bar.tooltip).toBe(`Region: ${Region}\nCat: ${Cat}`);
    }
});

test.each([true, false])('a single category axis fills the empty direction, transposed = %s', async transposed => {
    const axes = transposed ? { rows: [category] } : { columns: [category] };
    const { model, csv } = await drawn(chart(axes, { geoms: ['bar'] }, { stack: 'normalize' }), data);
    const bars = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter(p => p.selection);
    expect(bars).toHaveLength(3);
    expect(csv).toEqual(['Cat\nA\nB\nC']);
    for (const bar of bars) {
        expect(bar.width).toBeCloseTo(model.columns.leaves[0].size * (transposed ? 1 : .9));
        expect(bar.height).toBeCloseTo(model.rows.leaves[0].size * (transposed ? .9 : 1));
        expect(bar.tooltip).toMatch(/^Cat: [ABC]$/);
    }
});

test('categorical bars keep sparse cells empty and use channel values without adding a value axis', async () => {
    const { model } = await drawn(chart({ columns: [category], rows: [region], size: [mea('Sales')], color: [region] }, { geoms: ['bar'] }), orders.slice(1));
    const bars = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter(p => p.selection);
    expect(bars).toHaveLength(5);
    expect(new Set(bars.map(p => p.fill)).size).toBe(2);
    expect(new Set(bars.map(p => p.width)).size).toBe(3);
    expect(bars.every(p => p.tooltip!.includes('sum(Sales)'))).toBe(true);
});
