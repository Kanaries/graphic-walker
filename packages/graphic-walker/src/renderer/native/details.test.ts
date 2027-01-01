import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { WorksheetModel } from '../../../../worksheet-renderer/src/types';
import { calc, chart, dim, drawn, mea } from './testing';

const orders = [
    { Cat: 'A', Region: 'East', Sales: 10, Cost: 1, Weight: 5 },
    { Cat: 'A', Region: 'East', Sales: 20, Cost: 9, Weight: 5 },
    { Cat: 'A', Region: 'West', Sales: 6, Cost: 12, Weight: 2 },
    { Cat: 'B', Region: 'East', Sales: 8, Cost: 4, Weight: 30 },
];
const bars = { columns: [dim('Cat')], rows: [mea('Sales')], details: [dim('Region'), mea('Cost')] };
const marks = (model: WorksheetModel) =>
    buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter((item) => item.selection);

test('Details measures are aggregated at the grain of the mark and kept out of drill-down filters', async () => {
    const { model, sent, csv } = await drawn(chart(bars, { geoms: ['bar'] }), orders);
    expect(sent).toHaveLength(1);
    expect(sent[0].workflow).toEqual([{
        type: 'view',
        query: [{
            op: 'aggregate',
            groupBy: ['Cat', 'Region'],
            measures: [
                { field: 'Sales', agg: 'sum', asFieldKey: '__ws_rowm0' },
                { field: 'Cost', agg: 'sum', asFieldKey: '__ws_detail1' },
            ],
        }],
    }]);
    const items = marks(model);
    expect(items).toHaveLength(3);
    const east = items.find(({ selection }) => selection!.values.Cat === 'A' && selection!.values.Region === 'East')!;
    expect(east.tooltip).toContain('sum(Sales): 30');
    expect(east.tooltip).toContain('sum(Cost): 10');
    expect(east.selection!.predicates).toEqual([{ field: 'Cat', value: 'A' }, { field: 'Region', value: 'East' }]);
    expect(csv).toEqual(['Cat,Region,sum(Sales),sum(Cost)\nA,East,30,10\nA,West,6,12\nB,East,8,4']);
});

test('raw Details project the original measure alongside each record, including duplicates', async () => {
    const { model, sent, csv } = await drawn(chart(bars, { geoms: ['bar'], defaultAggregated: false }), [...orders, orders[0]]);
    expect(sent[0].workflow).toEqual([{ type: 'view', query: [{ op: 'raw', fields: ['Cat', 'Cost', 'Region', 'Sales'] }] }]);
    const tips = marks(model).map((item) => item.tooltip);
    expect(tips).toHaveLength(5);
    expect(tips.filter((tip) => tip?.includes('Sales: 10') && tip.includes('Cost: 1'))).toHaveLength(2);
    expect(tips).toContain('Sales: 20\nCat: A\nRegion: East\nCost: 9');
    expect(csv).toEqual(['Cat,Region,Sales,Cost\nA,East,10,1\nA,East,20,9\nA,West,6,12\nB,East,8,4\nA,East,10,1']);
});

test('a measure alone on Details retains its display name and units on a raw scatter plot', async () => {
    const weight = { ...mea('Weight'), name: 'Weight (kg)' };
    const c = chart({ columns: [mea('Sales')], rows: [mea('Cost')], details: [weight] }, { geoms: ['point'], defaultAggregated: false });
    const { model, sent, csv } = await drawn(c, orders);
    expect(sent[0].workflow).toEqual([{ type: 'view', query: [{ op: 'raw', fields: ['Cost', 'Sales', 'Weight'] }] }]);
    expect(marks(model).map((item) => item.tooltip)).toContain('Cost: 1\nSales: 10\nWeight (kg): 5');
    expect(csv).toEqual(['Cost,Sales,Weight (kg)\n1,10,5\n9,20,5\n12,6,2\n4,8,30']);
});

test('Details use the specified aggregate and resolve expressions just like axis measures', async () => {
    const cost = { ...mea('Cost', 'mean'), name: 'Cost (USD)' };
    const net = calc('Net', 'Net (USD)', 'sum(Sales) - sum(Cost)', 'aggregate');
    const c = chart({ ...bars, measures: [mea('Sales'), mea('Cost'), net], details: [dim('Region'), cost, net] });
    const { model, csv } = await drawn(c, orders);
    const tips = marks(model).map(({ tooltip }) => tooltip);
    expect(tips).toContain('sum(Sales): 30\nCat: A\nRegion: East\nmean(Cost (USD)): 5\nNet (USD): 20');
    expect(csv).toEqual(['Cat,Region,sum(Sales),mean(Cost (USD)),Net (USD)\nA,East,30,5,20\nA,West,6,12,-6\nB,East,8,4,4']);
});

test('a missing Details measure keeps the mark and remains distinguishable from zero', async () => {
    const data = [{ ...orders[0], Cost: null }, { ...orders[2], Cost: 0 }];
    const { model, csv } = await drawn(chart(bars, { geoms: ['bar'] }), data);
    const tips = marks(model).map(({ tooltip }) => tooltip);
    expect(tips).toHaveLength(2);
    expect(tips).toContain('sum(Sales): 10\nCat: A\nRegion: East\nsum(Cost): (null)');
    expect(tips).toContain('sum(Sales): 6\nCat: A\nRegion: West\nsum(Cost): 0');
    expect(csv).toEqual(['Cat,Region,sum(Sales),sum(Cost)\nA,East,10,\nA,West,6,0']);
});
