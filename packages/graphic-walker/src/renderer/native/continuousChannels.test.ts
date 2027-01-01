import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { WorksheetModel } from '../../../../worksheet-renderer/src/types';
import { emptyVisualLayout } from '../../utils/save';
import { chartToWorksheet } from './adapter';
import { chart, dim, drawn, mea } from './testing';

const cat = dim('Cat'), sales = mea('Sales');
const quantity = { ...dim('X'), semanticType: 'quantitative' as const };
const date = { ...dim('Date'), semanticType: 'temporal' as const, offset: 0 };
const data = [1, 2, 4].map((X, i) => ({ X, Date: '2024-0' + X + '-01', Cat: 'ABC'[i], Sales: 10 + i }));
const scene = (model: WorksheetModel) => buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
const points = (model: WorksheetModel) => scene(model).items.filter(p => p.selection).sort((a, b) => a.x - b.x);
const spacing = ([a, b, c]: number[]) => (b - a) / (c - a);
const channels = (field: typeof cat) => ({ color: [field], size: [field], opacity: [field] });

describe.each([true, false])('continuous visual dimensions, aggregated = %s', defaultAggregated => {
    test.each([
        { field: quantity, fraction: 1 / 3 },
        { field: date, fraction: 31 / 91 },
    ])('$field.fid uses value distances on each channel and groups by the original field once', async ({ field, fraction }) => {
        const c = chart({ columns: [cat], rows: [sales], ...channels(field), dimensions: [cat, field], measures: [sales] },
            { geoms: ['point'], defaultAggregated, timezoneDisplayOffset: 0 });
        const { model, sent, csv, plan } = await drawn(c, [...data, data[0]]);
        expect(sent).toHaveLength(1);
        expect(plan.tasks[0].groupBy).toEqual(defaultAggregated ? ['Cat', field.fid] : ['Cat', field.fid, 'Sales'].sort());
        const marks = points(model);
        expect(marks).toHaveLength(defaultAggregated ? 3 : 4);
        const unique = marks.slice(-3);
        expect(spacing(unique.map(p => p.size!))).toBeCloseTo(fraction, 10);
        expect(spacing(unique.map(p => p.opacity ?? 1))).toBeCloseTo(fraction, 10);
        const red = unique.map(p => Number(/^rgb\((\d+),/.exec(p.stroke!)![1]));
        expect(spacing(red)).toBeCloseTo(fraction, 2);
        expect(model.legends.map(b => [b.channel, b.title, b.kind])).toEqual([
            ['color', field.fid, 'ramp'], ['size', field.fid, 'list'], ['opacity', field.fid, 'list'],
        ]);
        expect(unique[1].selection!.predicates.filter(p => p.field === field.fid)).toEqual([{ field: field.fid, value: field === date ? data[1].Date : 2 }]);
        expect(unique[1].tooltip!.split('\n').filter(line => line.startsWith(field.fid + ':'))).toHaveLength(1);
        const [header, ...rows] = csv[0].split('\n');
        expect(header).toBe('Cat,' + field.fid + ',' + (defaultAggregated ? 'sum(Sales)' : 'Sales'));
        expect(rows).toHaveLength(marks.length);
        expect(rows).toContain('B,' + (field === date ? data[1].Date : 2) + ',11');
    });

    test('a date on an axis and three channels shifts once, with unshifted records and predicates', async () => {
        const c = chart({ columns: [date], rows: [sales], ...channels(date), dimensions: [date], measures: [sales] },
            { geoms: ['circle'], defaultAggregated, timezoneDisplayOffset: 300 });
        const { model, csv } = await drawn(c, data);
        const instants = data.map(row => Date.parse(row.Date) - 300 * 60000);
        const domain = [instants[0], instants[2]];
        expect(model.colorScale!.domain).toEqual(domain);
        expect(model.channels.size!.domain).toEqual(domain);
        expect(model.channels.opacity!.domain).toEqual(domain);
        expect(model.panes[0].xDomain).toEqual(domain);
        const marks = points(model);
        expect(spacing(marks.map(p => p.x))).toBeCloseTo(31 / 91, 10);
        expect(marks[0].tooltip).toContain('Date: ' + model.format.time(instants[0]));
        expect(marks[0].selection!.predicates).toContainEqual({ field: 'Date', value: data[0].Date });
        expect(csv[0].split('\n')[0].split(',').filter(f => f === 'Date')).toHaveLength(1);
        expect(csv[0]).toContain('2024-01-01');
    });

    test('continuous channels keep separate line series and consistent styling along each one', async () => {
        const c = chart({ columns: [cat], rows: [sales], ...channels(quantity), dimensions: [cat, quantity], measures: [sales] },
            { geoms: ['line'], defaultAggregated });
        const { model } = await drawn(c, [1, 2, 4].flatMap(X => data.map(row => ({ ...row, X, Sales: row.Sales + X }))));
        const paths = scene(model).items.filter(p => p.kind === 'path' && p.layer === 'body');
        expect(paths).toHaveLength(3);
        expect(paths.every(p => p.path!.split('L').length === 3)).toBe(true);
        expect(new Set(paths.map(p => p.stroke)).size).toBe(3);
        expect(spacing(paths.map(p => p.strokeWidth!))).toBeCloseTo(1 / 3);
        expect(spacing(paths.map(p => p.opacity ?? 1))).toBeCloseTo(1 / 3);
    });
});

test('a repeated temporal encoding resolves independently within each facet', async () => {
    const region = dim('Region');
    const resolve = { ...emptyVisualLayout.resolve, color: true, size: true, opacity: true };
    const c = chart({ columns: [region, cat], rows: [sales], ...channels(date), dimensions: [region, cat, date], measures: [sales] },
        { geoms: ['circle'], timezoneDisplayOffset: 0 }, { resolve });
    const input = [2024, 2028].flatMap(year => data.map(row => ({ ...row, Date: row.Date.replace('2024', String(year)), Region: String(year) })));
    const { model, plan } = await drawn(c, input);
    expect(plan.tasks[0].groupBy).toEqual(['Cat', 'Date', 'Region']);
    expect(model.panes).toHaveLength(2);
    for (const pane of model.panes) {
        const year = pane.records[0].Region;
        const domain = [Date.parse(year + '-01-01'), Date.parse(year + '-04-01')];
        expect(pane.domains).toEqual({ color: domain, size: domain, opacity: domain });
    }
    const marks = points(model).map(({ fill, size, opacity }) => ({ fill, size, opacity }));
    expect(marks.slice(0, 3)).toEqual(marks.slice(3));
    expect(new Set(marks.map(p => p.fill)).size).toBe(3);
});

test('a continuous color dimension does not supply a measure to auto mark or member sorting', () => {
    const { spec, notes } = chartToWorksheet(chart({ columns: [{ ...cat, sort: 'descending' }], rows: [dim('Region')], color: [date] }, { limit: 2 }));
    expect(spec!.mark).toBe('point');
    expect(spec!.order).toEqual({});
    expect(spec!.limit?.by).toBeUndefined();
    expect(notes).toContain('There is no measure to sort by; members are in value order.');
});

test('headers, shape and details stay discrete while a binned size dimension uses a numeric scale', () => {
    const bin = { ...quantity, computed: true, expression: { op: 'bin' as const, as: 'X', params: [] } };
    const { spec } = chartToWorksheet(chart({ columns: [date, cat], rows: [sales], shape: [date], details: [date], color: [date], size: [bin] }, { geoms: ['point'] }));
    expect(spec!.instances.color.display).toBe('continuous');
    for (const id of ['column0', 'shape', 'detail0']) expect(spec!.instances[id].display).toBe('discrete');
    expect(spec!.instances.size).toMatchObject({ display: 'continuous', dimension: true, scale: 'bin', field: 'X' });
});

test('drilled dates use the distance between calendar periods and still group the data only once', async () => {
    const drill = (timeUnit: 'month' | 'year'): typeof cat => ({
        ...date, fid: 'Period', name: 'Period', timeUnit, computed: true,
        expression: { op: 'dateTimeDrill', as: 'Period', params: [
            { type: 'field', value: 'Date' }, { type: 'value', value: timeUnit }, { type: 'offset', value: 0 },
        ] },
    });
    const result = (period: typeof cat, records = data) => drawn(chart({
        columns: [cat], rows: [sales], ...channels(period), dimensions: [date, period, cat], measures: [sales],
    }, { geoms: ['circle'], timezoneDisplayOffset: 0 }), records);
    const adjacent = await result(drill('month'), data.slice(0, 2));
    for (const legend of adjacent.model.legends) expect(legend.entries.map(e => e.label)).toEqual(['2024-01', '2024-02']);
    const month = await result(drill('month'));
    expect(month.plan.tasks[0].groupBy).toEqual(['Cat', 'Period']);
    expect(spacing(points(month.model).map(p => p.size!))).toBeCloseTo(31 / 91, 10);
    expect(month.model.legends.map(b => b.entries.map(e => e.label))).toEqual([
        ['2024-01', '2024-04'], ['2024-01', '2024-02', '2024-04'], ['2024-01', '2024-02', '2024-04'],
    ]);
    expect(points(month.model).map(p => p.tooltip)).toEqual(['01', '02', '04'].map(m => expect.stringContaining('Period: 2024-' + m)));
    expect(month.csv[0]).toContain('B,' + Date.parse('2024-02-01') + ',11');
    const year = await result(drill('year'));
    expect(year.model.legends.map(b => b.entries.length)).toEqual([1, 1, 1]);
    for (const p of points(year.model)) {
        expect(p.tooltip).toContain('Period: 2024');
        expect(p.opacity).toBe(.625);
        expect(p.size).toBe(134);
        expect(p.fill).toBe('rgb(117,148,196)');
    }
});

test.each([
    [{ domainMin: 5 }, [5, 4]],
    [{ domainMax: 0 }, [1, 0]],
    [{ domainMin: 4, domainMax: 1 }, [4, 1]],
] as const)('explicit descending color bounds %o preserve a continuous scale', async (bounds, domain) => {
    const c = chart({ columns: [cat], rows: [sales], color: [quantity] }, { geoms: ['point'] }, { scale: { color: bounds } });
    const { model } = await drawn(c, data);
    expect(model.colorScale?.domain).toEqual(domain);
    expect(model.legends[0].entries.map(e => e.label)).toEqual(domain.map(String));
});
