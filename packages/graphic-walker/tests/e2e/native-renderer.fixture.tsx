import React from 'react';
import { createRoot } from 'react-dom/client';
// Use the published entry point, without manually importing or registering a renderer.
import { GraphicRenderer, GraphicWalker, PureRenderer, getComputation, type VizSpecStore } from '@kanaries/graphic-walker';
import type { IReactVegaHandler } from '../../src/vis/react-vega';
import { emptyEncodings, emptyVisualConfig, emptyVisualLayout, initVisualConfig } from '../../src/utils/save';
import type { IChart, IVisSpec, IChartExportResult, IDataQueryPayload, IGWHandler, IRow, IViewField } from '../../src/interfaces';
import type { IChannelScales } from '@kanaries/graphic-walker';

/** Production-package editor with a controlled data source. */
export interface ChartRequest {
    name: string;
    renderer?: IChart['layout']['renderer'];
    rows?: string[];
    temporalRows?: boolean;
    categoryFilter?: string;
    columns?: string[];
    color?: string[];
    sizeFields?: string[];
    format?: IChart['layout']['format'];
    pieFacets?: boolean;
    details?: string[];
    opacity?: string[];
    theta?: string[];
    radius?: string[];
    text?: string[];
    shape?: string[];
    resolve?: Partial<IChart['layout']['resolve']>;
    aggregate?: boolean;
    limit?: number;
    size?: IChart['layout']['size'];
    geom?: string;
    scale?: IChart['layout']['scale'];
    map?: boolean;
    useSvg?: boolean;
    interactiveScale?: boolean;
    showActions?: boolean;
}
export interface RendererFixture {
    load(charts: ChartRequest[]): void;
    remount(defaultRenderer: NonNullable<IChart['layout']['renderer']>): void;
    setViewerSize(override?: IChart['layout']['size'], height?: number): void;
    /** The charts as the editor would save them. */
    saved(): IChart[];
    setRenderer(renderer: NonNullable<IChart['layout']['renderer']>): void;
    setScale(scale: IChart['layout']['scale']): void;
    setMap(on: boolean): void;
    setDisplay(option: 'useSvg' | 'showActions', on: boolean): void;
    selected(): Record<string, unknown>;
    setGeom(geom: string): void;
    openSettings(): void;
    /** Makes every query fail from now on, or work again. */
    failQueries(on: boolean): void;
    setMember(value: unknown): void;
    releaseQueries(): Promise<void>;
    queries(): IDataQueryPayload[];
    setScales(scales?: IChannelScales, appearance?: 'light' | 'dark'): void;
    setColorScale(color?: IChannelScales['color'], appearance?: 'light' | 'dark'): void;
    selection(): unknown;
    host: {
        status(): string;
        onStatusChange: IGWHandler['onRenderStatusChange'];
        chartCount(): number;
        chartIndex(): number;
        openChart(index: number): void;
        exportResult(mode: IChartExportResult['mode']): Promise<IChartExportResult>;
        exportChart(): Promise<{ title: string; chartType?: string; images: number; data: string; surface?: string }>;
        exportChartList(): Promise<{ index: number; title: string; chartType?: string; images: number }[]>;
    };
}
declare global {
    interface Window {
        gw: RendererFixture;
        pureExport(): Promise<string[]>;
    }
}

const params = new URLSearchParams(window.location.search);
const dimension = (fid: string, extra: Partial<IViewField> = {}): IViewField => ({ fid, name: fid, semanticType: 'nominal', analyticType: 'dimension', ...extra });
const measure = (fid: string): IViewField => ({ fid, name: fid, semanticType: 'quantitative', analyticType: 'measure', aggName: 'sum' });
const ratio: IViewField = {
    fid: 'f_ratio', name: 'Ratio', semanticType: 'quantitative', analyticType: 'measure', aggName: 'expr', computed: true,
    expression: { op: 'expr', as: 'f_ratio', params: [{ type: 'sql', value: 'sum(Sales) / sum(Cost)' }] },
};
const dimensions = [dimension('Region'), dimension('Category'), dimension('Subcategory'), dimension('Lat', { semanticType: 'quantitative' }), dimension('Lon', { semanticType: 'quantitative' })];
const measures = [measure('Sales'), measure('Cost'), ratio];
const byId = new Map([...dimensions, ...measures].map((f) => [f.fid, f]));
// East and West hold members of the same name. Each row is a place, so the map has seven points.
const data: IRow[] = [
    { Region: 'East', Category: 'A', Subcategory: 'a1', Sales: 10, Cost: 1, Lat: 40.7, Lon: -74.0 },
    { Region: 'East', Category: 'A', Subcategory: 'a1', Sales: 20, Cost: 9, Lat: 42.4, Lon: -71.1 },
    { Region: 'East', Category: 'A', Subcategory: 'a2', Sales: 8, Cost: 4, Lat: 39.9, Lon: -75.2 },
    { Region: 'East', Category: 'B', Subcategory: 'b1', Sales: 9, Cost: 3, Lat: 38.9, Lon: -77.0 },
    { Region: 'West', Category: 'A', Subcategory: 'a1', Sales: 6, Cost: 12, Lat: 37.8, Lon: -122.4 },
    { Region: 'West', Category: 'A', Subcategory: 'a2', Sales: 15, Cost: 5, Lat: 34.1, Lon: -118.2 },
    { Region: 'West', Category: 'B', Subcategory: 'b1', Sales: 7, Cost: 2, Lat: 47.6, Lon: -122.3 },
];
if (params.has('mixed-times')) {
    data.forEach((row, i) => { row.Region = row.Category === 'A' ? 'n/a' : Date.UTC(2024, i, 1); });
}
if (params.has('series')) {
    for (const f of [
        dimension('Recorded', { semanticType: 'temporal', offset: 0 }),
        dimension('Year', {
            semanticType: 'temporal', computed: true, timeUnit: 'year', offset: 0,
            expression: { op: 'dateTimeDrill', as: 'Year', params: [{ type: 'field', value: 'Recorded' }, { type: 'value', value: 'year' }, { type: 'offset', value: 0 }] },
        }),
        dimension('Band', {
            semanticType: 'ordinal', computed: true,
            expression: { op: 'bin', as: 'Band', num: 2, params: [{ type: 'field', value: 'Lon' }] },
        }),
    ]) {
        dimensions.push(f);
        byId.set(f.fid, f);
    }
    data.forEach((row, i) => { row.Recorded = Date.UTC(i < 4 ? 2022 : 2023, i + 2, 15); });
}
if (params.has('punctuation')) {
    for (const id of ['No.', 'a..b']) {
        const f = dimension(id);
        dimensions.push(f);
        byId.set(id, f);
        data.forEach(row => { row[id] = row[id === 'No.' ? 'Region' : 'Category']; });
    }
}
if (params.has('millisecond-members')) {
    data.forEach(row => { row.Region = new Date(row.Region === 'East' ? 1 : 2); });
}
if (params.has('bigint-members')) {
    data.forEach(row => { row.Region = BigInt(row.Region === 'East' ? '9007199254740992' : '9007199254740993'); });
}
if (params.has('nested-members')) {
    data.forEach(row => {
        row.Category = row.Region;
        row.Region = { id: row.Region === 'East' ? BigInt(1) : '1n' };
    });
}
if (params.has('cache-members')) {
    const members = [null, NaN, Infinity, -Infinity, new Date(1), new Date(1).toISOString(), 'other'];
    data.forEach((row, index) => { row.Region = members[index]; row.Category = 'choice-' + index; });
}
if (params.has('typed-members')) {
    const members = [[1, 2], '[1,2]', [1, 2], null, 'null', 'East', null];
    data.forEach((row, index) => { row.Region = members[index]; });
}
if (params.has('explain-members')) {
    const members = [{ id: 1 }, '{"id":1}', [], '[]', '"[]"', '', null];
    data.forEach((row, index) => { row.Region = members[index]; });
}
if (params.has('dateOnly')) {
    const date = dimension(params.has('dottedDate') ? 'orders.date' : 'Recorded', { semanticType: 'temporal' });
    dimensions.push(date);
    byId.set(date.fid, date);
    data.forEach((row, index) => { row[date.fid] = index < 2 ? '2024-01-05' : '2024-01-06'; });
}
const boardDates = params.get('board-dates');
const isoDates = params.has('iso-offsets') ? [
    // Four explicit offsets, UTC and the field's own UTC-2 wall time name the same instant.
    '2024-03-01T00:15:00+02:00', '2024-02-29T18:45:00-0330', '2024-02-29T18:45:00-03:30',
    '2024-03-01T04:00:00+0545', '2024-02-29T22:15:00Z', '2024-02-29T20:15:00',
    '2024-03-01T00:15:00.001+02:00', '2024-02-29T18:44:59.999-0330', '2024-02-29',
] : undefined;
const isoInstant = Date.UTC(2024, 1, 29, 22, 15);
if (boardDates) {
    const recorded = dimension('Recorded', { semanticType: 'temporal', offset: isoDates ? 120 : 0 });
    dimensions.unshift(recorded);
    byId.set(recorded.fid, recorded);
    // The two most frequent values appear both in the profile and in raw rows.
    const epochs = [BigInt('1704067200000'), '1704153600000'];
    const dates = isoDates ?? (params.has('epoch-box')
        ? [...epochs, '1704240000000', '2024-02-31']
        : ['bad-date', 'bad-date', 'bad-date', 'bad-date', '', '', '', null, undefined, 0, ...epochs, '2024-02-29', '2024-02-31']);
    data.splice(0, data.length, ...dates.map((value, index) => ({
        Region: 'East', Category: 'A', Sales: 1, Cost: index, ...(value === undefined ? {} : { Recorded: value }),
    })), { Region: 'West', Category: 'B', Sales: 1, Cost: 20, Recorded: '2024-01-05' });
}
if (params.has('dates')) {
    const date = dimension('Date', { semanticType: 'temporal' });
    dimensions.push(date);
    byId.set(date.fid, date);
    data.forEach((row, index) => { row.Date = Date.UTC(2024, index, 1); });
    if (params.has('invalidValues')) {
        data[0].Date = 'invalid';
        data[1].Cost = null;
        data[2].Cost = 'not a number';
    }
    if (params.has('calendar-rect')) {
        const month = dimension('Month', {
            semanticType: 'temporal', timeUnit: 'month', computed: true,
            expression: { op: 'dateTimeDrill', as: 'Month', params: [
                { type: 'field', value: 'Date' }, { type: 'value', value: 'month' }, { type: 'offset', value: 0 },
            ] },
        });
        dimensions.push(month);
        byId.set(month.fid, month);
    }
}

if (params.has('bin-visual')) {
    const bin = dimension('Bin', {
        semanticType: 'ordinal', computed: true,
        expression: { op: 'bin', as: 'Bin', num: 10, params: [{ type: 'field', value: 'Sales' }] },
    });
    dimensions.push(bin);
    byId.set(bin.fid, bin);
    data.forEach((row, i) => {
        row.Category = 'ABCDEFG'[i];
        row.Sales = [0, 10, 77, 100, 10, 77, null][i];
    });
}

if (params.has('mixed-measures')) {
    const fields: IViewField[] = [
        { ...measure('Customer'), semanticType: 'nominal', aggName: 'distinctCount' },
        { ...measure('Rating'), semanticType: 'ordinal', aggName: 'mean' },
    ];
    for (const field of fields) {
        measures.push(field);
        byId.set(field.fid, field);
    }
    data.forEach((row, i) => { row.Customer = 1 + i % 3; row.Rating = 1 + i % 4; });
}

function chartOf(request: ChartRequest, index: number): IChart {
    const pick = (ids: string[] = []) => ids.map((id) => byId.get(id)!);
    const { renderer, ...layout } = emptyVisualLayout;
    if (params.has('dates')) layout.interactiveScale = true;
    return {
        visId: `chart-${index}`,
        name: request.name,
        encodings: {
            // Every chart knows where its rows are, so that any of them can be turned into a map and back.
            ...emptyEncodings, dimensions, measures,
            rows: pick(request.rows).map(field => request.temporalRows ? { ...field, semanticType: 'temporal' as const } : field),
            columns: pick(request.columns),
            filters: params.get('iso-offsets') === 'filter'
                ? [{ ...byId.get('Recorded')!, rule: { type: 'temporal range', offset: 120, value: [isoInstant, isoInstant] } }]
                : request.categoryFilter ? [{ ...dimension('Category'), rule: { type: 'one of', value: [request.categoryFilter] } }]
                : params.has('nested-members') || params.has('cache-members') ? [{ ...dimensions[0], rule: null }] : [],
            color: pick(request.color), details: pick(request.details), size: pick(request.sizeFields), shape: pick(request.shape), opacity: pick(request.opacity), theta: pick(request.theta), radius: pick(request.radius), text: pick(request.text), latitude: pick(['Lat']), longitude: pick(['Lon']),
        },
        config: { ...emptyVisualConfig, ...(boardDates && { timezoneDisplayOffset: 480 }), ...(params.has('calendar-rect') && { timezoneDisplayOffset: 0 }),
            limit: request.limit ?? emptyVisualConfig.limit,
            defaultAggregated: request.aggregate ?? emptyVisualConfig.defaultAggregated, geoms: [request.geom ?? (request.map ? 'poi' : 'auto')], coordSystem: request.map ? 'geographic' : 'generic' },
        // Map tiles are asked of this server, which has none. What is checked is the map itself, not a tile service.
        layout: { ...layout, useSvg: request.useSvg, interactiveScale: request.interactiveScale ?? layout.interactiveScale, showActions: request.showActions ?? false, ...(request.format && { format: request.format }), ...(request.pieFacets && { pieFacets: true }), ...(request.size && { size: request.size }), ...(request.scale && { scale: request.scale }),
            ...(request.resolve && { resolve: { ...layout.resolve, ...request.resolve } }), geoMapTileUrl: '/tests/e2e/no-tiles/{z}/{x}/{y}.png', ...(request.renderer ? { renderer: request.renderer } : {}) },
    };
}

const pure = params.has('pure');
const local = getComputation(params.has('legend') ? Array.from({ length: 18 }, (_, i) => ({
    ...data[i % data.length], Region: i < 9 ? 'East' : 'West', Category: 'group-' + i, Sales: i + 1, Cost: 18 - i,
})) : params.has('no-data') ? [] : params.has('long')
    ? Array.from({ length: 80 }, (_, i) => ({ ...data[i % data.length], Region: 'Member ' + (100 + i), Sales: i + 1 }))
    : data, { engine: boardDates === 'rows' || boardDates === 'columnar' ? boardDates : 'auto' });
const queries: IDataQueryPayload[] = [];
let failing = false;
let releaseQueries = () => {};
const gate = params.has('hold') || params.has('holdMap') || params.has('holdFiltered') ? new Promise<void>((resolve) => { releaseQueries = resolve; }) : undefined;
const pending: Promise<IRow[]>[] = [];
const computation = async (payload: IDataQueryPayload) => {
    queries.push(params.has('epoch-box') || params.has('bigint-members') || params.has('millisecond-members') || params.has('nested-members') || params.has('cache-members') ? payload : JSON.parse(JSON.stringify(payload)));
    if (gate && (!params.has('holdMap') || JSON.stringify(payload.workflow).includes('"Lat"'))
        && (!params.has('holdFiltered') || payload.workflow.some(step => step.type === 'filter'))) {
        const task = gate.then(() => local(payload));
        pending.push(task);
        return task;
    }
    if (failing) throw new Error('The data source is offline.');
    // A remote source returns fresh arrays each time the filter is opened.
    if (params.has('typed-members')) return structuredClone(await local(payload));
    return local(payload);
};

// A local response lets the real chat and history run without an external request.
const chat = params.get('chat');
function chatResponse(): IChart | IVisSpec {
    const response = chartOf({
        name: 'Sales by region', rows: ['Region'], columns: ['Sales'], geom: 'bar',
        ...(params.has('palette') && { useSvg: true, color: ['Region'] }),
        ...(params.has('chatWarning') && { geom: 'area', sizeFields: ['Cost'] }),
        renderer: chat === 'native' || chat === 'vega-lite' || chat === 'observable-plot' ? chat : undefined,
    }, 0);
    const encodings = { ...response.encodings, latitude: [], longitude: [] };
    if (chat === 'legacy') {
        return { visId: response.visId, name: response.name, encodings, config: { ...initVisualConfig(), ...response.config } };
    }
    return { ...response, encodings };
}

const storeRef = React.createRef<VizSpecStore>();
const hostRef = React.createRef<IGWHandler>();
const store = () => {
    if (!storeRef.current) throw new Error('The editor is not mounted yet.');
    return storeRef.current;
};
const host = () => {
    if (!hostRef.current) throw new Error('The editor is not mounted yet.');
    return hostRef.current;
};
const told = (result: IChartExportResult) => ({ title: result.title, chartType: result.chartType, images: result.charts.length, data: result.charts[0]?.data ?? '' });

let viewerSize: { overrideSize?: IChart['layout']['size']; containerStyle?: React.CSSProperties } = {};
window.gw = {
    load: (charts) => {
        const specs = charts.map(chartOf);
        if (params.has('viewer-filters')) {
            for (const chart of specs) chart.encodings.filters = dimensions.slice(0, 3).map(field => ({
                ...field, rule: { type: 'one of', value: Array.from(new Set(data.map(row => row[field.fid]))) },
            }));
        }
        store().importCode(specs);
    },
    remount: (defaultRenderer) => mount(defaultRenderer),
    setViewerSize: (overrideSize, height) => {
        viewerSize = { overrideSize, containerStyle: height === undefined ? undefined : { height } };
        mount();
    },
    saved: () => JSON.parse(JSON.stringify(store().exportCode())),
    setRenderer: (renderer) => store().setVisualLayout('renderer', renderer),
    setDisplay: (option, on) => store().setVisualLayout(option, on),
    selected: () => ({ ...store().selectedMarkObject }),
    setMap: (on) => store().setCoordSystem(on ? 'geographic' : 'generic'),
    openSettings: () => store().setShowVisualConfigPanel(true),
    setGeom: (geom) => store().setVisualConfig('geoms', [geom]),
    setScale: (scale) => store().setVisualLayout('scale', scale),
    setMember: (value) => store().writeFilter(0, { type: 'one of', value: [value] }),
    failQueries: (on) => void (failing = on),
    releaseQueries: async () => {
        releaseQueries();
        await Promise.all(pending);
    },
    queries: () => queries,
    setScales: (scales, appearance) => mount(undefined, undefined, appearance, scales),
    setColorScale: (color, appearance) => mount(undefined, color, appearance),
    selection: () => store().selectedMarkObject,
    host: {
        status: () => host().renderStatus,
        onStatusChange: listener => host().onRenderStatusChange(listener),
        chartCount: () => host().chartCount,
        chartIndex: () => host().chartIndex,
        openChart: (index) => host().openChart(index),
        exportResult: (mode) => host().exportChart(mode),
        exportChart: async () => {
            const result = await host().exportChart('svg');
            return { ...told(result), surface: result.charts[0]?.canvas()?.tagName.toLowerCase() };
        },
        exportChartList: async () => {
            const list: { index: number; title: string; chartType?: string; images: number }[] = [];
            for await (const item of host().exportChartList('svg')) {
                const { title, chartType, images } = told(item.data);
                list.push({ index: item.index, title, chartType, images });
            }
            return list;
        },
    },
};

const pureRef = React.createRef<IReactVegaHandler>();
const pureChart = chartOf(params.has('repeat')
    ? { name: 'Repeated bars', geom: 'bar', rows: ['Sales', 'Cost'], columns: ['Region'] }
    : { name: 'Default worksheet', rows: ['Region', 'Category', 'Subcategory'], columns: ['Sales'] }, 0);
window.pureExport = () => pureRef.current!.getSVGData();

const Component = params.has('viewer') ? GraphicRenderer : GraphicWalker;
const imported = params.has('import') ? [chartOf({ name: 'Imported', rows: ['Region'], columns: ['Sales'] }, 0)] : undefined;
const root = createRoot(document.getElementById('root')!);
function mount(defaultRenderer?: IChart['layout']['renderer'], color?: IChannelScales['color'], appearance: 'light' | 'dark' = 'light', scales?: IChannelScales) {
    root.render(
        pure ? (
            <PureRenderer ref={pureRef} rawData={data} visualState={pureChart.encodings} visualConfig={pureChart.config} overrideSize={viewerSize.overrideSize} />
        ) : (
            <Component
                {...viewerSize}
                key={defaultRenderer}
                {...(params.has('no-config') && { toolbar: { exclude: ['config'] } })}
                keepAlive={params.has('keepAlive') ? 'renderer-host' : undefined}
                ref={hostRef}
                storeRef={storeRef}
                fields={params.has('empty') ? [] : [...dimensions, ...measures]}
                computation={computation}
                enhanceAPI={chat ? { features: { vlChat: chatResponse } } : undefined}
                defaultRenderer={defaultRenderer}
                chart={imported}
                spec={params.has('spec') ? { position: ['Category', 'Sales'], geomType: ['bar'], aggregate: true } : undefined}
                vlSpec={params.has('vlSpec') ? {
                    mark: 'bar',
                    encoding: { x: { field: 'Category', type: 'nominal' }, y: { field: 'Sales', type: 'quantitative', aggregate: 'sum' } },
                } : undefined}
                appearance={appearance}
                scales={scales ?? (color && { color })}
                style={{ width: '100%', height: '100%' }}
            />
        )
    );
}
mount(params.has('vega') ? 'vega-lite' : undefined);

function ready() {
    if (pure ? !pureRef.current : !storeRef.current || !hostRef.current) return void requestAnimationFrame(ready);
    document.body.dataset.fixtureReady = 'true';
}
requestAnimationFrame(ready);
