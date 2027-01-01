import { DEFAULT_DATASET } from '../constants';
import type { IViewField } from '../interfaces';
import { join } from '../lib/join';
import { newChart } from '../models/visSpecHistory';
import { getFieldIdentifier } from '.';
import { datasetComputation, planDatasets } from './datasets';
import { chartToQuery, chartToWorkflow } from './workflow';

const dim = (dataset: string, fid: string): IViewField => ({ dataset, fid, name: fid, analyticType: 'dimension', semanticType: 'nominal' });
const customer = dim('customers', 'name');
const order = dim('orders', 'name');
const key = { ...dim('orders', 'customer'), foreign: { dataset: 'customers', fid: 'id' } };
const sales: IViewField = { ...dim('orders', 'sales'), analyticType: 'measure', semanticType: 'quantitative', aggName: 'sum' };
function example() {
    const chart = newChart([customer, dim('customers', 'id'), order, key, sales], 'Orders');
    chart.encodings.rows = [customer, order];
    chart.encodings.columns = [sales];
    return chart;
}

test('retains single-table identifiers and query shape without dataset metadata', () => {
    const field = { ...customer, dataset: undefined };
    const chart = newChart([field], 'Single');
    chart.encodings.rows = [field];
    expect(getFieldIdentifier(field)).toBe('name');
    expect(chartToWorkflow(chart)).toEqual({ workflow: [{ type: 'view', query: [{ op: 'aggregate', groupBy: ['name'], measures: [] }] }] });
    expect(chartToQuery(chart).datasets).toEqual([DEFAULT_DATASET]);
    const fn = jest.fn();
    expect(datasetComputation(planDatasets(chart), fn)).toBe(fn);
});

test('matches the saved v0.4.65 wire aliases and resolves equal names without mutating the chart', () => {
    const chart = example();
    const before = JSON.stringify(chart);
    const query = chartToQuery(chart);
    expect(query.datasets).toEqual(['customers', 'orders']);
    expect(query.workflow).toEqual([
        { type: 'join', foreigns: [{ type: 'inner', keys: [
            { dataset: 'orders', field: 'customer', as: 'kst0mw452o' },
            { dataset: 'customers', field: 'id', as: 'wvjl67o803' },
        ] }] },
        { type: 'view', query: [{ op: 'aggregate', groupBy: ['wvjl67o803.name', 'kst0mw452o.name'],
            measures: [{ field: 'kst0mw452o.sales', agg: 'sum', asFieldKey: 'kst0mw452o.sales_sum' }] }] },
    ]);
    expect(JSON.stringify(chart)).toBe(before);
    expect(chartToQuery(JSON.parse(before))).toEqual(query);
    expect(getFieldIdentifier(planDatasets(chart).chart.encodings.rows[1])).toBe('["name","orders"]');
    expect(getFieldIdentifier(customer)).not.toBe(getFieldIdentifier(order));
});

test('joins local duplicates without matching null keys', () => {
    const plan = planDatasets(example());
    const rows = join({
        customers: [{ id: 1, name: 'Jo' }, { id: 1, name: 'Li' }, { id: null, name: 'Missing' }],
        orders: [{ customer: 1, name: 'Soap' }, { customer: null, name: 'Skip' }],
    }, plan.join!);
    expect(rows.map((row) => [row['wvjl67o803.name'], row['kst0mw452o.name']])).toEqual([['Jo', 'Soap'], ['Li', 'Soap']]);
});

test('queries a single secondary dataset without a join or aliases', () => {
    const chart = example();
    chart.encodings.rows = [order];
    expect(chartToQuery(chart)).toMatchObject({ datasets: ['orders'], workflow: [{ type: 'view', query: [{ groupBy: ['name'] }] }] });
});

test('includes intermediate datasets, preserves explicit paths and scopes filters', () => {
    const chart = example();
    const region = { ...dim('regions', 'name'), joinPath: [
        { from: 'regions', fid: 'id', to: 'orders', tid: 'region' },
        { from: 'orders', fid: 'customer', to: 'customers', tid: 'id' },
    ] };
    chart.encodings.columns = [];
    chart.encodings.rows = [customer];
    chart.encodings.filters = [{ ...region, rule: { type: 'one of', value: ['West'] } }];
    const query = chartToQuery(chart);
    expect(query.datasets.sort()).toEqual(['customers', 'orders', 'regions']);
    expect(query.workflow.map((s) => s.type)).toEqual(['join', 'filter', 'view']);
    expect(query.workflow[1]).toMatchObject({ filters: [{ fid: expect.stringMatching(/^[a-z0-9]+\.name$/) }] });
});

test('projects computed references on their own dataset', () => {
    const chart = example();
    const calc: IViewField = { ...sales, fid: 'double', name: 'double', computed: true,
        expression: { op: 'expr', as: 'double', params: [{ type: 'sql', value: 'sales * 2' }] } };
    chart.encodings.measures = [...chart.encodings.measures, calc];
    chart.encodings.columns = [calc];
    const query = chartToQuery(chart);
    expect(query.workflow[1]).toMatchObject({ type: 'transform', transform: [{ key: 'kst0mw452o.double',
        expression: { params: [{ value: expect.stringContaining('kst0mw452o.sales') }] } }] });
});

test('disconnected sources fail before any computation or save', async () => {
    const chart = example();
    chart.encodings.dimensions = [customer, order];
    const fn = jest.fn();
    await expect(datasetComputation(planDatasets(chart), fn)({ workflow: [] })).rejects.toThrow('No join path');
    expect(fn).not.toHaveBeenCalled();
    expect(() => chartToQuery(chart)).toThrow('No join path');
});

test('only intentional native pie facets can add a joined dataset', () => {
    const c = example();
    c.config.geoms = ['arc'];
    c.encodings.theta = [sales];
    c.encodings.rows = [customer];
    c.encodings.columns = [{ ...sales, dataset: 'unused' }];
    expect(chartToQuery(c).datasets).toEqual(['orders']);
    c.layout.pieFacets = true;
    expect(chartToQuery(c).datasets).toEqual(['customers', 'orders']);
    expect(chartToQuery(c).workflow[0]).toMatchObject({ type: 'join' });
    c.layout.renderer = 'vega-lite';
    expect(chartToQuery(c).datasets).toEqual(['orders']);
});
