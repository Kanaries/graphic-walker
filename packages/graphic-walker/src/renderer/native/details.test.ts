import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { WorksheetModel } from '../../../../worksheet-renderer/src/types';
import { addFilterForQuery, chartToQuery } from '../../utils/workflow';
import { calc, chart, dim, drawn, local, mea } from './testing';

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
    // View Data turns the selected values into membership filters on the original dataset.
    const drill = addFilterForQuery({ workflow: [] }, east.selection!.predicates.map(({ field, value }) =>
        ({ fid: field, rule: { type: 'one of', value: [value] } })));
    expect(await local(orders, drill.workflow)).toEqual([orders[0], orders[1]]);
    expect(csv).toEqual(['Cat,Region,sum(Sales),sum(Cost)\nA,East,30,10\nA,West,6,12\nB,East,8,4']);
});

test('raw Details project the original measure alongside each record, including duplicates', async () => {
    const { model, sent, csv } = await drawn(chart(bars, { geoms: ['bar'], defaultAggregated: false }), [...orders, orders[0]]);
    expect(sent[0].workflow).toEqual([{ type: 'view', query: [{ op: 'raw', fields: ['Cat', 'Cost', 'Region', 'Sales'] }] }]);
    const items = marks(model);
    const tips = items.map((item) => item.tooltip);
    expect(items.find(({ selection }) => selection!.values.Sales === 20)!.selection!.predicates).toEqual([
        { field: 'Sales', value: 20 }, { field: 'Cat', value: 'A' }, { field: 'Region', value: 'East' }, { field: 'Cost', value: 9 },
    ]);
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

test('an aggregate expression typed as a dimension by the editor is a value on Details, not a grouping key', async () => {
    const region = { ...calc('lastRegion', 'Last region', 'max(Region)', 'aggregate'), analyticType: 'dimension' as const, semanticType: 'nominal' as const };
    const date = { ...dim('Order Date'), semanticType: 'temporal' as const, offset: 0 };
    const latest = { ...calc('lastDate', 'Last date', 'max("Order Date")', 'aggregate'), analyticType: 'dimension' as const, semanticType: 'temporal' as const, offset: 0 };
    const c = chart({
        ...bars, dimensions: [dim('Cat'), dim('Region'), date, region, latest], measures: [mea('Sales')], details: [region, latest],
    }, { geoms: ['bar'], timezoneDisplayOffset: 480 });
    const data = orders.map((row, i) => ({ ...row, 'Order Date': ['2024-01-02', '2024-01-01', '2024-02-01', '2024-05-05'][i] }));
    const reference = await local(data, chartToQuery(c).workflow);
    const { plan, model, csv } = await drawn(c, data);
    expect(plan.tasks[0].groupBy).toEqual(['Cat']);
    expect(c.encodings.details.map((f) => f.analyticType)).toEqual(['dimension', 'dimension']);
    const items = marks(model);
    expect(items.map(({ selection }) => selection!.values)).toEqual(reference.map((r) => ({
        Cat: r.Cat, __ws_rowm0: r.Sales_sum, __ws_detail0: r.lastRegion, __ws_detail1: r.lastDate,
    })));
    const a = items.find((item) => item.selection!.values.Cat === 'A')!;
    expect(a.selection!.predicates).toEqual([{ field: 'Cat', value: 'A' }]);
    expect(a.tooltip).toContain('Last region: West\nLast date: Jan 31, 2024, 16:00');
    expect(csv).toEqual(['Cat,sum(Sales),Last region,Last date\nA,36,West,2024-02-01\nB,8,East,2024-05-05']);
});

test.each(['epoch', 'ISO'])('a temporal measure on Details shows the %s date and exports the original value', async (kind) => {
    const date = { ...mea('Date', 'max'), semanticType: 'temporal' as const, offset: 0 };
    const asValue = (day: string) => kind === 'epoch' ? Date.parse(day) : day;
    const data = [
        { Cat: 'A', Sales: 10, Date: asValue('2024-01-01') }, { Cat: 'A', Sales: 6, Date: asValue('2024-02-01') },
        { Cat: 'B', Sales: 8, Date: asValue('2024-05-05') }, { Cat: 'C', Sales: 7, Date: null },
    ];
    const encodings = { ...bars, details: [date] };
    const config = { timezoneDisplayOffset: 480 };
    const raw = await drawn(chart(encodings, { ...config, defaultAggregated: false }), data);
    expect(marks(raw.model).map(({ tooltip }) => tooltip!.split('\n').pop())).toEqual([
        'Date: Dec 31, 2023, 16:00', 'Date: Jan 31, 2024, 16:00', 'Date: May 4, 2024, 16:00', 'Date: (null)',
    ]);
    expect(raw.csv).toEqual([`Cat,Sales,Date\nA,10,${data[0].Date}\nA,6,${data[1].Date}\nB,8,${data[2].Date}\nC,7,`]);
    const { model, csv } = await drawn(chart(encodings, config), data);
    // The legacy tooltip reads an aggregated date in the browser's zone, including daylight saving.
    const localTime = (day: string) => model.format.time(Date.parse(day) - new Date(day).getTimezoneOffset() * 60000);
    expect(marks(model).map(({ tooltip }) => tooltip!.split('\n').pop())).toEqual([
        `max(Date): ${localTime('2024-02-01')}`, `max(Date): ${localTime('2024-05-05')}`, 'max(Date): (null)',
    ]);
    expect(csv).toEqual([`Cat,sum(Sales),max(Date)\nA,16,${data[1].Date}\nB,8,${data[2].Date}\nC,7,`]);
});

test('a raw measure repeated on Details does not erase the box header from tooltips or selections', async () => {
    const { model } = await drawn(chart({ ...bars, details: [mea('Cat')] }, { geoms: ['boxplot'], defaultAggregated: false }), orders);
    const boxes = marks(model);
    expect(new Set(boxes.map((item) => item.selection!.id)).size).toBe(2);
    for (const { selection, tooltip } of boxes) {
        expect(selection!.predicates).toEqual([{ field: 'Cat', value: selection!.values.Cat }]);
        expect(tooltip).toContain(`Cat: ${selection!.values.Cat}\n`);
    }
});

test('a count of dates is numeric and a measure repeated on Details has one CSV column', async () => {
    const date = { ...mea('Date', 'count'), semanticType: 'temporal' as const };
    const data = orders.map((row) => ({ ...row, Date: '2024-01-01' }));
    const { model, csv } = await drawn(chart({ ...bars, details: [date, mea('Sales'), mea('Sales', 'mean')] }), data);
    expect(marks(model).map(({ tooltip }) => tooltip)).toContainEqual(expect.stringContaining('count(Date): 3'));
    expect(csv).toEqual(['Cat,sum(Sales),count(Date),mean(Sales)\nA,36,3,12\nB,8,1,8']);
});
