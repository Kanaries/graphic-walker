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

test('a size range affects only category bands and leaves the smaller mark clickable', async () => {
    const c = chart({ columns: [category], size: [mea('Sales')], color: [region] }, { geoms: ['bar'] },
        { scale: { size: { rangeMin: 5, rangeMax: 100 } } });
    const { model, csv } = await drawn(c, [{ Cat: 'A', Region: 'East', Sales: 0 }, { Cat: 'A', Region: 'West', Sales: 9 }]);
    const viewport = { x: 0, y: 0, width: model.width, height: model.height };
    const bars = buildScene(model, viewport).items.filter(p => p.selection);
    expect(bars.map(p => p.selection!.values.Region)).toEqual(['West', 'East']);
    expect(bars.map(p => p.width)).toEqual([model.columns.leaves[0].size, 5]);
    expect(bars.every(p => p.height === model.rows.leaves[0].size)).toBe(true);
    expect(csv[0].split('\n').slice(1)).toEqual(['A,East,0', 'A,West,9']);
    const selected = buildScene(model, viewport, { selected: new Set([bars[1].selection!.id]) }).items.filter(p => p.selection);
    expect(selected[0].opacity).toBeLessThan(selected[1].opacity ?? 1);
});

test('faceted bars keep their label, source fields and exact sparse intersection', async () => {
    const c = chart({ columns: [dim('Group'), category], rows: [region], text: [mea('Sales')] }, { geoms: ['bar'] });
    const { model } = await drawn(c, orders.slice(1).map((order, i) => ({ ...order, Group: i < 2 ? 'X' : 'Y' })));
    const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const bars = items.filter(p => p.selection);
    expect(model.panes).toHaveLength(2);
    expect(bars.map(p => p.selection!.values).map(r => [r.Group, r.Cat, r.Region])).toEqual([
        ['X', 'B', 'East'], ['X', 'C', 'East'], ['Y', 'A', 'West'], ['Y', 'B', 'West'], ['Y', 'C', 'West'],
    ]);
    expect(items.filter(p => p.layer === 'body' && p.kind === 'text').map(p => p.text)).toEqual(['20', '30', '10', '20', '30']);
});

test.each([false, true])('the visible label belongs to the topmost bar, sized = %s', async sized => {
    const c = chart({ columns: [category], text: [mea('Sales')], color: [region], size: sized ? [mea('Sales')] : [] }, { geoms: ['bar'] });
    const { model } = await drawn(c, [{ Cat: 'A', Region: 'East', Sales: 10 }, { Cat: 'A', Region: 'West', Sales: 20 }]);
    const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const front = items.filter(p => p.selection).at(-1)!;
    const text = items.filter(p => p.layer === 'body' && p.kind === 'text').map(p => p.text);
    expect(text).toEqual([sized ? '10' : '20']);
    expect(front.tooltip).toContain('sum(Sales): ' + text[0]);
    expect(front.selection!.values.Region).toBe(sized ? 'East' : 'West');
});

test('a label that cannot fit cannot expose the label of the bar behind it', async () => {
    const c = chart({ columns: [category], text: [mea('Sales')], color: [region], size: [mea('Size')] }, { geoms: ['bar'] },
        { scale: { size: { rangeMin: 0, rangeMax: 100 } } });
    const { model } = await drawn(c, [{ Cat: 'A', Region: 'East', Sales: 12345678, Size: 60 }, { Cat: 'A', Region: 'West', Sales: 20, Size: 100 }]);
    const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    expect(items.filter(p => p.selection).map(p => p.width)).toEqual([40, 24]);
    expect(items.filter(p => p.layer === 'body' && p.kind === 'text')).toHaveLength(0);
});

test.each([true, false])('category vs date marks use the timestamp as a position, transposed = %s', async transpose => {
    const date = { ...dim('Date'), semanticType: 'temporal' as const, offset: 0 };
    const axes = transpose ? { columns: [date], rows: [category] } : { columns: [category], rows: [date] };
    for (const stack of ['stack', 'normalize', 'center'] as const) {
        const { model } = await drawn(chart(axes, { geoms: ['bar'], timezoneDisplayOffset: 0 }, { stack }),
            ['2024-01-01', '2024-02-01'].map(Date => ({ Cat: 'A', Date })));
        const bars = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter(p => p.selection);
        expect(bars).toHaveLength(2);
        expect(bars.map(p => transpose ? p.width : p.height)).toEqual([5, 5]);
        const domain = transpose ? model.panes[0].xDomain : model.panes[0].yDomain;
        expect(domain[0]).toBeGreaterThan(Date.parse('2023-01-01'));
        expect(domain[1]).toBeLessThan(Date.parse('2025-01-01'));
        expect(bars[0].tooltip).toContain('Jan 1, 2024');
        expect(bars[1].tooltip).toContain('Feb 1, 2024');
    }
});
