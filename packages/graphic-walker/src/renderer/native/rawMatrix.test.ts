import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { IDataQueryPayload, IRow } from '../../interfaces';
import { chartToQuery } from '../../utils/workflow';
import { calc, chart, dim, drawn, mea } from './testing';

const sales = mea('Sales'), cost = mea('Cost'), profit = mea('Profit'), weight = mea('Weight');
const cat = dim('Cat');
const matrix = { columns: [sales, cost], rows: [profit, weight], color: [cat] };
const data: IRow[] = [
    { Cat: 'A', Sales: 10, Cost: 2, Profit: 8, Weight: 5, Unused: 1 },
    { Cat: 'A', Sales: 10, Cost: 3, Profit: 7, Weight: 5, Unused: 2 },
    { Cat: 'A', Sales: 10, Cost: 2, Profit: 8, Weight: 5, Unused: 1 },
    { Cat: 'B, "large"', Sales: 6, Cost: 1, Profit: 5, Weight: 4, Unused: 4 },
];

test('a raw matrix requests all plotted columns together and exports every host row once', async () => {
    // The host projects the requested fields and picks its own row and property order.
    const host = async ({ workflow }: IDataQueryPayload) => {
        const view = workflow.find((step) => step.type === 'view');
        const query = view?.type === 'view' ? view.query[0] : undefined;
        if (query?.op !== 'raw') throw new Error('Expected the source rows.');
        const keys = [...query.fields].reverse();
        return [...data].reverse().map((row) => Object.fromEntries(keys.map((key) => [key, row[key]])));
    };
    const c = chart(matrix, { geoms: ['point'], defaultAggregated: false });
    const { plan, sent, model, csv } = await drawn(c, [], host);
    expect(sent.map(({ workflow }) => workflow)).toEqual([chartToQuery(c).workflow]);
    expect(new Set(plan.bindings.map(({ taskId }) => taskId)).size).toBe(1);
    expect(csv).toEqual(['Cat,Sales,Cost,Profit,Weight\n"B, ""large""",6,1,5,4\nA,10,2,8,5\nA,10,3,7,5\nA,10,2,8,5']);
    expect(model.panes).toHaveLength(4);
    const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    for (const pane of model.panes) {
        const x = pane.column.branch.position!.field, y = pane.row.branch.position!.field;
        const points = items.filter(({ selection }) => selection?.paneId === pane.id);
        expect(points).toHaveLength(data.length);
        for (const { selection, tooltip } of points) {
            const row = selection!.values;
            expect(selection!.predicates).toEqual([{ field: y, value: row[y] }, { field: x, value: row[x] }, { field: 'Cat', value: row.Cat }]);
            expect(tooltip).toEqual(`${y}: ${row[y]}\n${x}: ${row[x]}\nCat: ${row.Cat}`);
        }
    }
});

test.each([false, true])('repeated bars export the same filtered and limited rows on both axes (transpose = %s)', async (transpose) => {
    const category = { ...cat, sort: 'descending' as const };
    const axes = transpose ? { rows: [category], columns: [sales, cost] } : { columns: [category], rows: [sales, cost] };
    const c = chart({ ...axes, filters: [{ ...dim('Region'), rule: { type: 'one of', value: ['East'] } }] },
        { geoms: ['bar'], defaultAggregated: false, limit: 2 });
    const { sent, model, csv } = await drawn(c, [
        { Cat: 'A', Region: 'West', Sales: 100, Cost: 9 }, { Cat: 'A', Region: 'East', Sales: 3, Cost: 1 },
        { Cat: 'B', Region: 'East', Sales: 6, Cost: 5 }, { Cat: 'A', Region: 'East', Sales: 7, Cost: 2 },
    ]);
    expect(sent).toHaveLength(2);
    const [records, ranking] = sent;
    expect(records.limit).toBe(2);
    expect(records.workflow).toMatchObject([
        { type: 'filter' }, { type: 'view', query: [{ op: 'raw', fields: ['Cat', 'Sales', 'Cost'] }] }, { type: 'sort', sort: 'descending' },
    ]);
    expect(ranking.limit).toBeUndefined();
    expect(ranking.workflow).toMatchObject([{ type: 'filter' }, { type: 'view', query: [{ op: 'aggregate', groupBy: ['Cat'] }] }]);
    expect(csv).toEqual(['Cat,Sales,Cost\nA,7,2\nB,6,5']);
    expect(model.panes.map((pane) => pane.marks.length)).toEqual([2, 2]);
});

test('a repeated computed measure and its label share a single raw CSV column', async () => {
    const margin = calc('Margin', 'Margin, USD', 'Sales - Cost', 'row');
    const c = chart({ measures: [sales, cost, margin], columns: [cat], rows: [sales, margin], text: [margin] },
        { geoms: ['bar'], defaultAggregated: false });
    const { sent, csv } = await drawn(c, data.slice(0, 2));
    expect(sent).toHaveLength(1);
    expect(sent[0].workflow).toMatchObject([{ type: 'transform' }, { type: 'view', query: [{ op: 'raw', fields: ['Cat', 'Sales', 'Margin'] }] }]);
    expect(csv).toEqual(['Cat,Sales,"Margin, USD"\nA,10,8\nA,10,7']);
});

test('aggregated matrices still group before rendering the same four panes', async () => {
    const { sent, model, csv } = await drawn(chart(matrix, { geoms: ['point'] }), data);
    expect(sent).toHaveLength(1);
    expect(sent[0].workflow).toMatchObject([{ type: 'view', query: [{ op: 'aggregate', groupBy: ['Cat'] }] }]);
    expect(model.panes.map((pane) => pane.marks.length)).toEqual([2, 2, 2, 2]);
    expect(csv).toEqual(['Cat,sum(Profit),sum(Sales),sum(Cost),sum(Weight)\nA,23,30,7,15\n"B, ""large""",5,6,1,4']);
});

test.each(['quantitative', 'temporal'] as const)('a continuous %s dimension precedes raw measures in the shared table', async semanticType => {
    const rank = { ...dim('Rank'), semanticType, offset: 0 };
    const axes = semanticType === 'temporal' ? { columns: [rank], rows: [sales, cost] } : { rows: [rank], columns: [sales, cost] };
    const c = chart({ ...axes, color: [cat] }, { geoms: ['point'], defaultAggregated: false });
    const { sent, csv } = await drawn(c, data.map((r, i) => ({ ...r, Rank: semanticType === 'temporal' ? '2024-01-01' : i })));
    expect(sent[0].workflow).toEqual(chartToQuery(c).workflow);
    expect(csv[0].split('\n')[0]).toBe('Rank,Cat,Sales,Cost');
});

test('a repeated raw box plot keeps its separate sample statistics and exports one row per observation', async () => {
    const c = chart({ columns: [cat], rows: [sales, cost] }, { geoms: ['boxplot'], defaultAggregated: false });
    const { model, sent, csv } = await drawn(c, data);
    expect(sent).toHaveLength(1);
    expect(csv).toHaveLength(1);
    expect(csv[0].split('\n')).toHaveLength(5);
    expect(model.panes.flatMap(pane => pane.marks).filter(mark => mark.record.Cat === 'A').map(m => m.box?.median)).toEqual([10, 2]);
});
