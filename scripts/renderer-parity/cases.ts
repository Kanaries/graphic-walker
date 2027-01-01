import { recommend } from '../../packages/graphic-walker/src/lib/autoViz';
import { saved } from './saved';
import { GLOBAL_CONFIG } from '../../packages/graphic-walker/src/config';
import { DATE_TIME_DRILL_LEVELS, DATE_TIME_FEATURE_LEVELS, PAINT_FIELD_ID } from '../../packages/graphic-walker/src/constants';
import type { IChart, IRow, IViewField } from '../../packages/graphic-walker/src/interfaces';
import { viewEncodingKeys } from '../../packages/graphic-walker/src/models/visSpec';
import { calc, chart, dim, mea } from '../../packages/graphic-walker/src/renderer/native/testing';
import { createCountField, createVirtualFields } from '../../packages/graphic-walker/src/utils';

// Sparse categories, repeated positions, varied radii and distinct totals in both directions.
const data = [
    ['A', 'East', 1, 10, 1],
    ['A', 'East', 1, 20, 9],
    ['B', 'East', 2, 8, 4],
    ['C', 'East', 4, 9, 3],
    ['A', 'West', 1, 6, 12],
    ['B', 'West', 2, 15, 5],
    ['C', 'West', 4, 7, 2],
].map(([Cat, Region, X, Sales, Cost], i) => ({
    Cat,
    Region,
    X,
    Sales,
    Cost,
    ID: String(i),
    Rank: X,
    Priority: Number(Cost),
    Index: i + 1,
    NextDate: '2024-0' + (i + 1) + '-12',
    Profit: Number(Sales) - Number(Cost),
    Date: '2024-0' + X + '-01',
    'A.B': Sales,
    Weight: [5, 5, 30, 4, 2, 40, 7][i],
}));
const [key, val] = createVirtualFields();
const fields: Record<string, IViewField> = {
    Cat: dim('Cat'),
    Region: dim('Region'),
    ID: dim('ID'),
    Rank: { ...dim('Rank'), semanticType: 'ordinal' },
    Priority: { ...dim('Priority'), semanticType: 'ordinal' },
    Index: { ...dim('Index'), semanticType: 'quantitative' },
    NextDate: { ...dim('NextDate'), semanticType: 'temporal', offset: 0 },
    Date: { ...dim('Date'), semanticType: 'temporal', offset: 0 },
    X: { ...dim('X'), semanticType: 'quantitative' },
    Sales: mea('Sales'),
    Cost: mea('Cost'),
    Profit: mea('Profit'),
    Weight: mea('Weight'),
    dot: mea('A.B'),
    count: { ...createCountField(), name: 'Count' },
    key: { ...key, name: 'Measure Names' },
    val: { ...val, name: 'Measure Values' },
    Ratio: calc('Ratio', 'Ratio', 'sum(Sales) / sum(Cost)', 'aggregate'),
    Net: calc('Net', 'Net', 'Sales - Cost', 'row'),
    Bin: { ...dim('Bin'), semanticType: 'ordinal', computed: true, expression: { op: 'bin', as: 'Bin', num: 6, params: [{ type: 'field', value: 'Sales' }] } },
    Paint: {
        ...dim(PAINT_FIELD_ID),
        name: 'Paint',
        computed: true,
        expression: {
            op: 'paint',
            as: PAINT_FIELD_ID,
            params: [
                {
                    type: 'newmap',
                    value: {
                        dict: { 1: { name: 'Cool', color: '#02abce' }, 2: { name: 'Warm', color: '#ee1166' } },
                        // Raw DEFLATE of the three category indices [2, 1, 2].
                        usedColor: [1, 2],
                        facets: [
                            { dimensions: [{ fid: 'Cat', domain: { type: 'nominal', value: ['A', 'B', 'C'], width: 3 } }], map: 'Y2JkAgA=', usedColor: [1, 2] },
                        ],
                    },
                },
            ],
        },
    },
};
for (const unit of DATE_TIME_DRILL_LEVELS) {
    fields[unit] = {
        ...dim(unit),
        semanticType: 'temporal',
        timeUnit: unit,
        computed: true,
        aggName: 'sum',
        expression: {
            op: 'dateTimeDrill',
            as: unit,
            params: [
                { type: 'field', value: 'Date' },
                { type: 'value', value: unit },
            ],
        },
    };
}
type Shelves = Partial<Record<'rows' | 'columns' | 'color' | 'size' | 'opacity' | 'shape' | 'details' | 'text' | 'theta' | 'radius', string>>;
type Options = {
    raw?: boolean;
    config?: Partial<IChart['config']>;
    layout?: Partial<IChart['layout']>;
    filters?: IChart['encodings']['filters'];
    data?: IRow[];
    scales?: Record<string, object>;
};
export type Example = { id: string; chart: IChart; data: IRow[]; scales?: Options['scales'] };

export function examples(): Example[] {
    const cases: Example[] = [];
    function add(id: string, geom: string, columns: string, rows: string, extra: Shelves = {}, options: Options = {}) {
        const used = new Map<string, IViewField>();
        const pick = (names: string) =>
            names
                .split(' ')
                .filter(Boolean)
                .map((name) => {
                    const [k, agg, sort] = name.split(':');
                    if (!fields[k]) throw new Error('Unknown field ' + k);
                    const field = { ...fields[k], ...(agg && { aggName: agg }), ...(sort && { sort: sort as IViewField['sort'] }) };
                    used.set(field.fid, field);
                    return field;
                });
        const shelves = Object.fromEntries(Object.entries({ columns, rows, ...extra }).map(([k, v]) => [k, pick(v)]));
        const pool = Object.values(fields).filter((f) => !f.computed || used.has(f.fid));
        const c = chart(
            {
                dimensions: pool.filter((f) => f.analyticType === 'dimension'),
                measures: pool.filter((f) => f.analyticType === 'measure'),
                ...shelves,
                filters: options.filters ?? [],
            },
            { geoms: [geom], timezoneDisplayOffset: 0, defaultAggregated: !options.raw, ...options.config },
            options.layout
        );
        cases.push({ id, chart: { ...c, visId: id, name: id }, data: options.data ?? data, scales: options.scales });
    }
    const marks = GLOBAL_CONFIG.GEOM_TYPES.generic.filter((m) => m !== 'table');
    const alternate: Record<string, string> = { Cat: 'Region', Rank: 'Priority', X: 'Index', Date: 'NextDate', Sales: 'Cost' };
    const axes = ['', 'Cat', 'Rank', 'X', 'Date', 'Sales'];
    for (const m of marks) {
        const polar = m === 'arc';
        const base: Shelves = polar ? { theta: 'Sales', color: 'Cat' } : m === 'text' ? { text: 'Weight' } : {};
        const [x, y] = polar ? ['', ''] : ['Cat', 'Sales'];
        for (const raw of [false, true]) {
            const mode = raw ? 'raw' : 'agg';
            if (!polar)
                for (const a of axes)
                    for (const b of axes) {
                        if (!a && !b) continue;
                        const other = a === b ? alternate[b] : b;
                        add(['axes', m, mode, a || '-', other || '-'].join('/'), m, a, other, a === b && a === 'Sales' ? { ...base, color: 'Cat' } : base, {
                            raw,
                        });
                    }
            for (const channel of viewEncodingKeys(m)) {
                if (['rows', 'columns'].includes(channel)) continue;
                for (const f of ['Region', 'Weight']) add(['channel', m, mode, channel, f].join('/'), m, x, y, { ...base, [channel]: f }, { raw });
            }
            if (!polar) {
                add('facet/' + m + '/' + mode, m, 'Region Cat', 'Sales', base, { raw });
                add('repeat/' + m + '/' + mode, m, x, 'Sales Cost', base, { raw });
                add('no-axis/' + m + '/' + mode, m, '', '', { ...base, color: 'Region', size: 'Sales' }, { raw });
            }
        }
    }
    for (const m of ['bar', 'area', 'line', 'arc', 'point', 'tick'])
        for (const stack of [...GLOBAL_CONFIG.STACK_MODE, 'zero'] as const) {
            const polar = m === 'arc';
            for (const measure of ['Sales', 'Profit']) {
                add(
                    ['stack', m, stack, measure].join('/'),
                    m,
                    polar ? '' : 'Cat',
                    polar ? '' : measure,
                    polar ? { theta: measure, color: 'Region' } : { color: 'Region' },
                    { layout: { stack } }
                );
            }
        }
    for (const agg of [...GLOBAL_CONFIG.AGGREGATOR_LIST, 'distinctCount']) add('aggregate/' + agg, 'bar', 'Cat', 'Sales:' + agg);
    for (const unit of DATE_TIME_DRILL_LEVELS) add('drill/' + unit, 'bar', unit, 'Sales');
    for (const type of ['linear', 'log', 'sqrt', 'symlog', 'pow'] as const) {
        add(
            'scale/' + type,
            'point',
            'Sales',
            'Cost',
            { color: 'Weight', details: 'Cat' },
            { layout: { scale: { row: { type }, column: { type }, color: { type } } } }
        );
    }
    for (const channel of ['x', 'y', 'color', 'size', 'opacity', 'shape']) {
        add('independent/' + channel, 'point', 'Region X', 'Sales', ['x', 'y'].includes(channel) ? { color: 'Cat' } : { [channel]: 'Cat' }, {
            layout: { resolve: { x: false, y: false, color: false, size: false, opacity: false, shape: false, [channel]: true } },
        });
    }
    const bar = (id: string, o: Options = {}, extra: Shelves = {}) => add(id, 'bar', 'Cat', 'Sales', extra, o);
    for (const raw of [false, true]) {
        const suffix = raw ? '/raw' : '/agg';
        const fold = { raw, config: { folds: ['Sales', 'Cost'] } };
        add('fold/color' + suffix, 'bar', 'Cat', 'val', { color: 'key' }, fold);
        add('fold/axis' + suffix, 'line', 'key', 'val', { color: 'Cat' }, fold);
        add('fold/size' + suffix, 'point', 'Cat', 'Profit', { size: 'val', color: 'key' }, fold);
        add('text-only' + suffix, 'text', '', '', { text: 'Sales' }, { raw });
        add('matrix' + suffix, 'point', 'Sales Cost', 'Profit Weight', { color: 'Cat' }, { raw });
        add('date-area' + suffix, 'area', 'Date', 'Sales', { color: 'Region' }, { raw });
        add('trail' + suffix, 'trail', 'Date', 'Sales', { size: 'Weight' }, { raw });
        add('histogram' + suffix, 'bar', 'Bin', 'count', {}, { raw });
        add('details' + suffix, 'bar', 'Cat', 'Sales', { details: 'Region Cost' }, { raw });
        add('angle' + suffix, 'arc', '', '', { theta: 'Cat', color: 'Cat' }, { raw });
        add('radius' + suffix, 'arc', '', '', { theta: 'Sales', radius: 'Cost', color: 'Cat' }, { raw });
        add('radius-only' + suffix, 'arc', '', '', { radius: 'Cost' }, { raw });
        add('computed' + suffix, 'bar', 'Cat', 'Net', { color: 'Region' }, { raw });
        bar('numeric-string' + suffix, { raw, data: data.map((d) => ({ ...d, Sales: String(d.Sales) })) });
        bar('missing-value' + suffix, { raw, data: data.map((d) => (d.Cat === 'A' ? { ...d, Sales: null } : d)) });
        bar('missing-color' + suffix, { raw, data: data.map((d) => (d.Cat === 'A' ? { ...d, Cost: null } : d)) }, { color: 'Cost' });
        bar('missing-key' + suffix, { raw, data: data.map((d) => (d.Cat === 'C' ? { ...d, Cat: null } : d)) });
    }
    add('date-invalid', 'line', 'Date', 'Sales', {}, { data: data.map((d, i) => (i === 0 ? { ...d, Date: 'invalid' } : d)) });
    add('date-epoch', 'line', 'Date', 'Sales', {}, { data: data.map((d) => ({ ...d, Date: Date.parse(d.Date) })) });
    add('date-quarter', 'area', 'quarter', 'Sales', { color: 'Region' });
    add('sort-limit', 'bar', 'Cat::descending', 'Sales', {}, { config: { limit: 2 } });
    add('sort-limit-x', 'bar', 'X::ascending', 'Sales', {}, { config: { limit: 2 } });
    add('sort-limit-date', 'line', 'Date::ascending', 'Sales', {}, { config: { limit: 2 } });
    add('sort-limit-repeat', 'bar', 'Cat::ascending', 'Sales Cost', {}, { config: { limit: 2 } });
    add('nested', 'bar', 'Region Cat ID', 'Sales');
    add('facet-repeat', 'point', 'Region Cat', 'Sales Cost', { size: 'Weight' });
    add('multi-agg', 'bar', 'Cat', 'Sales Sales:mean');
    add('ratio', 'bar', 'Cat', 'Ratio', { color: 'Region', text: 'Ratio' });
    add('expr-off', 'point', 'Sales', 'Cost', { color: 'Ratio' }, { raw: true });
    add('escaped-field', 'bar', 'Cat', 'dot');
    add('row-count', 'bar', 'Cat', 'count');
    add('box-outlier', 'boxplot', 'Cat', 'Sales', {}, { raw: true, data: [1, 2, 3, 4, 5, 100].map((Sales) => ({ Cat: 'A', Sales })) });
    add('box-both', 'boxplot', 'Cost', 'Sales', {}, { raw: true });
    add('box-by-date', 'boxplot', 'Date', 'Sales', {}, { raw: true });
    add('arc-color', 'arc', '', '', { color: 'Cat' });
    add(
        'arc-scale',
        'arc',
        '',
        '',
        { theta: 'Sales', radius: 'Cost', color: 'Cat' },
        { layout: { scale: { radius: { domainMax: 80 }, theta: { domainMax: 100 } } } }
    );
    add('zero-off', 'point', 'Sales', 'Cost', { color: 'Cat' }, { layout: { zeroScale: false } });
    add('zoom', 'point', 'Sales', 'Cost', { color: 'Cat' }, { layout: { interactiveScale: true } });
    add(
        'scale-callback',
        'point',
        'Sales',
        'Cost',
        { color: 'Cat' },
        { scales: { color: () => ({ domain: ['A', 'B', 'C'], range: ['#ff00aa', '#00aa66', '#7711ee'] }) } }
    );
    bar('paint', {}, { color: 'Paint' });
    bar('filter', { filters: [{ ...fields.Region, rule: { type: 'one of', value: ['East'] } }] });
    bar('having', { filters: [{ ...fields.Sales, enableAgg: true, rule: { type: 'range', value: [21, null] } }] });
    bar('empty', { data: [] });
    bar('no-match', { filters: [{ ...fields.Region, rule: { type: 'one of', value: ['North'] } }] });
    bar('action-svg', { layout: { useSvg: true, showActions: true } });
    bar('custom-scale', { scales: { color: { domain: ['A', 'B', 'C'], range: ['#ff00aa', '#00aa66', '#7711ee'] } } }, { color: 'Cat' });
    bar('fixed-domain', { layout: { scale: { row: { domainMin: 0, domainMax: 20 } } } });
    bar('formatted', { layout: { format: { numberFormat: '$,.2f' } } });
    bar('full', { layout: { size: { mode: 'full', width: 440, height: 300 } } });
    bar('fixed', { layout: { size: { mode: 'fixed', width: 440, height: 300 } } });
    bar('long', { data: Array.from({ length: 300 }, (_, i) => ({ Cat: 'group-' + i, Sales: i + 1 })) });
    add(
        'sort-tie',
        'bar',
        'Cat::ascending',
        'Sales Cost',
        {},
        {
            config: { limit: 1 },
            data: [
                { Cat: 'A', Sales: 5, Cost: 3 },
                { Cat: 'B', Sales: 5, Cost: 1 },
            ],
        }
    );
    add(
        'sort-color',
        'bar',
        'Cat::ascending',
        'Sales',
        { color: 'Cost' },
        {
            config: { limit: 1 },
            data: [
                { Cat: 'A', Sales: 5, Cost: 3 },
                { Cat: 'B', Sales: 5, Cost: 1 },
            ],
        }
    );
    add(
        'sort-having',
        'bar',
        'Cat::descending',
        'Ratio',
        {},
        {
            config: { limit: 1 },
            filters: [{ ...fields.Sales, enableAgg: true, rule: { type: 'range', value: [20, null] } }],
        }
    );
    add('raw-duplicate', 'bar', 'Sales', 'Cost', {}, { raw: true, data: [data[0], data[0], data[1]] });
    add('raw-stack', 'bar', 'Cat', 'Sales', {}, { raw: true, data: [data[0], data[0], data[1]] });
    add('gapped-line', 'line', 'Date', 'Sales', {}, { data: data.map((d) => (d.Cat === 'B' ? { ...d, Sales: null } : d)) });
    add(
        'mixed-sign',
        'arc',
        '',
        '',
        { theta: 'Profit', color: 'Cat' },
        {
            data: [
                { Cat: 'A', Profit: 5 },
                { Cat: 'B', Profit: -2 },
                { Cat: 'C', Profit: 1 },
            ],
        }
    );
    add('size-range', 'point', 'Cat', 'Sales', { size: 'Cost' }, { layout: { scale: { size: { rangeMin: 60 } } } });
    add('opacity-range', 'point', 'Cat', 'Sales', { opacity: 'Cost' }, { layout: { scale: { opacity: { rangeMax: 0.4 } } } });
    add(
        'sparse-facet-y',
        'point',
        'Region Cat',
        'Sales',
        {},
        { layout: { resolve: { x: false, y: true, color: false, size: false, opacity: false, shape: false } } }
    );
    add(
        'facet-color',
        'point',
        'Region Cat',
        'Sales',
        { color: 'ID' },
        { layout: { resolve: { x: false, y: false, color: true, size: false, opacity: false, shape: false } } }
    );
    add('arc-stale', 'arc', 'Region', '', { theta: 'Sales', color: 'Cat' });
    add('text-stale', 'text', 'Cat', '', { text: 'Sales', details: 'Region' });
    add('auto-stale', 'auto', 'Cat', 'Region', { text: 'Sales' });
    add(
        'box-groups',
        'boxplot',
        'Cat',
        'Sales',
        { opacity: 'Region' },
        {
            raw: true,
            data: [1, 2, 3, 4, 5, 6, 50, 52, 55, 57, 59].map((Sales) => ({ Cat: 'A', Region: Sales < 10 ? 'East' : 'West', Sales })),
        }
    );
    add(
        'box-numeric',
        'boxplot',
        'Cost',
        'Sales',
        {},
        {
            raw: true,
            data: [1, 2, 3, 4, 5, 6, 50, 52, 55, 57, 59].map((Sales) => ({ Cost: Sales < 10 ? 1 : 3, Sales })),
        }
    );
    add(
        'legend',
        'point',
        'Sales',
        'Cost',
        { color: 'Cat', size: 'Weight', shape: 'Region' },
        {
            data: Array.from({ length: 18 }, (_, i) => ({ ...data[i % data.length], Cat: 'group-' + i })),
        }
    );
    add('raw-detail-only', 'point', 'Sales', 'Cost', { details: 'Weight' }, { raw: true });
    add('raw-date-bar', 'bar', 'Date', 'Sales', { color: 'Region' }, { raw: true });
    add('time-offset', 'line', 'Date', 'Sales', {}, { config: { timezoneDisplayOffset: -480 }, layout: { format: { timeFormat: '%Y-%m-%d %H:%M' } } });
    add('sparse-bin', 'bar', 'Bin', 'count', {}, { data: [0, 2, 22, 23, 24, 59, 60].map((Sales) => ({ Sales })) });
    add('raw-area', 'area', 'Sales', 'Cost', {}, { raw: true });
    add('format-share', 'bar', 'Cat', 'Sales', { color: 'Region' }, { layout: { stack: 'normalize', format: { normalizedNumberFormat: '.2%' } } });
    add('sort-raw', 'bar', 'Cat::descending', 'Sales', {}, { raw: true, config: { limit: 3 } });
    add('scale-time', 'line', 'Date', 'Sales', {}, { layout: { scale: { column: { domainMin: Date.UTC(2023, 9, 1), domainMax: Date.UTC(2024, 6, 1) } } } });
    add(
        'log-negative',
        'point',
        'Cat',
        'Sales',
        {},
        { data: data.map((d) => ({ ...d, Sales: -Number(d.Sales) })), layout: { scale: { row: { type: 'log' } } } }
    );
    add('log-positive', 'bar', 'Cat', 'Sales', {}, { layout: { scale: { row: { type: 'log' } } } });
    add('raw-render', 'point', 'Sales', 'Cost', { color: 'Region', size: 'Weight', shape: 'Cat', opacity: 'X' }, { raw: true });
    add('raw-wrong-value', 'point', 'Sales', 'Cost', {}, { raw: true, data: data.map((d, i) => (i ? d : { ...d, Sales: 'bad' })) });
    for (const unit of DATE_TIME_FEATURE_LEVELS) {
        const id = 'feature_' + unit;
        fields[id] = {
            ...dim(id),
            semanticType: 'ordinal',
            computed: true,
            aggName: 'sum',
            expression: {
                op: 'dateTimeFeature',
                as: id,
                params: [
                    { type: 'field', value: 'Date' },
                    { type: 'value', value: unit },
                    { type: 'offset', value: 0 },
                ],
            },
        };
        add('feature/' + unit, 'bar', id, 'Sales');
    }

    const mixed = [3, -5, 7, -2, 4, -8, 9].map((Profit, i) => ({ ...data[i], Profit }));
    for (const mark of ['area', 'bar'])
        for (const stack of GLOBAL_CONFIG.STACK_MODE) {
            add(['signed', mark, stack].join('/'), mark, 'Cat', 'Profit', { color: 'Region' }, { data: mixed, layout: { stack } });
        }
    for (const channel of ['color', 'opacity', 'size']) {
        add('independent-measure/' + channel, 'point', 'Region X', 'Sales', { [channel]: 'Cost' }, { layout: { resolve: { [channel]: true } } });
        add('missing/' + channel, 'bar', 'Cat', 'Sales', { [channel]: 'Cost' }, { data: data.map((d) => ({ ...d, Cost: d.Cat === 'B' ? null : d.Cost })) });
        add('temporal/' + channel, 'point', 'Cat', 'Sales', { [channel]: 'Date' });
        add('quantitative/' + channel, 'point', 'Cat', 'Sales', { [channel]: 'X' });
    }
    const dates = ['2020-12-31T23:30:00Z', '2021-01-01T00:01:00Z', '2021-01-04T00:00:00Z', '2021-02-01T00:00:00Z'];
    const clockRows = dates.map((Date, i) => ({ ...data[i], Date }));
    for (const field of ['Date', 'month', 'iso_year', 'iso_week']) {
        add('boundary/' + field, 'line', field, 'Sales', {}, { data: clockRows, config: { timezoneDisplayOffset: -480 } });
    }
    const noValue = data.map((d) => (d.Cat === 'A' ? { ...d, Sales: null, Date: null } : d));
    add('missing/text', 'text', 'Cat', '', { text: 'Sales' }, { data: noValue });
    add('missing/date', 'bar', 'Date', 'Sales', {}, { data: noValue });
    add('missing/tooltip', 'point', 'Cat', 'Cost', { details: 'Date' }, { data: noValue });
    add('missing/zero', 'bar', 'Cat', 'Sales', {}, { data: noValue.map((d) => (d.Cat === 'B' ? { ...d, Sales: 0 } : d)) });
    add('missing/axis', 'point', 'Sales', 'Cost', { color: 'Cat' }, { raw: true, data: noValue });
    add('missing/bin', 'bar', 'Bin', 'count', {}, { data: noValue });
    add('missing/empty-date', 'point', 'Date', 'Sales', {}, { data: data.map((d, i) => (i ? d : { ...d, Date: '' })) });
    add('missing/all', 'bar', 'Cat', 'Sales', {}, { data: data.map((d) => ({ ...d, Sales: null })) });
    add('date-raw-horizontal', 'bar', 'Sales', 'Date', {}, { raw: true });
    add('date-raw-exact', 'bar', 'NextDate', 'Cost', {}, { raw: true });
    add('raw-number-bar', 'bar', 'X', 'Sales', { color: 'Region' }, { raw: true });
    add('raw-quantity-area', 'area', 'X', 'Sales', {}, { raw: true });
    add('date-raw-aggregate', 'bar', 'Date', 'Sales', { color: 'Region' });
    add('sparse-facet-x', 'point', 'Sales', 'Region Cat', {}, { layout: { resolve: { x: true } } });
    add('continuous-rect', 'rect', 'Sales', 'Cost', { color: 'Cat' });
    add('palette', 'bar', 'Cat', 'Sales', { color: 'Cat' }, { layout: { colorPalette: 'tableau10' } });
    add('primary', 'bar', 'Cat', 'Sales', {}, { layout: { primaryColor: '#c72c83', background: '#eeeeee' } });
    add('format-number', 'text', 'Cat', '', { text: 'Sales' }, { layout: { format: { numberFormat: '$,.2f' } } });
    add('format-percent', 'area', 'Cat', 'Sales', { color: 'Region' }, { layout: { stack: 'normalize', format: { normalizedNumberFormat: '.1%' } } });
    add('format-dates', 'text', 'Cat', '', { text: 'Date' }, { layout: { format: { timeFormat: '%Y/%m/%d' } } });
    add('raw-size-detail', 'point', 'Sales', 'Cost', { size: 'Weight', details: 'ID Region' }, { raw: true });
    add('raw-time-detail', 'line', 'Date', 'Sales', { details: 'ID Region' }, { raw: true });
    add('raw-pie', 'arc', '', '', { color: 'Cat', theta: 'Sales' }, { raw: true });
    add('size-pair', 'point', 'Cat', 'Sales', { size: 'Cost' }, { layout: { scale: { size: { rangeMin: 20, rangeMax: 80 } } } });
    add('opacity-pair', 'point', 'Cat', 'Sales', { opacity: 'Cost' }, { layout: { scale: { opacity: { rangeMin: 0.1, rangeMax: 0.4 } } } });
    add(
        'limit-with-details',
        'point',
        'Cat::ascending',
        'Sales',
        { details: 'Cost' },
        {
            data: [
                { Cat: 'A', Sales: 5, Cost: 3 },
                { Cat: 'B', Sales: 5, Cost: 1 },
            ],
            config: { limit: 1 },
        }
    );
    add('limit-facet', 'bar', 'Region Cat::descending', 'Sales', {}, { config: { limit: 3 } });
    add('limit-repeat', 'point', 'Cat::descending', 'Sales Cost', { color: 'Region' }, { config: { limit: 3 } });
    add('sort-box', 'boxplot', 'Cat::descending', 'Sales', {}, { raw: true, config: { limit: 5 } });
    add('filter-computed', 'bar', 'Cat', 'Net', {}, { filters: [{ ...fields.Net, rule: { type: 'range', value: [5, null] } }] });
    add('filter-having-hidden', 'bar', 'Cat', 'Sales', {}, { filters: [{ ...fields.Cost, enableAgg: true, rule: { type: 'range', value: [9, null] } }] });
    add('filter-repeat', 'bar', 'Cat', 'Sales Cost', {}, { filters: [{ ...fields.Sales, enableAgg: true, rule: { type: 'range', value: [20, null] } }] });
    add(
        'filter-two',
        'bar',
        'Cat',
        'Sales',
        {},
        {
            filters: [
                { ...fields.Region, rule: { type: 'one of', value: ['East'] } },
                { ...fields.Sales, enableAgg: true, rule: { type: 'range', value: [9, null] } },
            ],
        }
    );
    add('filter-not-in', 'bar', 'Cat', 'Sales', {}, { filters: [{ ...fields.Cat, rule: { type: 'not in', value: ['B'] } }] });
    add(
        'filter-time',
        'line',
        'Date',
        'Sales',
        {},
        { filters: [{ ...fields.Date, rule: { type: 'temporal range', value: [Date.UTC(2024, 1, 1), Date.UTC(2024, 5, 1)] } }] }
    );
    add('filter-regexp', 'bar', 'Cat', 'Sales', {}, { filters: [{ ...fields.Cat, rule: { type: 'regexp', value: 'A|C', caseSensitive: true } }] });
    cases.push(...saved());
    add('pivot', 'table', 'Region', 'Cat Sales');
    if (new Set(cases.map((c) => c.id)).size !== cases.length) throw new Error('Duplicate case ID');
    return cases;
}

// Exercise actual palette builders, separately from charts constructed by hand.
// The empty subset also checks the panel shown before the user selects any fields.
export function recommendations(): Example[] {
    const pool = [fields.Cat, fields.Region, fields.Priority, fields.NextDate, fields.X, fields.Sales, fields.Cost, fields.Weight];
    const cases: Example[] = [];
    for (let subset = 0; subset < 2 ** pool.length; subset++) {
        const chosen = pool.filter((_, index) => subset & (1 << index));
        const { items } = recommend({ fields: chosen, allFields: pool });
        for (const { chart, chartType } of items) {
            if (!chart || chartType === 'table' || chart.config.coordSystem === 'geographic') continue;
            const id = ['recommend', chartType, chosen.map((f) => f.fid).join('+') || 'empty'].join('/');
            // The histogram builder generates a fresh field identifier on every invocation.
            if (chartType === 'histogram') {
                const field = chart.encodings.columns[0];
                for (const bin of [chart.encodings.dimensions.find((d) => d.fid === field.fid)!, field]) {
                    bin.fid = 'recommended_bin';
                    bin.expression!.as = bin.fid;
                }
            }
            cases.push({ id, chart: { ...chart, visId: id, name: id }, data });
        }
    }
    return cases;
}
