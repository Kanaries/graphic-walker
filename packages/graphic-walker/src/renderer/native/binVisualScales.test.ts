import { withChannelScales } from '../../../../worksheet-renderer/src/channels';
import { buildModel } from '../../../../worksheet-renderer/src/model';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { WorksheetModel } from '../../../../worksheet-renderer/src/types';
import type { IChannelScales, IChart, IViewField } from '../../interfaces';
import { chartChannelScales } from './channelScales';
import { chart, dim, drawn, mea } from './testing';

const bin: IViewField = {
    ...dim('Bin'), semanticType: 'ordinal', computed: true,
    expression: { op: 'bin', as: 'Bin', num: 10, params: [{ type: 'field', value: 'Sales' }] },
};
const cat = dim('Cat'), cost = mea('Cost'), sales = mea('Sales');
const records = [0, 10, 77, 100].map((Sales, i) => ({ Cat: 'ABCD'[i], Sales, Cost: i + 1 }));
const fields = { columns: [cat], rows: [cost], dimensions: [cat, bin], measures: [sales, cost], size: [bin], opacity: [bin] };
const bins = [[0, 10], [10, 20], [70, 80], [90, 100]];
const host: IChannelScales = {
    size: { domain: [0, 100], range: [9, 361] },
    opacity: { domain: [0, 100], range: [.2, .9] },
};
const saved: IChart['layout']['scale'] = {
    size: { domainMin: 0, domainMax: 100, rangeMin: 9, rangeMax: 361 },
    opacity: { domainMin: 0, domainMax: 100, rangeMin: .2, rangeMax: .9 },
};
const marks = (m: WorksheetModel) => buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }).items
    .filter(p => p.selection).sort((a, b) => a.x - b.x);

describe.each([true, false])('Size and Opacity on binned fields, aggregate = %s', defaultAggregated => {
    const options = { geoms: ['circle'], defaultAggregated };
    test.each(['object', 'callback', 'saved'])('%s scale uses numeric lower bounds and keeps each interval as a single group', async mode => {
        const c = chart(fields, options, mode === 'saved' ? { scale: saved } : {});
        const { plan, results, csv, sent } = await drawn(c, records);
        const size = jest.fn(() => ({ domain: [0, 100] as [number, number], range: [9, 361] as [number, number] }));
        const opacity = jest.fn(() => ({ domain: [0, 100] as [number, number], range: [.2, .9] as [number, number] }));
        const sources = mode === 'saved' ? undefined : mode === 'object' ? host : { size, opacity };
        const next = withChannelScales(plan, results, chartChannelScales(c, sources, 'dark'));
        const m = buildModel(next, results);
        expect(sent).toHaveLength(1);
        expect(plan.tasks[0].groupBy.filter(id => id === 'Bin')).toEqual(['Bin']);
        expect(m.channels.size?.domain).toEqual([0, 100]);
        expect(m.channels.opacity?.domain).toEqual([0, 100]);
        const points = marks(m);
        expect(points.map(p => p.selection!.values.Bin)).toEqual(bins);
        // Vega uses the lower bound even when several consecutive bins are empty.
        [9, 44.2, 255.4, 325.8].forEach((value, i) => expect(points[i].size).toBeCloseTo(value, 8));
        [.2, .27, .69, .83].forEach((value, i) => expect(points[i].opacity).toBeCloseTo(value, 8));
        expect(points[2].selection!.predicates).toContainEqual({ field: 'Bin', value: [70, 80] });
        expect(points[2].tooltip).toContain('Bin: 70 – 80');
        expect(csv[0]).toContain('70 – 80');
        expect(m.legends).toHaveLength(2);
        for (const block of m.legends) {
            expect(block.entries.map(entry => entry.label)).toEqual(['0 – 10', '10 – 20', '70 – 80', '90 – 100']);
            expect(block.entries.map(entry => entry.level)).toEqual([0, .1, .7, .9]);
        }
        if (mode === 'callback') for (const callback of [size, opacity]) {
            expect(callback).toHaveBeenCalledTimes(1);
            expect(callback).toHaveBeenCalledWith({ theme: 'dark', semanticType: 'ordinal', values: bins });
        }
    });

    test('automatic ranges use numeric bin starts and keep empty intervals out of the plot', async () => {
        const c = chart(fields, options);
        const input = [...records, { Cat: 'E', Sales: null, Cost: 100 }];
        const { model, csv } = await drawn(c, input);
        expect(model.channels.size?.domain).toEqual([0, 90]);
        expect(model.channels.opacity?.domain).toEqual([0, 90]);
        const points = marks(model);
        expect(points).toHaveLength(4);
        expect(points[0].size).toBe(1);
        expect(points[1].size).toBeCloseTo(361 / 9);
        expect(points[2].opacity).toBeCloseTo(.3 + .5 * 7 / 9);
        expect(points[3].size).toBe(361);
        expect(csv[0].split('\n')).toHaveLength(6);
    });
});

test.each([[10, 70], [-100, -40], [70, 10]] as [number, number][])('host domain %s to %s without zero starts point areas at nine', async (min, max) => {
    const c = chart(fields, { geoms: ['circle'] });
    const { plan, results } = await drawn(c, records);
    for (const rangeMax of [undefined, 300]) {
        const next = withChannelScales(plan, results, chartChannelScales(c, { size: { domain: [min, max], rangeMax } }, 'light'));
        expect(next.spec.scales?.size?.range).toEqual([9, rangeMax ?? 361]);
    }
    const fixed = withChannelScales(plan, results, chartChannelScales(c, { size: { domainMin: min, domainMax: max } }, 'light'));
    expect(fixed.spec.scales?.size?.range).toEqual([0, 361]);
});

test('narrow numeric domains extrapolate finite sizes and opacity, with visible points and bounded alpha', async () => {
    const c = chart(fields, { geoms: ['circle'] });
    const { plan, results } = await drawn(c, records);
    const sources: IChannelScales = {
        size: { domain: [10, 50], range: [9, 361] }, opacity: { domain: [10, 50], range: [.2, .9] },
    };
    const points = marks(buildModel(withChannelScales(plan, results, chartChannelScales(c, sources, 'light')), results));
    expect(points.map(p => p.size)).toEqual([1, 9, 537, 713]);
    [.025, .2, 1, 1].forEach((alpha, i) => expect(points[i].opacity ?? 1).toBeCloseTo(alpha, 8));
});

test('a callback cannot mutate interval keys shared with another channel or the exported query', async () => {
    const c = chart(fields, { geoms: ['circle'] }, { scale: { size: { rangeMax: 200 }, opacity: { domainMax: 100 } } });
    const { plan, results } = await drawn(c, records);
    const index = JSON.stringify([...results]);
    const sources: IChannelScales = {
        size: ({ values }) => {
            values[0][0] = 75;
            values.reverse();
            return { domain: [0, 100], range: [10, 361] };
        },
        opacity: ({ values }) => {
            expect(values).toEqual(bins);
            return { domain: [0, 200], range: [.2, .9] };
        },
    };
    const next = withChannelScales(plan, results, chartChannelScales(c, sources, 'light'));
    expect(JSON.stringify([...results])).toEqual(index);
    expect(next.spec.scales?.size?.range).toEqual([10, 200]);
    expect(next.spec.scales?.opacity).toMatchObject({ min: 0, max: 100 });
    const points = marks(buildModel(next, results));
    expect(points.map(p => p.selection!.values.Bin)).toEqual(bins);
    expect(points.map(p => p.size)).toEqual([10, 29, 143, 181]);
});

describe.each([true, false])('a computed bin with a missing source value, aggregate = %s', defaultAggregated => {
    const input = [...records.slice(0, 2), { Cat: 'E', Sales: null, Cost: 100 }];

    test.each(['size', 'opacity'] as const)('keeps the category and its measure with a fallback %s', async channel => {
        const channels = { ...fields, opacity: channel === 'opacity' ? [bin] : [], size: channel === 'size' ? [bin] : [] };
        const c = chart(channels, { geoms: ['bar'], defaultAggregated });
        const { plan, results, csv } = await drawn(c, input);
        const callback = jest.fn(() => host[channel]);
        const next = withChannelScales(plan, results, chartChannelScales(c, { [channel]: callback }, 'light'));
        const m = buildModel(next, results);
        const bars = marks(m);
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({ values: expect.arrayContaining([null]) }));
        expect(bars.map(p => p.selection!.values.Cat)).toEqual(['A', 'B', 'E']);
        expect(bars[2].selection!.predicates).toContainEqual({ field: 'Bin', value: null });
        expect(bars[2].height).toBeCloseTo(bars[1].height! * 50);
        expect(channel === 'size' ? bars[2].width : bars[2].opacity).toBe(channel === 'size' ? 5 : .96);
        expect(m.legends[0].entries).toHaveLength(2);
        expect(csv[0]).toContain('100');
    });

    test('path rows with a null bin survive, while normalized arcs retain their shares after filtering', async () => {
        for (const mark of ['line', 'area', 'trail']) {
            const c = chart({ ...fields, size: [] }, { geoms: [mark], defaultAggregated });
            expect((await drawn(c, input)).marks.map(row => row.Cat).sort()).toEqual(['A', 'B', 'E']);
        }
        const c = chart({ ...fields, columns: [], rows: [], color: [cat], theta: [cost], size: [] },
            { geoms: ['arc'], defaultAggregated }, { stack: 'normalize' });
        const { model } = await drawn(c, input);
        const slices = model.panes[0].marks;
        expect(slices).toHaveLength(2);
        expect(slices[0].angleShare).toBeCloseTo(1 / 103, 10);
        expect(slices[1].end).toBeCloseTo(3 / 103, 10);
        expect(model.colors).toEqual(['A', 'B']);
    });
});

test.each([false, true])('Auto sizes each repeated measure with its actual mark, aggregate = %s', async defaultAggregated => {
    const customer = { ...mea('Customer', 'distinctCount'), semanticType: 'nominal' as const };
    const x = { ...dim('X'), semanticType: 'quantitative' as const };
    const input = records.map((r, i) => ({ ...r, X: i + 1, Customer: i + 1 }));
    const other = defaultAggregated ? 'bar' : 'tick';
    for (const first of [false, true]) {
        const c = chart({ ...fields, dimensions: [cat, x, bin], measures: [customer, cost, sales],
            columns: [x], rows: first ? [customer, cost] : [cost, customer] }, { geoms: ['auto'], defaultAggregated });
        const { plan, results } = await drawn(c, input);
        const next = withChannelScales(plan, results, chartChannelScales(c, { size: { domain: [0, 50], range: [2, 19] } }, 'light'));
        expect(next.spec.views?.map(row => row[0].mark)).toEqual(first ? [other, 'point'] : ['point', other]);
        const last = marks(buildModel(next, results)).filter(p => p.selection!.values.Bin[0] === 90);
        expect(last.find(p => p.kind === 'symbol')!.size).toBeCloseTo(32.6);
        const compact = last.find(p => p.kind === 'rect')!;
        expect(defaultAggregated ? compact.width : Math.max(compact.width!, compact.height!)).toBe(19);
    }
});

for (const axis of ['column', 'row'] as const) {
    test.each(['host', 'saved'])('%s ' + axis + ' range cannot move hidden contributions into the neighboring pie', async origin => {
        const shelves = axis === 'column' ? { columns: [cat], rows: [] } : { rows: [cat], columns: [] };
        const c = chart({ ...fields, ...shelves, theta: [cost], size: [] }, { geoms: ['arc'] }, {
            pieFacets: true, stack: 'normalize', ...(origin === 'saved' && { scale: { [axis]: { rangeMin: 300, rangeMax: 0 } } }),
        });
        const input = [{ Cat: 'A', Sales: 0, Cost: 1 }, { Cat: 'A', Sales: null, Cost: 100 }, { Cat: 'B', Sales: 10, Cost: 2 }];
        const { plan, results } = await drawn(c, input);
        const host: IChannelScales = origin === 'host' ? { [axis]: { range: [300, 0] } } : {};
        const next = withChannelScales(plan, results, chartChannelScales(c, host, 'light'));
        const model = buildModel(next, results);
        const slices = model.panes.flatMap(p => p.marks);
        expect(slices).toHaveLength(2);
        expect(slices.find(m => m.record.Cat === 'A')!.angleShare).toBeCloseTo(1 / 101, 10);
        expect(slices.find(m => m.record.Cat === 'B')!.angleShare).toBeCloseTo(1, 10);
        const facets = axis === 'column' ? model.columns : model.rows;
        expect(facets.leaves.map(l => l.path[0].value)).toEqual(['A', 'B']);
        expect(marks(model)).toHaveLength(2);
    });
}
