import { rowsOf, sourceOf } from '../../../tests/queryHelpers';
import { runQuery } from '../../computation/engine/query';
import { markQuery } from '../../../../worksheet-renderer/src/model';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { MEA_KEY_ID, MEA_VAL_ID } from '../../constants';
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

async function selections(c: IChart, data: IRow[], columnar = false, target: 'selection' | 'seriesSelection' = 'selection') {
    const source = columnar && sourceOf(data, Array.from(new Set(data.flatMap(row => Object.keys(row)))), 2);
    const query = async (q: IDataQueryPayload) => source ? rowsOf(await runQuery(source, q)) : local(data, q.workflow, q.limit);
    const { model, sent, around } = await drawn(c, data, query);
    const scene = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const marks = scene.items.flatMap(item => item[target] ?? []);
    return Array.from(new Map(marks.map(mark => [mark.id, mark])).values()).map(mark => {
        const { payload, ...origin } = markQuery(model, mark)!;
        const request = { workflow: composeWorkflow(around, c.config.defaultAggregated, payload), limit: payload.limit };
        expect(sent).toContainEqual(request);
        const fields = markFields(mark.predicates, model.plan.spec.fold);
        const host = jest.fn(query);
        const plan = detailPlan(c, fields, host, { request, ...origin });
        return { fields, request, box: origin.box, host, plan, mark };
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

const name = { ...dim(MEA_KEY_ID), name: 'Measure names' };
const value = { ...mea(MEA_VAL_ID), name: 'Measure values' }, cost = mea('cost');
const folded = {
    ...base, filters: [], dimensions: [...base.dimensions, name], measures: [sales, cost, value],
    rows: [value], columns: [category, name], details: [product, region],
};
const folds = { geoms: ['boxplot' as const], folds: ['sales', 'cost'] };
const data = orders.map((row, i) => ({ ...row, cost: [7, 7, 7, 15, 15, 7][i] }));

async function foldedRows(hit: Awaited<ReturnType<typeof selections>>[number]) {
    const { fields, host, plan } = hit;
    expect(fields).toEqual({ category: 'A' });
    if (plan.kind !== 'groups') throw Error(plan.kind);
    const groups = await plan.load();
    const rows = (await Promise.all(groups.map(group => group.computation({ workflow: [] })))).flat();
    expect(JSON.stringify([fields, groups.map(g => g.label), host.mock.calls.slice(1)])).not.toMatch(/__ws_|gw_mea_/);
    return rows;
}

test.each([false, true])('a folded box replays the global limit on the wide table, columnar = %s', async columnar => {
    const boxes = await selections(chart(folded, { ...folds, limit: 2 }), data, columnar);
    expect(boxes).toHaveLength(2);
    for (const hit of boxes) {
        expect(await foldedRows(hit)).toEqual(data.slice(0, 3));
        expect(hit.host.mock.calls[0][0]).toEqual(hit.request);
    }
});

test.each(['color', 'size', 'opacity'])('folded sum and mean on %s read the same source after HAVING', async channel => {
    const c = chart({ ...folded, filters: [having], [channel]: [{ ...value, aggName: 'mean' }] }, folds);
    const boxes = await selections(c, data);
    expect(boxes).toHaveLength(4);
    for (const hit of boxes) {
        const key = hit.mark.values[MEA_KEY_ID];
        const group = hit.mark.values['__ws_' + channel];
        // sales and cost both have a mean of 15, in disjoint groups.
        const first = key === 'sales' ? group === 15 : group === 7;
        const expected = first ? data.slice(0, 3) : data.slice(3, 5);
        expect(await foldedRows(hit)).toEqual(expected);
    }
});

test('a box combining Measure Names on Details can use any matching source exactly once', async () => {
    const c = chart({
        ...folded, columns: [category], details: [name, product, region], color: [{ ...value, aggName: 'mean' }],
    }, folds);
    const boxes = await selections(c, data);
    const fifteen = boxes.find(hit => hit.mark.values.__ws_color === 15)!;
    expect(await foldedRows(fifteen)).toEqual(data.slice(0, 5));
});

test('a folded outlier still selects its own group directly without private aliases', async () => {
    const rows = [1, 2, 3, 4, 500].map((sales, i) => ({ category: 'A', product: String(i), region: 'East', sales, cost: 4 }));
    const hits = await selections(chart({ ...folded, filters: [{ ...having, rule: { type: 'range', value: [1, null] } }] }, folds), rows);
    const outlier = hits.find(hit => hit.fields.product === '4')!;
    expect(outlier.fields).toEqual({ category: 'A', product: '4', region: 'East' });
    if (outlier.plan.kind !== 'rows') throw Error(outlier.plan.kind);
    expect(await outlier.plan.computation({ workflow: [] })).toEqual([rows[4]]);
    expect(JSON.stringify(outlier.host.mock.calls)).not.toMatch(/__ws_|gw_mea_/);
});

test.each([false, true])('the clicked measure keeps only groups with its own observations, columnar = %s', async columnar => {
    const sparse = [10, 40, 30, null].map((sales, i) => ({
        category: 'A', product: String(i), region: 'East', sales, cost: [null, 10, 7, 11][i],
    }));
    const c = chart({ ...folded, rows: [{ ...value, aggName: 'mean' }] }, folds);
    const boxes = await selections(c, sparse, columnar);
    expect(boxes).toHaveLength(2);
    for (const hit of boxes) {
        const sales = hit.mark.values[MEA_KEY_ID] === 'mean(sales)';
        expect(await foldedRows(hit)).toEqual(sales ? sparse.slice(0, 3) : sparse.slice(1));
    }
});

test('folded names on Color respect descending means and a limit applied after HAVING', async () => {
    const c = chart({
        ...folded, rows: [{ ...value, aggName: 'mean' }], columns: [{ ...category, sort: 'descending' }],
        color: [name], filters: [having],
    }, { ...folds, limit: 2 });
    const boxes = await selections(c, data);
    expect(boxes).toHaveLength(2);
    for (const hit of boxes) {
        expect(hit.request.workflow.map(s => s.type)).toEqual(['view', 'filter', 'sort']);
        expect(hit.request.workflow.at(-1)).toMatchObject({ by: ['__ws_fold_0', '__ws_fold_1'], sort: 'descending' });
        expect(await foldedRows(hit)).toEqual(data.slice(3, 5));
        expect(hit.host.mock.calls[0][0]).toEqual(hit.request);
    }
});

test('a limited folded box cannot fall back to all rows after its drawing metadata expires', () => {
    const c = chart(folded, { ...folds, limit: 2 });
    const host = jest.fn();
    expect(detailPlan(c, { category: 'A' }, host).kind).toBe('missing');
    expect(host).not.toHaveBeenCalled();
});

test.each([false, true])('a complete folded box with sparse detail pairs opens a single result, columnar = %s', async columnar => {
    const hits = await selections(chart(folded, folds), data, columnar);
    const boxes = hits.filter(hit => hit.box);
    expect(boxes).toHaveLength(2);
    for (const { plan, host } of boxes) {
        if (plan.kind !== 'groups') throw Error(plan.kind);
        const groups = await plan.load();
        expect(groups).toHaveLength(1);
        expect(await groups[0].computation({ workflow: [] })).toEqual(data);
        expect(JSON.stringify(host.mock.calls[1])).not.toMatch(/Figs|Limes|East|West/);
    }
});

const recorded = { ...dim('recorded'), semanticType: 'temporal' as const, offset: 0 };

test.each([false, true])('temporal boxes retain the typed epoch keys of valid observations after HAVING, columnar = %s', async columnar => {
    const c = chart({ ...base, rows: [recorded], dimensions: [category, recorded] },
        { geoms: ['boxplot'], timezoneDisplayOffset: -60 });
    for (const encode of [String, BigInt]) {
        const rows = [
            { category: 'A', recorded: encode(1704067200000), sales: 6 },
            { category: 'A', recorded: encode(1704067200000), sales: 5 },
            { category: 'A', recorded: encode(-946684800000), sales: 14 },
            { category: 'A', recorded: encode(1704240000000), sales: 2 },
            { category: 'A', recorded: encode(8640000000000000), sales: 11 },
            { category: 'A', recorded: '2024-02-31', sales: 13 },
            { category: 'B', recorded: encode(1704067200000), sales: 20 },
        ];
        const hits = await selections(c, rows, columnar);
        const { box, plan, mark } = hits.find(hit => hit.fields.category === 'A')!;
        expect(box?.temporal).toBe(true);
        expect(mark.values.count).toEqual(2);
        if (plan.kind !== 'groups') throw Error(plan.kind);
        const groups = await plan.load();
        expect(groups).toHaveLength(1);
        expect(await groups[0].computation({ workflow: [] })).toEqual(rows.slice(0, 3));
    }
});

test.each([false, true])('a limited temporal box matches the selected folded measure and its source dates, columnar = %s', async columnar => {
    const c = chart({
        ...folded, rows: [recorded], dimensions: [category, name, recorded], color: [value], details: [],
    }, { ...folds, limit: 2 });
    const rows = [
        { category: 'A', recorded: BigInt(1704067200000), sales: 10, cost: 15 },
        { category: 'A', recorded: '1704153600000', sales: 15, cost: 10 },
        { category: 'A', recorded: '1704240000000', sales: 10, cost: 10 },
    ];
    const hits = await selections(c, rows, columnar);
    expect(hits).toHaveLength(4);
    for (const { plan, box, mark } of hits) {
        expect(box?.temporal).toBe(true);
        if (plan.kind !== 'groups') throw Error(plan.kind);
        const groups = await plan.load();
        expect(groups).toHaveLength(1);
        const source = mark.values[MEA_KEY_ID] === 'sum(sales)' ? 'sales' : 'cost';
        expect(await groups[0].computation({ workflow: [] })).toEqual(
            rows.slice(0, 2).filter(row => row[source] === mark.values.__ws_color)
        );
    }
});

describe.each([false, true])('worksheet line details (columnar = %s)', columnar => {
    const date = { ...category, semanticType: 'temporal' as const };
    const data = [
        { category: '2024-01-01', sales: 10, region: 'East' },
        { category: '2024-02-01', sales: 20, region: 'East' },
        { category: '2024-03-01', sales: 30, region: 'East' },
        { category: '2024-01-01', sales: 5, region: 'East' },
        { category: '2024-02-01', sales: 20, region: 'West' },
    ];
    const shelves = { ...base, dimensions: [date, region], columns: [date], color: [region], filters: [] };

    test.each(['line', 'auto'])('limited %s strokes use only the plotted observations', async geom => {
        for (const defaultAggregated of [true, false]) {
            const c = chart(shelves, { geoms: [geom], defaultAggregated, limit: 2 });
            const [{ fields, plan, host }] = await selections(c, data, columnar, 'seriesSelection');
            expect(fields).toEqual({ region: 'East' });
            if (plan.kind !== 'groups') throw Error(plan.kind);
            const groups = await plan.load();
            expect(host).toHaveBeenCalledTimes(defaultAggregated ? 0 : 1);
            const rows = (await Promise.all(groups.map(g => g.computation({ workflow: [] })))).flat();
            const expected = defaultAggregated ? [data[0], data[1], data[3]] : data.slice(0, 2);
            expect(rows).toEqual(expect.arrayContaining(expected));
            expect(rows).toHaveLength(expected.length);

            const points = await selections(c, data, columnar);
            const vertex = points.find(p => p.fields.category === data[0].category)!.plan;
            if (vertex.kind !== 'rows') throw Error(vertex.kind);
            expect(await vertex.computation({ workflow: [] })).toEqual(defaultAggregated ? [data[0], data[3]] : [data[0]]);
        }
    });

    test('a filtered line includes all contributors to its qualifying dates only', async () => {
        const filters = [{ ...having, rule: { ...having.rule, value: [15, 20] as [number, number] } }];
        const c = chart({ ...shelves, filters }, { geoms: ['line'] });
        const [{ fields, request, plan, host }] = await selections(c, data, columnar, 'seriesSelection');
        expect(fields).toEqual({ region: 'East' });
        expect(request.limit).toBeUndefined();
        if (plan.kind !== 'groups') throw Error(plan.kind);
        const groups = await plan.load();
        expect(groups).toHaveLength(1);
        expect(host).not.toHaveBeenCalled();
        // January's two small sales qualify together. March and the West series do not belong to this stroke.
        expect(await groups[0].computation({ workflow: [] })).toEqual([data[0], data[1], data[3]]);
        expect(host).toHaveBeenCalledTimes(1);
        expect(host.mock.calls[0][0].workflow).toContainEqual({
            type: 'filter', filters: expect.arrayContaining([
                { fid: 'region', rule: { type: 'one of', value: ['East'] } },
                { fid: 'category', rule: { type: 'one of', value: [data[0].category, data[1].category] } },
            ]),
        });
    });

    test('a limit cutting identical raw observations cannot open their unfiltered rows', async () => {
        const c = chart(shelves, { geoms: ['line'], defaultAggregated: false, limit: 2 });
        const [{ plan, host }] = await selections(c, [...data, data[0]], columnar, 'seriesSelection');
        if (plan.kind !== 'groups') throw Error(plan.kind);
        expect(await plan.load()).toEqual([]);
        expect(host).toHaveBeenCalledTimes(1);
        expect(host.mock.calls[0][0].limit).toBeLessThanOrEqual(5);
    });

    test('a missing raw series key does not include the null series', async () => {
        const c = chart(shelves, { geoms: ['line'], defaultAggregated: false });
        const sparse = data.slice(0, 2).map(({ category, sales }) => ({ category, sales }));
        const rows = [...sparse, ...sparse.map(row => ({ ...row, region: null }))];
        const lines = await selections(c, rows, columnar, 'seriesSelection');
        expect(lines).toHaveLength(2);
        const { plan } = lines.find(({ fields }) => fields.region === undefined)!;
        if (plan.kind !== 'rows') throw Error(plan.kind);
        const members = await plan.computation({ workflow: [] });
        expect(members.map(row => row.region)).toEqual([undefined, undefined]);
    });
});
