import { rowsOf, sourceOf } from '../../../tests/queryHelpers';
import { runQuery } from '../../computation/engine/query';
import { markQuery } from '../../../../worksheet-renderer/src/model';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { detailPlan } from '../../components/dataBoardQuery';
import type { IChart, IDataQueryPayload, IRow } from '../../interfaces';
import { markFields } from './adapter';
import { composeWorkflow } from './having';
import { calc, chart, dim, drawn, local, mea } from './testing';

const category = dim('category'), product = dim('product'), region = dim('region'), sales = mea('sales');
const having = { ...sales, enableAgg: true, rule: { type: 'range' as const, value: [10, null] as [number, null] } };
const base = { columns: [category], rows: [sales], dimensions: [category, product, region], measures: [sales], filters: [having] };
const orders = [
    { category: 'A', region: 'East', product: 'Figs', sales: 10 },
    { category: 'A', region: 'East', product: 'Figs', sales: 20 },
    { category: 'A', region: 'West', product: 'Limes', sales: 15 },
    { category: 'A', region: 'East', product: 'Limes', sales: 30 },
    { category: 'A', region: 'West', product: 'Figs', sales: 30 },
    { category: 'A', region: 'North', product: 'Plums', sales: 3 },
];

async function selections(c: IChart, data: IRow[], columnar = false) {
    const source = columnar && sourceOf(data, Array.from(new Set(data.flatMap(row => Object.keys(row)))), 2);
    const query = async (q: IDataQueryPayload) => source ? rowsOf(await runQuery(source, q)) : local(data, q.workflow, q.limit);
    const { model, sent, around } = await drawn(c, data, query);
    const scene = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const marks = scene.items.flatMap(item => item.selection ? [item.selection] : []);
    return Array.from(new Map(marks.map(mark => [mark.id, mark])).values()).map(mark => {
        const { payload, box } = markQuery(model, mark)!;
        const request = { workflow: composeWorkflow(around, c.config.defaultAggregated, payload), limit: payload.limit };
        expect(sent).toContainEqual(request);
        const fields = markFields(mark.predicates, model.plan.spec.fold);
        const host = jest.fn(query);
        const plan = detailPlan(c, fields, host, { request, box });
        return { fields, request, box, host, plan };
    });
}

test.each(['color', 'size', 'opacity'])('%s separates sparse groups by mean of the same measure used for the sum', async channel => {
    const c = chart({ ...base, details: [product, region], [channel]: [mea('sales', 'mean')] }, { geoms: ['boxplot'] });
    const boxes = await selections(c, orders);
    expect(boxes).toHaveLength(2);
    for (const { fields, box, host, plan } of boxes) {
        expect(fields).toEqual({ category: 'A' });
        expect(box!.aggregates[0].key).toBe('__ws_' + channel);
        if (plan.kind !== 'groups') throw Error(plan.kind);
        const groups = await plan.load();
        expect(groups).toHaveLength(2);
        const members = (await Promise.all(groups.map(g => g.computation({ workflow: [] })))).flat();
        const first = box!.aggregates[0].value === 15;
        expect(members).toEqual(expect.arrayContaining(first ? orders.slice(0, 3) : orders.slice(3, 5)));
        expect(members).toHaveLength(first ? 3 : 2);
        expect(JSON.stringify(host.mock.calls.slice(1))).not.toContain('__ws_');
    }
});

test('the selected pane chooses the observation and every aggregate coordinate, even without HAVING', async () => {
    const c = chart({
        ...base, filters: [], rows: [sales, mea('sales', 'max')], details: [product, region],
        color: [mea('sales', 'mean')], size: [sales],
    }, { geoms: ['boxplot'] });
    const boxes = await selections(c, orders);
    expect(boxes).toHaveLength(8);
    const expected = [
        { mean: 15, sum: 30, members: orders.slice(0, 2) }, { mean: 15, sum: 15, members: [orders[2]] },
        { mean: 30, sum: 30, members: orders.slice(3, 5) }, { mean: 3, sum: 3, members: [orders[5]] },
    ];
    expect(new Set(boxes.map(b => b.box!.valueKey))).toEqual(new Set(['__ws_rowm0', '__ws_rowm1']));
    for (const { box, plan } of boxes) {
        const [mean, sum] = box!.aggregates.map(a => a.value);
        if (plan.kind !== 'groups') throw Error(plan.kind);
        const groups = await plan.load();
        const members = (await Promise.all(groups.map(g => g.computation({ workflow: [] })))).flat();
        expect(members).toEqual(expected.find(e => e.mean === mean && e.sum === sum)?.members);
    }
});

test.each(['bar', 'boxplot'] as const)('an aggregate expression typed as a dimension on %s Details is not a source key', async geom => {
    const last = { ...calc('last', 'Last region', 'max(region)', 'aggregate'), analyticType: 'dimension' as const, semanticType: 'nominal' as const };
    const c = chart({ ...base, dimensions: [...base.dimensions, last], details: [last] }, { geoms: [geom] });
    const [{ plan, host }] = await selections(c, orders);
    if (plan.kind !== 'rows') throw Error(plan.kind);
    expect(await plan.computation({ workflow: [] })).toEqual(orders);
    expect(host).toHaveBeenCalledTimes(1);
});

test.each([['auto', 'shape'], ['rect', 'shape'], ['area', 'size'], ['arc', 'size']] as const)(
    '%s keeps the group identified by the retained %s channel under an aggregate filter', async (geom, shelf) => {
        const c = chart({ ...base, [shelf]: [region], ...(geom === 'arc' ? { rows: [], theta: [sales] } : {}) }, { geoms: [geom] });
        for (const columnar of [false, true]) {
            const marks = await selections(c, orders, columnar);
            // North fails the filter. Neither of the remaining marks may include the other's rows.
            expect(marks.map(mark => mark.fields.region).sort()).toEqual(['East', 'West']);
            for (const { fields, plan, host } of marks) {
                if (plan.kind !== 'rows') throw Error(plan.kind);
                expect(await plan.computation({ workflow: [] })).toEqual(orders.filter(row => row.region === fields.region));
                expect(host).toHaveBeenCalledTimes(1);
            }
        }
    }
);

test('a sorted parent and a global limit use the marks task, not the ranking task or a fresh unsorted view', async () => {
    const data = [12, 61, 41, 51].map((sales, i) => ({ category: i === 3 ? 'B' : 'A', product: i, region: 'West', sales }));
    const c = chart({
        ...base, details: [product], columns: [{ ...category, sort: 'descending' }, region],
    }, { geoms: ['boxplot'], limit: 2 });
    const boxes = await selections(c, data);
    expect(boxes).toHaveLength(2);
    const { plan, request, host } = boxes.find(b => b.fields.category === 'A')!;
    expect(request.limit).toBe(2);
    expect(request.workflow).toContainEqual({ type: 'sort', by: ['__ws_rowm0'], sort: 'descending' });
    if (plan.kind !== 'groups') throw Error(plan.kind);
    const [group] = await plan.load();
    expect(host.mock.calls[0][0]).toEqual(request);
    expect(await group.computation({ workflow: [] })).toEqual([data[1]]);
});

test('a null aggregate coordinate is a real box, a missing coordinate cannot expand the selection', async () => {
    const weight = mea('weight', 'mean');
    const c = chart({ ...base, measures: [sales, weight], color: [weight], details: [region, product] }, { geoms: ['boxplot'] });
    const data = orders.map((order, i) => ({ ...order, weight: i < 2 ? null : 1 }));
    const boxes = await selections(c, data);
    const { fields, box, request, plan } = boxes.find(b => b.box!.aggregates[0].value === null)!;
    if (plan.kind !== 'groups') throw Error(plan.kind);
    const [group] = await plan.load();
    expect(await group.computation({ workflow: [] })).toEqual(data.slice(0, 2));
    const invalid = { ...box!, aggregates: [{ ...box!.aggregates[0], value: undefined }] };
    const host = jest.fn();
    expect(detailPlan(c, fields, host, { request, box: invalid }).kind).toBe('missing');
    expect(host).not.toHaveBeenCalled();
});

test.each([false, true])('a limited box retains sparse JSON properties grouped with null, columnar = %s', async columnar => {
    const c = chart({ ...base, filters: [], details: [region], color: [mea('sales', 'mean')] },
        { geoms: ['boxplot'], limit: 100 });
    const data = [
        { category: 'A', sales: 10 },
        { category: 'A', sales: 14 },
        { category: 'A', region: null, sales: 19 },
        { category: 'B', region: 'West', sales: 30 },
    ];
    const boxes = await selections(c, data, columnar);
    expect(boxes).toHaveLength(2);
    for (const { plan, box } of boxes) {
        if (plan.kind !== 'groups') throw Error(plan.kind);
        const [group] = await plan.load();
        const value = box!.aggregates[0].value;
        const rows = await group.computation({ workflow: [] });
        expect(rows).toEqual(value === 30 ? [data[3]] : data.slice(0, 3));
    }
});

test('a fractional aggregate stays local when looking up eligible detail groups', async () => {
    const c = chart({ ...base, filters: [], details: [region], color: [mea('sales', 'mean')] }, { geoms: ['boxplot'] });
    const data = [
        ...[10, 10, 11].map(sales => ({ category: 'A', region: 'East', sales })),
        { category: 'A', region: 'West', sales: 30 },
    ];
    const boxes = await selections(c, data);
    expect(boxes).toHaveLength(2);
    for (const { plan, host, box } of boxes) {
        if (plan.kind !== 'groups') throw Error(plan.kind);
        const [group] = await plan.load();
        const filters = host.mock.calls[0][0].workflow.flatMap(step => step.type === 'filter' ? step.filters : []);
        expect(filters.map(f => f.fid)).toEqual(['category']);
        const rows = await group.computation({ workflow: [] });
        expect(rows).toEqual(box!.aggregates[0].value === 30 ? data.slice(3) : data.slice(0, 3));
    }
});

test.each([false, true])('a sparse outlier identifies its own group, columnar = %s', async columnar => {
    const c = chart({ ...base, details: [region] }, { geoms: ['boxplot'] });
    const data = [
        ...[10, 11, 12, 13].map((sales, i) => ({ category: 'A', sales, region: 'R' + i })),
        { category: 'A', sales: 100 },
    ];
    const marks = await selections(c, data, columnar);
    const outlier = marks.find(({ fields }) => 'region' in fields)!;
    expect(outlier.plan.kind).toBe('rows');
    if (outlier.plan.kind !== 'rows') throw Error(outlier.plan.kind);
    expect(await outlier.plan.computation({ workflow: [] })).toEqual([data.at(-1)]);
});

test.each([false, true])('a selected null group includes absent and explicit null contributors, columnar = %s', async columnar => {
    const c = chart({ ...base, details: [region] }, { geoms: ['boxplot'] });
    const rows = [{ region: 'East', sales: 10 }, { category: null, region: 'East', sales: 14 }];
    for (const pair of [rows, rows.slice().reverse()]) {
        const data = [...pair, { category: 'A', region: 'East', sales: 30 }];
        const marks = await selections(c, data, columnar);
        const { plan } = marks.find(({ fields }) => fields.category == null)!;
        if (plan.kind !== 'groups') throw Error(plan.kind);
        const [group] = await plan.load();
        expect(await group.computation({ workflow: [] })).toEqual(pair);
    }
});

test('non-finite and big integer coordinates identify distinct groups without leaking aliases', async () => {
    const c = chart({ ...base, filters: [], details: [region], color: [mea('sales', 'mean')] }, { geoms: ['boxplot'] });
    const [{ request, box }] = await selections(c, orders);
    const series = [null, NaN, Infinity, -Infinity, BigInt('9007199254740993'), '9007199254740993'];
    const result = series.map((value, i) => ({ category: 'A', region: 'R' + i, [box!.aggregates[0].key]: value, [box!.valueKey]: 12 }));
    const data = series.map((_, i) => ({ category: 'A', region: 'R' + i, sales: 12 }));
    for (const [i, value] of series.entries()) {
        const host = jest.fn(async (q: IDataQueryPayload) => local(data, q.workflow, q.limit)).mockResolvedValueOnce(result);
        const selected = { ...box!, aggregates: [{ ...box!.aggregates[0], value }] };
        const plan = detailPlan(c, { category: 'A' }, host, { request, box: selected });
        if (plan.kind !== 'groups') throw Error(plan.kind);
        const [group] = await plan.load();
        expect(await group.computation({ workflow: [] })).toEqual([data[i]]);
    }
});

test.each([false, true])('a limited dimension box skips an absent observation, columnar = %s', async columnar => {
    const year = { ...dim('year'), semanticType: 'quantitative' as const };
    const c = chart({ ...base, rows: [year], dimensions: [category, region, year], filters: [], details: [region] },
        { geoms: ['boxplot'], limit: 100 });
    const data = [
        { category: 'A', region: 'E', year: 2020 }, { category: 'A', region: 'W', year: 2021 },
        { category: 'A', region: 'N' },
    ];
    const [{ plan }] = await selections(c, data, columnar);
    if (plan.kind !== 'groups') throw Error(plan.kind);
    const rows = (await Promise.all((await plan.load()).map(group => group.computation({ workflow: [] })))).flat();
    expect(rows).toEqual(data.slice(0, 2));
});
