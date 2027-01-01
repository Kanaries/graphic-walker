import React from 'react';
import { createRoot } from 'react-dom/client';
import { GraphicWalker, PureRenderer, TableWalker, getComputation, newChart, chartToQuery } from '@kanaries/graphic-walker';
import type { IDataQueryPayload, IMutField, IGWHandler, IChart, VizSpecStore } from '@kanaries/graphic-walker';

const name = { fid: 'name', name: 'Name', analyticType: 'dimension', semanticType: 'nominal' } as const;
const fields: IMutField[] = [
    { ...name, dataset: 'customers' },
    { ...name, dataset: 'customers', fid: 'id', name: 'ID' },
    { ...name, dataset: 'orders' },
    { ...name, dataset: 'orders', fid: 'customer', name: 'Owner', foreign: { dataset: 'customers', fid: 'id' } },
    { fid: 'total', name: 'Total', analyticType: 'measure', semanticType: 'quantitative', dataset: 'orders' },
];
const params = new URLSearchParams(location.search);
const unlinked = params.has('unlinked');
const split = params.get('split');
const splitBoxes = split === 'color' || split === 'size' || split === 'opacity';
const boxes = params.has('boxes') || splitBoxes;
const purchases = (name: string, region: string, totals: number[]) => totals.map(total => ({ customer: 1, name, region, total }));
if (boxes) fields.push({ ...name, fid: 'region', name: 'Region', dataset: 'orders' });
if (unlinked) delete fields[3].foreign;
const changes: { id: string; diff: Partial<IMutField> }[] = [];
const names = { customers: 'Customers', orders: 'Orders' };
const customers = [{ id: 1, name: 'Alicia' }, { id: 2, name: 'Bruno' }];
const pairs = params.has('pairs') ? [
    ...purchases('Figs', 'East', [16]), ...purchases('Limes', 'West', [20]),
    ...purchases('Duplicate', 'West', params.get('pairs') === 'duplicate' ? [20] : []),
    ...purchases('Other', 'East', [20]), ...purchases('Other', 'West', [16]),
] : undefined;
// A SQL host need not enumerate grouped counts in the same order as its raw scan.
const countPairs = pairs && getComputation({ customers, orders: [...pairs].reverse() });
const compute = getComputation({
    customers,
    orders: pairs ?? (params.has('explain-outlier') ? [
        ...purchases('Figs', 'East', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 9000]),
        { name: 'Limes', customer: 2, total: 7 },
    ] : splitBoxes ? [
        // Two boxes with the same customer and one shared sum (60), separated only by mean(Total).
        ...purchases('Figs', 'East', [10, 20]), ...purchases('Limes', 'West', [12, 13, 15, 20]),
        ...purchases('Figs', 'West', [20, 40]), ...purchases('Limes', 'East', [30, 30, 30]),
        ...purchases('Berries', 'North', params.has('unfiltered') ? [] : [15]),
    ] : boxes ? [
        ...Array.from({ length: 105 }, (_, i) => ({ name: 'Figs', region: 'East', customer: 1, total: i + 1 })),
        { name: 'Limes', region: 'West', customer: 1, total: 16 },
        { name: 'Limes', region: 'West', customer: 1, total: 20 },
        { name: 'Figs', region: 'West', customer: 1, total: 2 },
        { name: 'Limes', region: 'East', customer: 1, total: 3 },
        { name: 'Plums', region: 'East', customer: 2, total: 40 },
    ] : [{ name: 'Figs', customer: 1, total: 10 }, { name: 'Figs', customer: 1, total: 20 }, { name: 'Limes', customer: 2, total: 7 }]),
});
const queries: IDataQueryPayload[] = [];
let nextGroupQuery: 'fail' | 'pause' | undefined;
let resume: (() => void) | undefined;
const computation = async (payload: IDataQueryPayload) => {
    queries.push(payload);
    if ((nextGroupQuery || countPairs) && payload.workflow.some(s => s.type === 'view' && s.query.some(q => q.op === 'aggregate' && q.groupBy.length))) {
        if (countPairs) return countPairs(payload);
        const action = nextGroupQuery;
        nextGroupQuery = undefined;
        if (action === 'fail') throw new Error('Group query unavailable');
        const result = await compute(payload);
        await new Promise<void>(resolve => { resume = resolve; });
        return result;
    }
    return compute(payload);
};
const host = React.createRef<IGWHandler>();
const store = React.createRef<VizSpecStore>();
const chart = newChart(fields, 'Purchases');
chart.encodings.rows = [chart.encodings.dimensions[0], { ...chart.encodings.dimensions[2], joinPath: [{ from: 'orders', fid: 'customer', to: 'customers', tid: 'id' }] }];
chart.encodings.columns = [{ ...chart.encodings.measures[0], joinPath: chart.encodings.rows[1].joinPath }];
if (boxes || params.has('having')) {
    chart.config.geoms = [boxes ? 'boxplot' : 'bar'];
    chart.layout.useSvg = true;
    chart.encodings.filters = [{ ...chart.encodings.columns[0], enableAgg: true, aggName: 'sum', rule: { type: 'range', value: [30, null] } }];
    chart.encodings.rows = [chart.encodings.rows[0]];
    if (boxes) chart.encodings.details = [chart.encodings.dimensions[2], chart.encodings.dimensions.find(f => f.fid === 'region')!];
}
if (splitBoxes) {
    chart.encodings[split] = [{ ...chart.encodings.columns[0], aggName: 'mean' }];
    if (params.has('unfiltered')) chart.encodings.filters = [];
    chart.layout.scale = { size: { rangeMin: 7, rangeMax: 10 } };
}
const charts = splitBoxes ? [chart, { ...chart, visId: 'other', name: 'Other' }] : [chart];
if (params.has('vega')) chart.layout = { ...chart.layout, renderer: 'vega-lite' };
const api = {
    queries,
    compute,
    changes,
    addFields: () => {
        store.current!.moveField('dimensions', 0, 'rows', 0);
        store.current!.moveField('dimensions', 2, 'rows', 1);
        store.current!.moveField('measures', 0, 'columns', 0);
    },
    selectChart: (index: number) => store.current!.selectVisualization(index),
    selection: () => ({ mark: store.current!.selectedMarkObject, filters: store.current!.filters }),
    nextGroup: (action: 'fail' | 'pause') => { nextGroupQuery = action; },
    resumeGroup: () => { resume?.(); resume = undefined; },
    paused: () => !!resume,
    inspect: (customer = 'Alicia') => {
        store.current!.updateSelectedMarkObject({ 'wvjl67o803.name': customer });
        store.current!.setShowDataBoard(true);
    },
    aggregateFilter: () => {
        store.current!.moveField('measures', 0, 'filters', 0);
        store.current!.setFilterAggregator(0, 'sum');
        store.current!.setFilterEditing(0);
    },
    svg: async () => (await host.current?.exportChart('svg'))?.charts[0]?.data ?? '',
    save: () => JSON.stringify(store.current!.currentVis),
    query: () => store.current!.query,
    reopen: (text: string) => store.current!.importCode([JSON.parse(text) as IChart]),
    savedQuery: chartToQuery(chart),
};
declare global { interface Window { datasets: typeof api } }
window.datasets = api;
createRoot(document.getElementById('root')!).render(
    params.has('table') ? <TableWalker fields={fields} computation={computation} datasetNames={names} hideProfiling /> :
    params.has('pure') ? <PureRenderer type="remote" computation={computation} visualState={chart.encodings} visualConfig={chart.config} visualLayout={chart.layout} /> :
    <GraphicWalker hideProfiling={boxes || params.has('having')} ref={host} defaultUIConfig={{ panels: { autoViz: { expanded: false } } }} storeRef={store} fields={fields} datasetNames={names} computation={computation} chart={unlinked ? undefined : charts} onMetaChange={(id, diff) => changes.push({ id, diff })} />
);
