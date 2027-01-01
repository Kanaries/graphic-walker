import { withChannelScales } from '../../../../worksheet-renderer/src/channels';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { buildModel } from '../../../../worksheet-renderer/src/model';
import type { IChannelScales, IChart, IFieldInfos } from '../../interfaces';
import { chartChannelScales } from './channelScales';
import { chart, dim, drawn, mea } from './testing';

const category = dim('City'), sales = mea('Sales'), cost = mea('Cost');
const date = { ...dim('Date'), semanticType: 'temporal' as const };
const data = [
    { City: 'A', Sales: 2, Cost: 22, Date: '2024-01-01' },
    { City: 'A', Sales: 7, Cost: 10, Date: '2024-01-01' },
    { City: 'B', Sales: 7, Cost: 40, Date: '2024-02-01' },
];
const fields = { dimensions: [category, date], measures: [sales, cost] };
async function resolve(c: IChart, host: IChannelScales) {
    const { plan, results, sent } = await drawn(c, data);
    const snapshot = JSON.stringify(plan.spec);
    const next = withChannelScales(plan, results, chartChannelScales(c, host, 'dark'));
    expect(JSON.stringify(plan.spec)).toEqual(snapshot);
    expect(next.tasks).toBe(plan.tasks);
    return { model: buildModel(next, results), spec: next.spec, sent };
}

test('repeated measures use their own results and host domains, ignoring the extra sort task', async () => {
    const seen: IFieldInfos[] = [];
    const c = chart({ ...fields, columns: [{ ...category, sort: 'descending' }], rows: [sales, cost] }, { geoms: ['circle'] });
    const { model } = await resolve(c, { row: info => {
        seen.push(info);
        return { domainMin: 0, domainMax: Math.max(...info.values) * 2 };
    } });
    expect(seen).toEqual([[9, 7], [32, 40]].map(values => ({ values, theme: 'dark', semanticType: 'quantitative' })));
    expect(model.panes.map(p => p.yDomain)).toEqual([[0, 18], [0, 80]]);
});

test('a shared raw query yields each input once per channel, including ties', async () => {
    const size = jest.fn(() => ({ rangeMin: 3 }));
    const opacity = jest.fn(() => ({ rangeMax: .9 }));
    const c = chart({ ...fields, columns: [category], rows: [sales, cost], size: [sales], opacity: [cost] },
        { geoms: ['circle'], defaultAggregated: false });
    const { spec, sent } = await resolve(c, { size, opacity });
    expect(sent).toHaveLength(1);
    expect(size).toHaveBeenCalledTimes(1);
    expect(size).toHaveBeenCalledWith({ semanticType: 'quantitative', theme: 'dark', values: [2, 7, 7] });
    expect(opacity).toHaveBeenCalledWith({ semanticType: 'quantitative', theme: 'dark', values: [22, 10, 40] });
    expect(spec.scales!.size!.range).toEqual([3, 361]);
    expect(spec.scales!.opacity!.range).toEqual([.3, .9]);
});

test('saved endpoints take precedence on their own side without mutating a frozen host scale', async () => {
    const c = chart({ ...fields, columns: [category], rows: [sales], opacity: [sales], size: [cost] }, { geoms: ['bar'] }, {
        scale: { row: { domainMax: 100 }, opacity: { rangeMin: .1 }, size: { rangeMax: 12 } },
    });
    const host: IChannelScales = Object.freeze({
        row: Object.freeze({ domainMin: -5, domainMax: 80 }),
        size: Object.freeze({ rangeMin: 2, rangeMax: 20 }),
        opacity: Object.freeze({ rangeMin: 0, rangeMax: .95 }),
    });
    const { model, spec } = await resolve(c, host);
    expect(model.panes[0].yDomain).toEqual([-5, 100]);
    expect(spec.scales!.size!.range).toEqual([2, 12]);
    expect(spec.scales!.opacity!.range).toEqual([.1, .95]);
});

test('time domains accept date strings while a missing channel never invokes the host', async () => {
    const theta = jest.fn(() => ({}));
    const c = chart({ ...fields, columns: [date], rows: [sales] }, { geoms: ['line'], timezoneDisplayOffset: 0 });
    const domain = ['2023-01-01', '2025-02-01'];
    const { model } = await resolve(c, { column: info => {
        expect(info.semanticType).toBe('temporal');
        return { domain };
    }, theta });
    expect(theta).not.toHaveBeenCalled();
    expect(model.panes[0].xDomain).toEqual(domain.map(Date.parse));
});

test('a host category domain overrides measure ranking for display without changing the sorted query', async () => {
    const c = chart({ ...fields, columns: [{ ...category, sort: 'descending' }], rows: [sales] }, { geoms: ['bar'] });
    const sorted = await resolve(c, {});
    const ordered = await resolve(c, { column: { domain: ['B', 'A'] } });
    expect(sorted.model.columns.leaves.map(l => l.path[0].value)).toEqual(['A', 'B']);
    expect(ordered.model.columns.leaves.map(l => l.path[0].value)).toEqual(['B', 'A']);
    expect(ordered.sent).toEqual(sorted.sent);
});

test('discrete domains order both axis and size members, retaining data absent from the specified order', async () => {
    const c = chart({ ...fields, columns: [category], rows: [sales], size: [category] }, { geoms: ['circle'] });
    const { model } = await resolve(c, {
        column: { domain: ['B', 'A'] }, size: { domain: ['C', 'B'], range: [4, 100] },
    });
    expect(model.columns.leaves.map(l => l.path[0].value)).toEqual(['B', 'A']);
    expect(model.channels.size!.members).toEqual(['C', 'B', 'A']);
});

test('polar channels receive aggregate aliases and preserve one-sided output ranges', async () => {
    const c = chart({ ...fields, color: [category], theta: [sales], radius: [cost] }, { geoms: ['arc'] });
    const { spec } = await resolve(c, {
        theta: { domain: [0, 80], rangeMax: Math.PI },
        radius: ({ values }) => ({ domainMin: 0, domainMax: Math.max(...values), rangeMin: 10 }),
    });
    expect(spec.scales!.theta).toMatchObject({ min: 0, max: 80, range: [undefined, Math.PI] });
    expect(spec.scales!.radius).toMatchObject({ min: 0, max: 40, range: [10, undefined] });
});

test.each(['row', 'column'] as const)('each repeated %s uses its own host pixel range and the saved endpoint', async axis => {
    const vertical = axis === 'row';
    const measures = [sales, cost];
    const c = chart({ ...fields, rows: vertical ? measures : [category], columns: vertical ? [category] : measures },
        { geoms: ['circle'] }, { scale: { [axis]: { rangeMin: vertical ? 120 : 10 } } });
    const { model } = await resolve(c, { [axis]: (info: IFieldInfos) => {
        const first = info.values.includes(9);
        return { domain: [0, 50], range: [50, vertical ? (first ? 20 : 70) : (first ? 110 : 60)] };
    } });
    const points = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter(p => p.selection);
    expect(points).toHaveLength(4);
    const leaves = (vertical ? model.rows : model.columns).leaves;
    const local = (i: number) => points.slice(i * 2, i * 2 + 2)
        .map(p => (vertical ? p.y - model.frame.top : p.x - model.frame.left) - leaves[i].offset)
        .sort((a, b) => a - b);
    expect(local(0)).toEqual(vertical ? [102, 106] : [24, 28]);
    expect(local(1)).toEqual(vertical ? [80, 88] : [42, 50]);
});

test('refetched interval values occupy one place each after the host domain', async () => {
    const band = dim('Band');
    const c = chart({ dimensions: [category, band], measures: [sales], columns: [category], rows: [sales], size: [band] },
        { geoms: ['circle'], defaultAggregated: false });
    const { plan, results } = await drawn(c, data.map((row, i) => ({ ...row, Band: i === 1 ? [20, 30] : [10, 20] })));
    const next = withChannelScales(plan, results, chartChannelScales(c, { size: { domain: ['Other'] } }, 'light'));
    expect(buildModel(next, results).channels.size!.members).toEqual(['Other', [10, 20], [20, 30]]);
});
