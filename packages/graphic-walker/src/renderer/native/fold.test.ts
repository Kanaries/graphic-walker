import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { MEA_KEY_ID, MEA_VAL_ID } from '../../constants';
import type { IViewField } from '../../interfaces';
import { chartToWorksheet, markFields } from './adapter';
import { drawnAtGrain } from './having';
import { calc, chart, dim, drawn, mea } from './testing';

const key = { ...dim(MEA_KEY_ID), name: 'Measure Names' };
const value = { ...mea(MEA_VAL_ID), name: 'Measure Values' };
const sales = { ...mea('sales'), name: 'Sales' };
const cost = { ...mea('cost'), name: 'Cost' };
const shelves = {
    dimensions: [dim('cat'), key], measures: [sales, cost, value],
    columns: [dim('cat')], rows: [value], color: [key],
};
const rows = [
    { cat: 'A', sales: 10, cost: 2 }, { cat: 'A', sales: 10, cost: 2 },
    { cat: 'B', sales: 7, cost: 4 }, { cat: 'C', sales: 5, cost: 1 },
];
const config = { geoms: ['bar'], folds: ['sales', 'cost'] };

test('query both source measures once and fold their aggregates for marks, legends, tooltips and CSV', async () => {
    const { sent, model, marks, csv, plan } = await drawn(chart(shelves, config), rows);
    expect(sent).toHaveLength(1);
    expect(sent[0].workflow).toMatchObject([{ type: 'view', query: [{ op: 'aggregate', groupBy: ['cat'],
        measures: [{ field: 'sales', agg: 'sum' }, { field: 'cost', agg: 'sum' }] }] }]);
    expect(JSON.stringify(sent)).not.toContain('gw_mea_');
    expect(marks).toHaveLength(6);
    expect(model.colors).toEqual(['sum(Cost)', 'sum(Sales)']);
    const scene = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const a = scene.items.find(p => p.selection?.values.cat === 'A' && p.selection.values[MEA_KEY_ID] === 'sum(Sales)');
    expect(markFields(a!.selection!.predicates, plan.spec.fold)).toEqual({ cat: 'A' });
    expect(a?.tooltip).toContain('sum(Measure Values): 20');
    expect(csv).toEqual(['cat,Measure Names,sum(Measure Values)\nA,sum(Sales),20\nA,sum(Cost),4\nB,sum(Sales),7\nB,sum(Cost),4\nC,sum(Sales),5\nC,sum(Cost),1']);
});

test('a raw fold preserves identical observations, nulls, field labels and both channels', async () => {
    const { sent, marks, csv, model, plan } = await drawn(chart({ ...shelves, rows: [sales], size: [value] },
        { ...config, geoms: ['point'], defaultAggregated: false }), [...rows, { cat: 'C', sales: 7, cost: null }]);
    expect(sent).toHaveLength(1);
    expect(sent[0].workflow).toMatchObject([{ type: 'view', query: [{ op: 'raw', fields: ['cat', 'sales', 'cost'] }] }]);
    expect(marks).toHaveLength(10);
    const scene = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const selected = scene.items.find(p => p.selection?.values.cat === 'A' && p.selection.values[MEA_KEY_ID] === 'Cost');
    expect(markFields(selected!.selection!.predicates, plan.spec.fold)).toEqual({ cat: 'A', sales: 10, cost: 2 });
    expect(marks.filter(r => r.cat === 'A' && r[MEA_KEY_ID] === 'Cost' && r[MEA_VAL_ID] === 2)).toHaveLength(2);
    expect(marks.find(r => r[MEA_VAL_ID] === null)).toMatchObject({ cat: 'C', sales: 7, [MEA_KEY_ID]: 'Cost' });
    expect(csv[0].split('\n')).toHaveLength(11);
});

test('HAVING, ordering and limits run before expansion and preserve the selected measure aggregation', async () => {
    const { sent, plan, having, csv } = await drawn(chart({
        ...shelves, columns: [{ ...dim('cat'), sort: 'ascending' }], rows: [{ ...value, aggName: 'mean' }],
        filters: [{ ...sales, enableAgg: true, rule: { type: 'range', value: [6, null] } }],
    }, { ...config, limit: 1 }), rows);
    expect(drawnAtGrain(plan, having!.groupBy)).toBe(true);
    expect(sent[0].limit).toBe(1);
    expect(sent[0].workflow.map(s => s.type)).toEqual(['view', 'filter', 'sort']);
    expect(sent[0].workflow.at(-1)).toMatchObject({ by: ['__ws_fold_0', '__ws_fold_1'], sort: 'ascending' });
    expect(csv[0].split('\n').slice(1)).toEqual(['B,mean(Sales),7', 'B,mean(Cost),4']);
});

test('a folded aggregate expression is resolved by the host and the axis uses its display name', async () => {
    const margin = calc('margin', 'Margin', 'sum("Sales") - sum("Cost")', 'aggregate');
    const { csv, model } = await drawn(chart({ ...shelves, columns: [key], color: [dim('cat')], measures: [...shelves.measures, margin] },
        { ...config, geoms: ['line'], folds: ['margin', 'cost'] }), rows);
    expect(csv[0]).toContain('Margin,A,16');
    expect(model.columns.leaves.map(l => l.path[0].value)).toEqual(['Margin', 'sum(Cost)']);
});

test('incomplete virtual pairs and unavailable measures are rejected before querying', () => {
    for (const [color, measures] of [[[], shelves.measures], [[key], [value]]] as [IViewField[], IViewField[]][]) {
        expect(chartToWorksheet(chart({ ...shelves, color, measures }, config)).error).toMatch(/Measure/);
    }
});

test('a sum on Rows and a mean on Text request separate aggregates for each source', async () => {
    const { csv, model, sent } = await drawn(chart({ ...shelves, text: [{ ...value, aggName: 'mean' }] }, config), rows);
    expect(csv[0].split('\n').slice(0, 3)).toEqual([
        'cat,Measure Names,sum(Measure Values),mean(Measure Values)', 'A,Sales,20,10', 'A,Cost,4,2',
    ]);
    expect(sent[0].workflow).toMatchObject([{ type: 'view', query: [{ op: 'aggregate', measures: [
        { field: 'sales', agg: 'sum' }, { field: 'sales', agg: 'mean' }, { field: 'cost', agg: 'sum' }, { field: 'cost', agg: 'mean' },
    ] }] }]);
    const scene = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const a = scene.items.find(p => p.selection?.values.cat === 'A' && p.selection.values[MEA_KEY_ID] === 'Sales');
    expect(a?.tooltip).toContain('sum(Measure Values): 20');
    expect(a?.tooltip).toContain('mean(Measure Values): 10');
});

test('nested ranking by an ordinary measure duplicates the category totals without changing their grain', async () => {
    const { sent, model } = await drawn(chart({ ...shelves, columns: [key, { ...dim('cat'), sort: 'ascending' }],
        rows: [sales], color: [], size: [value] }, { ...config, geoms: ['point'], defaultAggregated: false }),
        [...rows, { cat: 'A', sales: 1, cost: 20 }]);
    expect(sent[1].workflow).toMatchObject([{ type: 'view', query: [{ op: 'aggregate', groupBy: ['cat'], measures: [{ field: 'sales', agg: 'sum' }] }] }]);
    expect(model.columns.leaves.map(l => l.path[1].value)).toEqual(['C', 'B', 'A', 'C', 'B', 'A']);
});

test('a folded member with no values sorts after a genuine zero', async () => {
    const { model } = await drawn(chart({ ...shelves, columns: [{ ...dim('cat'), sort: 'ascending' }] }, config),
        [...rows, { cat: '0', sales: null, cost: null }, { cat: 'Z', sales: 0, cost: 0 }]);
    expect(model.columns.leaves.map(l => l.path[0].value)).toEqual(['Z', 'C', 'B', 'A', '0']);
});

test('identical display names still select the right raw fields', async () => {
    const measures = [{ ...sales, name: 'Amount' }, { ...cost, name: 'Amount' }, value];
    const { plan, model } = await drawn(chart({ ...shelves, measures }, { ...config, defaultAggregated: false }), rows);
    const scene = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    expect(model.colors).toEqual(['Amount', 'Amount (cost)']);
    const a = scene.items.find(p => p.selection?.values.cat === 'A' && p.selection.values[MEA_KEY_ID] === 'Amount (cost)');
    expect(markFields(a!.selection!.predicates, plan.spec.fold)).toEqual({ cat: 'A', cost: 2 });
});

test('ordinary measures rank records before the source measures of a folded shelf', async () => {
    const profit = mea('profit');
    const { sent, marks } = await drawn(chart({
        ...shelves, columns: [{ ...dim('cat'), sort: 'ascending' }],
        measures: [...shelves.measures, profit], size: [profit],
    }, { ...config, limit: 1 }), [
        { cat: 'A', sales: 20, cost: 4, profit: 1 }, { cat: 'B', sales: 5, cost: 2, profit: 4 },
    ]);
    expect(sent[0].workflow.at(-1)).toMatchObject({ by: ['__ws_size', '__ws_fold_0', '__ws_fold_1'], sort: 'ascending' });
    expect(marks.map(m => m.cat)).toEqual(['A', 'A']);
});

test.each(['line', 'area', 'trail'] as const)('implicit Measure Names on Details separate folded %s paths', async mark => {
    const { model, marks } = await drawn(chart({ ...shelves, color: [], details: [key] }, { ...config, geoms: [mark] }), rows);
    expect(marks).toHaveLength(6);
    const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const paths = items.filter(p => p.layer === 'body' && !p.under && p.kind === (mark === 'line' ? 'path' : 'shape'));
    expect(paths).toHaveLength(2);
});
