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
const names = { customers: 'Customers', orders: 'Orders' };
const compute = getComputation({
    customers: [{ id: 1, name: 'Alicia' }, { id: 2, name: 'Bruno' }],
    orders: [{ name: 'Figs', customer: 1, total: 10 }, { name: 'Figs', customer: 1, total: 20 }, { name: 'Limes', customer: 2, total: 7 }],
});
const queries: IDataQueryPayload[] = [];
const computation = async (payload: IDataQueryPayload) => {
    queries.push(payload);
    return compute(payload);
};
const host = React.createRef<IGWHandler>();
const store = React.createRef<VizSpecStore>();
const chart = newChart(fields, 'Purchases');
chart.encodings.rows = [chart.encodings.dimensions[0], { ...chart.encodings.dimensions[2], joinPath: [{ from: 'orders', fid: 'customer', to: 'customers', tid: 'id' }] }];
chart.encodings.columns = [chart.encodings.measures[0]];
const params = new URLSearchParams(location.search);
if (params.has('vega')) chart.layout = { ...chart.layout, renderer: 'vega-lite' };
const api = {
    queries,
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
    <GraphicWalker ref={host} defaultUIConfig={{ panels: { autoViz: { expanded: false } } }} storeRef={store} fields={fields} datasetNames={names} computation={computation} chart={[chart]} />
);
