import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { IDataQueryPayload, IRow } from '../../interfaces';
import { chartToQuery } from '../../utils/workflow';
import { calc, chart, dim, drawn, local, mea } from './testing';

const orders: IRow[] = [
    { Cat: 'A', Sales: 5, Cost: 3 }, { Cat: 'B', Sales: 5, Cost: 1 },
    { Cat: 'C', Sales: 5, Cost: 2 }, { Cat: 'D', Sales: 4, Cost: 8 },
];

// The row engine retains every input column. A remote host may only return the requested fields.
async function projected({ workflow, limit }: IDataQueryPayload) {
    const view = workflow.find((step) => step.type === 'view');
    const query = view?.type === 'view' ? view.query[0] : undefined;
    const data = query?.op === 'raw' ? orders.map((row) => Object.fromEntries(query.fields.map((k) => [k, row[k]]))) : orders;
    return local(data, workflow, limit);
}

for (const aggregated of [true, false]) for (const transpose of [false, true]) {
    describe(`${aggregated ? 'aggregate' : 'raw'} limits with measures on ${transpose ? 'columns' : 'rows'}`, () => {
        for (const placement of ['axis', 'color', 'details'] as const) {
            test.each(['ascending', 'descending'] as const)(`a tie uses the second measure on ${placement} in %s order`, async (sort) => {
                const members = [{ ...dim('Cat'), sort }];
                const measures = placement === 'axis' ? [mea('Sales'), mea('Cost')] : [mea('Sales')];
                const axes = transpose ? { rows: members, columns: measures } : { columns: members, rows: measures };
                const c = chart({ ...axes, ...(placement === 'axis' ? {} : { [placement]: [mea('Cost')] }) },
                    { geoms: [placement === 'details' ? 'point' : 'bar'], defaultAggregated: aggregated, limit: 2 });
                const { workflow, limit } = chartToQuery(c);
                const reference = await local(orders, workflow, limit);
                const selected = sort === 'ascending' ? ['D', 'B'] : ['A', 'C'];
                expect(reference.map((row) => row.Cat)).toEqual(selected);
                const { sent, model, csv } = await drawn(c, [], projected);
                const [records, ranking] = sent;
                const axis = transpose ? 'column' : 'row';
                const secondary = placement === 'axis' ? `${axis}m1` : placement === 'color' ? 'color' : 'detail0';
                const by = aggregated ? [`__ws_${axis}m0`, `__ws_${secondary}`] : ['Sales', 'Cost'];
                expect(records.limit).toBe(2);
                expect(records.workflow.at(-1)).toEqual({ type: 'sort', by, sort });
                expect(ranking.limit).toBeUndefined();
                expect(ranking.workflow.map((step) => step.type)).toEqual(['view']);
                const header = aggregated ? 'Cat,sum(Sales),sum(Cost)' : 'Cat,Sales,Cost';
                expect(csv).toEqual([[header, ...reference.map((row) => [row.Cat, row[aggregated ? 'Sales_sum' : 'Sales'], row[aggregated ? 'Cost_sum' : 'Cost']].join(','))].join('\n')]);
                const scene = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
                const picks = scene.items.filter(({ selection }) => selection).map(({ selection }) => selection!.values.Cat);
                expect(new Set(picks)).toEqual(new Set(selected));
                expect(picks).toHaveLength(placement === 'axis' ? 4 : 2);
            });
        }
    });
}

test('the editor compares all visible measures in encoding order, even across repeated axes and channels', async () => {
    const c = chart({
        columns: [{ ...dim('Cat'), sort: 'ascending' }], rows: [mea('Sales'), mea('Cost')],
        color: [mea('Profit')], opacity: [mea('Tax')], size: [mea('Weight')], details: [dim('Region'), mea('Fee')], text: [mea('Sales', 'mean')],
    }, { geoms: ['bar'], limit: 1 });
    const data = ['A', 'B'].map((Cat, i) => ({ Cat, Region: 'East', Sales: 5, Cost: 1, Profit: 4, Tax: 2, Weight: 3 - i, Fee: i }));
    const { sent, marks } = await drawn(c, data);
    const reference = chartToQuery(c);
    const step = sent[0].workflow.at(-1);
    const view = sent[0].workflow[0];
    const query = view.type === 'view' ? view.query[0] : undefined;
    if (step?.type !== 'sort' || query?.op !== 'aggregate') throw new Error('Expected an ordered aggregate.');
    const keys = new Map(query.measures.map((m) => [m.asFieldKey, `${m.field}_${m.agg}`]));
    expect({ ...step, by: step.by.map((key) => keys.get(key)) }).toEqual(reference.workflow.at(-1));
    expect(marks.map((row) => row.Cat)).toEqual(['B', 'B']);
});

test('a continuous dimension can limit by an aggregate expression on Details after a tie', async () => {
    const margin = calc('Margin', 'Margin', 'sum(Sales) - sum(Cost)', 'aggregate');
    const c = chart({
        measures: [mea('Sales'), mea('Cost'), margin], rows: [mea('Sales')], details: [margin],
        columns: [{ ...dim('X'), semanticType: 'quantitative', sort: 'ascending' }],
    }, { geoms: ['point'], limit: 1 });
    const { sent, plan, csv } = await drawn(c, [{ X: 1, Sales: 4, Cost: 1 }, { X: 2, Sales: 2, Cost: 1 }, { X: 2, Sales: 2, Cost: 2 }]);
    expect(plan.rankings).toEqual([]);
    expect(sent[0].workflow.at(-1)).toEqual({ type: 'sort', by: ['__ws_rowm0', '__ws_detail0'], sort: 'ascending' });
    expect(csv).toEqual(['X,sum(Sales),Margin\n2,4,1']);
});

test('no limit or no sort keeps query arrival order and leaves the member order separate', async () => {
    const shelves = { columns: [dim('Cat')], rows: [mea('Sales')], color: [mea('Cost')] };
    const unsorted = await drawn(chart(shelves, { limit: 1 }), orders);
    expect(unsorted.csv).toEqual(['Cat,sum(Sales),sum(Cost)\nA,5,3']);
    const unlimited = await drawn(chart({ ...shelves, columns: [{ ...dim('Cat'), sort: 'descending' }] }), orders);
    expect(unlimited.sent[0].workflow.map((step) => step.type)).toEqual(['view']);
    expect(unlimited.plan.rankings.map(({ by }) => by.field)).toEqual(['Sales']);
    expect(unlimited.csv).toEqual(['Cat,sum(Sales),sum(Cost)\nA,5,3\nB,5,1\nC,5,2\nD,4,8']);
});

test('hidden Details and dimension expressions supply no secondary measure keys', async () => {
    const columns = [{ ...dim('Cat'), sort: 'ascending' as const }];
    const text = await drawn(chart({ columns, text: [mea('Sales')], details: [mea('Cost')] }, { geoms: ['text'], limit: 1 }), orders.slice(0, 2));
    expect(text.sent[0].workflow.at(-1)).toEqual({ type: 'sort', by: ['__ws_text'], sort: 'ascending' });
    expect(text.csv).toEqual(['Cat,sum(Sales)\nA,5']);
    const region = { ...calc('Last', 'Last', 'max(Region)', 'aggregate'), semanticType: 'nominal' as const, analyticType: 'dimension' as const };
    const c = chart({ columns, rows: [mea('Sales')], dimensions: [dim('Cat'), dim('Region'), region], details: [region, mea('Cost')] }, { limit: 1 });
    const { sent, csv } = await drawn(c, orders.slice(0, 2).map((row, i) => ({ ...row, Region: i ? 'West' : 'East' })));
    expect(sent[0].workflow.at(-1)).toEqual({ type: 'sort', by: ['__ws_rowm0', '__ws_detail1'], sort: 'ascending' });
    expect(csv).toEqual(['Cat,sum(Sales),Last,sum(Cost)\nB,5,West,1']);
});

test('the host resolves nulls and full ties before the row limit', async () => {
    const c = chart({ columns: [{ ...dim('Cat'), sort: 'descending' }], rows: [mea('Sales')], details: [mea('Cost')] },
        { defaultAggregated: false, geoms: ['point'], limit: 2 });
    const data = [{ Cat: 'Z', Sales: 5, Cost: null }, { Cat: 'B', Sales: 5, Cost: 1 }, { Cat: 'A', Sales: 5, Cost: 1 }, { Cat: 'C', Sales: 5, Cost: 1 }];
    const { csv } = await drawn(c, data);
    expect(csv).toEqual(['Cat,Sales,Cost\nB,5,1\nA,5,1']);
});

test.each(['size', 'opacity', 'details'])('a large limit does not change member ranking by the only measure on %s', async channel => {
    const shelves = { columns: [{ ...dim('Cat'), sort: 'descending' as const }], rows: [{ ...dim('Region'), sort: 'descending' as const }],
        [channel]: [mea('Sales')] };
    const data = orders.map((r, i) => ({ ...r, Region: i < 2 ? 'East' : 'West' }));
    const unlimited = await drawn(chart(shelves, { geoms: ['point'] }), data);
    const limited = await drawn(chart(shelves, { geoms: ['point'], limit: 1000 }), data);
    for (const axis of ['columns', 'rows'] as const) {
        expect(unlimited.model[axis].leaves.map(l => l.path)).toEqual(limited.model[axis].leaves.map(l => l.path));
    }
    expect(unlimited.plan.rankings.map(r => r.by.field)).toEqual(['Sales', 'Sales']);
    expect(limited.plan.rankings.map(r => r.by.field)).toEqual(['Sales', 'Sales']);
});

test('an inactive aggregate expression preserves the editor sort direction without joining the raw query', async () => {
    const expr = calc('Ratio', 'Ratio', 'sum(Sales) / sum(Cost)', 'aggregate');
    const c = chart({ columns: [{ ...dim('Cat'), sort: 'ascending' }], rows: [dim('Region'), expr],
        color: [mea('Sales')], details: [mea('Cost')] }, { geoms: ['point'], defaultAggregated: false, limit: 1 });
    const { sent, csv } = await drawn(c, orders.slice(0, 2).map(r => ({ ...r, Region: 'East' })));
    expect(sent[0].workflow.at(-1)).toEqual({ type: 'sort', by: ['Sales', 'Cost'], sort: 'ascending' });
    expect(csv[0]).toContain('East,B,1,5');
});

test('a text chart ranks records by the color measure before Text, independently of member order', async () => {
    const c = chart({ columns: [{ ...dim('Cat'), sort: 'ascending' }], text: [mea('Sales')], color: [mea('Cost')] }, { geoms: ['text'], limit: 1 });
    const { sent, marks } = await drawn(c, orders);
    expect(sent[0].workflow.at(-1)).toEqual({ type: 'sort', by: ['__ws_color', '__ws_text'], sort: 'ascending' });
    expect(marks.map(m => m.Cat)).toEqual(['B']);
});
