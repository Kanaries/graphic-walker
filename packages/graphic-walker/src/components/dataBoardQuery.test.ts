import { COUNT_FIELD_ID, MEA_KEY_ID, MEA_VAL_ID } from '../constants';
import type { IDataQueryPayload, IRow, IViewField } from '../interfaces';
import { calc, chart, dim, local, mea } from '../renderer/native/testing';
import { projectedWorkflow } from '../utils/workflow';
import { detailPlan } from './dataBoardQuery';

const category = dim('category');
const sales = mea('sales');
const having = { ...sales, enableAgg: true, rule: { type: 'range' as const, value: [15, null] as [number, null] } };
const source = [
    { category: 'A', sales: 8 }, { category: 'A', sales: 9 }, { category: 'A', sales: 1 },
    { category: 'B', sales: 4 }, { category: null, sales: 20 },
];
const base = { dimensions: [category], measures: [sales], columns: [category], rows: [sales], filters: [having] };
const raw: IDataQueryPayload = { workflow: [{ type: 'view', query: [{ op: 'raw', fields: ['*'] }] }] };
function host(data: IRow[]) {
    return jest.fn((payload: IDataQueryPayload) => local(data, payload.workflow, payload.limit));
}

test.each([true, false])('a row filter on the same measure still applies (aggregation %s)', async (defaultAggregated) => {
    const compute = host(source);
    const where = { ...having, enableAgg: false, rule: { ...having.rule, value: [5, null] as [number, null] } };
    const plan = detailPlan(chart({ ...base, filters: [where, having] }, { defaultAggregated }), { category: 'A' }, compute);
    if (plan.kind !== 'rows') throw Error(plan.kind);
    expect(await plan.computation(raw)).toEqual(source.slice(0, 2));
    expect(compute).toHaveBeenCalledTimes(1);
});

test('an ungrouped total and an explicit null key keep their contributors, an absent key does not open up the query', async () => {
    const compute = host(source);
    const total = detailPlan(chart({ ...base, columns: [] }), {}, compute);
    const missing = detailPlan(chart(base), { category: undefined }, compute);
    const absent = detailPlan(chart(base), {}, compute);
    const selectedNull = detailPlan(chart(base), { category: null }, compute);
    expect([missing.kind, absent.kind]).toEqual(['missing', 'missing']);
    if (total.kind !== 'rows' || selectedNull.kind !== 'rows') throw Error('expected a direct row query');
    expect(await total.computation(raw)).toEqual(source);
    expect(await selectedNull.computation(raw)).toEqual([source[4]]);
    expect(compute).toHaveBeenCalledTimes(2);
});

const region = dim('region');
const channel = dim('channel');
const boxes = chart({ ...base, dimensions: [category, region, channel], details: [region, channel] }, { geoms: ['boxplot'] });
const orders = [
    { category: 'A', region: 'East', channel: 'Web', sales: 8 }, { category: 'A', region: 'East', channel: 'Web', sales: 8 },
    { category: 'A', region: 'West', channel: 'Shop', sales: 9 }, { category: 'A', region: 'West', channel: 'Shop', sales: 12 },
    { category: 'A', region: 'East', channel: 'Shop', sales: 1 }, { category: 'A', region: 'West', channel: 'Web', sales: 2 },
    { category: 'B', region: 'East', channel: 'Web', sales: 30 },
];

test('a box can cover disjoint qualifying pairs without including either rejected cross-pair', async () => {
    const compute = host(orders);
    const plan = detailPlan(boxes, { category: 'A' }, compute);
    if (plan.kind !== 'groups') throw Error(plan.kind);
    const groups = await plan.load();
    expect(groups).toHaveLength(2);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(compute.mock.calls[0][0].workflow).toContainEqual(expect.objectContaining({ type: 'view', query: [
        expect.objectContaining({ op: 'aggregate', groupBy: ['category', 'region', 'channel'] }),
    ] }));
    expect(await groups[0].computation(raw)).toEqual(orders.slice(0, 2));
    expect(await groups[1].computation(raw)).toEqual(orders.slice(2, 4));
    expect(detailPlan(boxes, {}, compute).kind).toBe('missing');
    const outlier = detailPlan(boxes, { category: 'A', region: 'East', channel: 'Web' }, compute);
    if (outlier.kind !== 'rows') throw Error(outlier.kind);
    expect(await outlier.computation(raw)).toEqual(orders.slice(0, 2));
});

test('one missing dimension or a full product of keys needs just one table', async () => {
    for (const details of [[region], [region, channel]]) {
        const complete = orders.map(row => ({ ...row, sales: 20 }));
        const plan = detailPlan(chart({ ...boxes.encodings, details }, boxes.config), { category: 'A' }, host(complete));
        if (plan.kind !== 'groups') throw Error(plan.kind);
        const groups = await plan.load();
        expect(groups).toHaveLength(1);
        expect(await groups[0].computation(raw)).toEqual(complete.slice(0, -1));
    }
});

test('the global chart limit is applied before selecting the box, and missing groups cannot yield unfiltered rows', async () => {
    const limited = chart({ ...boxes.encodings, columns: [{ ...category, sort: 'descending' }] }, { ...boxes.config, limit: 2 });
    const compute = host(orders);
    const plan = detailPlan(limited, { category: 'A' }, compute);
    if (plan.kind !== 'groups') throw Error(plan.kind);
    const groups = await plan.load();
    expect(groups).toHaveLength(1);
    expect(compute.mock.calls[0][0].limit).toBe(2);
    expect(await groups[0].computation(raw)).toEqual(orders.slice(2, 4));
    const gone = detailPlan(limited, { category: 'C' }, compute);
    if (gone.kind !== 'groups') throw Error(gone.kind);
    expect(await gone.load()).toEqual([]);
});

test('row filters precede bins and calculated filters, typed tuple values survive drill-down', async () => {
    const bucket: IViewField = { ...dim('bucket'), computed: true,
        expression: { op: 'bin', as: 'bucket', params: [{ type: 'field', value: 'sales' }], num: 2 } };
    const date: IViewField = { ...dim('date'), semanticType: 'temporal' };
    const twice = calc('twice', 'twice', 'sales * 2', 'row');
    const c = chart({
        ...base, dimensions: [category, bucket, date], measures: [sales, twice], details: [bucket, date],
        filters: [having, { ...having, enableAgg: false, rule: { type: 'range', value: [null, 30] } },
            { ...twice, rule: { type: 'range', value: [16, null] } }],
    }, { geoms: ['boxplot'] });
    const input = [
        { category: 'A', date: '2024-01-02', sales: 8 }, { category: 'A', date: '2024-01-02', sales: 9 },
        { category: 'A', date: null, sales: 30 }, { category: 'A', date: null, sales: 10 },
        { category: 'A', date: null, sales: 1000 }, { category: 'A', date: '2024-01-02', sales: 1 },
    ];
    const compute = host(input);
    const plan = detailPlan(c, { category: 'A' }, compute);
    if (plan.kind !== 'groups') throw Error(plan.kind);
    const groups = await plan.load();
    expect(groups).toHaveLength(2);
    const rows = (await Promise.all(groups.map(g => g.computation(raw)))).flat();
    expect(rows.map(row => [row.sales, row.twice, row.date, row.bucket])).toEqual([
        [8, 16, '2024-01-02', [1, 15.5]], [9, 18, '2024-01-02', [1, 15.5]], [30, 60, null, [15.5, 30]],
    ]);
});

test('a raw folded selection and a row calculation still apply without active aggregate filters', async () => {
    const doubled = calc('doubled', 'doubled', 'sales * 2', 'row');
    const compute = host(source);
    const c = chart({ ...base, measures: [sales, doubled], filters: [{ ...having, rule: null }] }, { defaultAggregated: false });
    const plan = detailPlan(c, { category: 'A', [MEA_KEY_ID]: 'sales', [MEA_VAL_ID]: 9 }, compute);
    if (plan.kind !== 'rows') throw Error(plan.kind);
    expect(await plan.computation(raw)).toEqual([{ category: 'A', sales: 9, doubled: 18 }]);
    expect(compute).toHaveBeenCalledTimes(1);
});

describe('raw folded Vega selections', () => {
    const key = dim(MEA_KEY_ID);
    const value = mea(MEA_VAL_ID);
    const chartFor = (name: string, cost = 'Cost') => chart({
        dimensions: [key, category], columns: [key], rows: [value],
        measures: [{ ...sales, name }, { ...mea('cost'), name: cost }, value],
    }, { defaultAggregated: false, folds: ['sales', 'cost'], geoms: ['auto'], limit: 10 }, { renderer: 'vega-lite' });

    test.each(['Sales', 'cost', 'Sales.USD]'])('the display name %s identifies its own field even if another ID matches', async name => {
        const rows = [{ category: 'A', sales: 9, cost: 3 }, { category: 'A', sales: 3, cost: 9 }, { category: 'B', sales: 9, cost: 1 }];
        const compute = host(rows);
        const plan = detailPlan(chartFor(name), { category: 'A', [MEA_KEY_ID]: name, [MEA_VAL_ID]: 9 }, compute);
        if (plan.kind !== 'rows') throw Error(plan.kind);
        expect(await plan.computation(raw)).toEqual([rows[0]]);
    });

    test.each(['Sales', 'sales', 'missing'])('an ambiguous or stale display name %s cannot request unrelated rows', name => {
        const compute = host(source);
        const plan = detailPlan(chartFor('Sales', 'Sales'), { [MEA_KEY_ID]: name, [MEA_VAL_ID]: 9 }, compute);
        expect(plan.kind).toBe('missing');
        expect(compute).not.toHaveBeenCalled();
    });

    test('a null observation stays a row filter and incomplete or conflicting tuples refuse to query', async () => {
        const rows = [{ sales: null }, { sales: 9 }];
        const c = chartFor('Sales');
        const compute = host(rows);
        const selected = { [MEA_KEY_ID]: 'Sales', [MEA_VAL_ID]: null };
        const plan = detailPlan(c, selected, compute);
        if (plan.kind !== 'rows') throw Error(plan.kind);
        expect(await plan.computation(raw)).toEqual([rows[0]]);
        expect(detailPlan(c, { ...selected, [MEA_KEY_ID]: undefined }, compute).kind).toBe('missing');
        expect(detailPlan(c, { ...selected, [MEA_VAL_ID]: undefined }, compute).kind).toBe('missing');
        expect(detailPlan(c, { ...selected, sales: 9 }, compute).kind).toBe('missing');
        expect(compute).toHaveBeenCalledTimes(1);
    });

    test('the filter uses the join projection, including an active row with a zero value', async () => {
        const c = chartFor('Sales');
        c.encodings.measures[0] = { ...c.encodings.measures[0], fid: 'orders.sales', originalFid: 'sales' };
        c.config.folds = ['orders.sales', 'cost'];
        const rows = [{ 'orders.sales': 0, sales: 5 }, { 'orders.sales': 5, sales: 0 }];
        const plan = detailPlan(c, { [MEA_KEY_ID]: 'Sales', [MEA_VAL_ID]: 0 }, host(rows));
        if (plan.kind !== 'rows') throw Error(plan.kind);
        expect(await plan.computation(raw)).toEqual([rows[0]]);
    });

    test('a virtual fold with the same name cannot be mistaken for the physical field', () => {
        const c = chartFor('Row count');
        c.encodings.measures.push({ ...mea(COUNT_FIELD_ID), name: 'Row count' });
        c.config.folds!.push(COUNT_FIELD_ID);
        const compute = host(source);
        const plan = detailPlan(c, { [MEA_KEY_ID]: 'Row count', [MEA_VAL_ID]: 1 }, compute);
        expect(plan.kind).toBe('missing');
        expect(compute).not.toHaveBeenCalled();
    });

    test('only fields used in the raw fold compete for a name', async () => {
        const c = chartFor('Sales');
        c.encodings.measures.push({ ...mea('other'), name: 'Sales' }, calc('average', 'Sales', 'avg(sales)', 'aggregate'));
        c.config.folds!.push('average');
        const plan = detailPlan(c, { [MEA_KEY_ID]: 'Sales', [MEA_VAL_ID]: 9 }, host(source));
        if (plan.kind !== 'rows') throw Error(plan.kind);
        expect(await plan.computation(raw)).toEqual([source[1]]);
    });
});

test('a global box summarising Detail and Text includes only groups that qualified', async () => {
    const c = chart({ ...boxes.encodings, columns: [], details: [region], text: [channel] }, boxes.config);
    const plan = detailPlan(c, {}, host(orders));
    if (plan.kind !== 'groups') throw Error(plan.kind);
    const groups = await plan.load();
    const rows = (await Promise.all(groups.map(g => g.computation(raw)))).flat();
    expect(rows.map(r => r.sales).sort((a, b) => a - b)).toEqual([8, 8, 9, 12, 30]);
});

test('an ambiguous box or malformed group result never falls back to a broader row query', async () => {
    const compute = host(orders);
    const bySales = chart({ ...boxes.encodings, color: [sales] }, boxes.config);
    expect(detailPlan(bySales, { category: 'A' }, compute).kind).toBe('missing');
    expect(compute).not.toHaveBeenCalled();
    compute.mockResolvedValueOnce([{ category: 'A', region: 'East' }]);
    const plan = detailPlan(boxes, { category: 'A' }, compute);
    if (plan.kind !== 'groups') throw Error(plan.kind);
    await expect(plan.load()).rejects.toThrow('Missing key');
    expect(compute).toHaveBeenCalledTimes(1);
});

test.each(['sales', 'year', 'date'])('a %s box excludes groups without a plottable observation, even when a hidden measure qualifies', async axis => {
    const year: IViewField = { ...dim('year'), semanticType: 'quantitative' };
    const date: IViewField = { ...dim('date'), semanticType: 'temporal' };
    const cost = mea('cost');
    const c = chart({
        ...base, dimensions: [category, year, date, region], measures: [sales, cost],
        rows: [axis === 'year' ? year : axis === 'date' ? date : sales],
        details: [region], filters: [{ ...having, ...cost }],
    }, { geoms: ['boxplot'] });
    const data = [
        { category: 'A', region: 'East', year: 2020, date: '2020-01-01', sales: 8, cost: 7 },
        { category: 'A', region: 'East', year: 2020, date: '2020-01-01', sales: 8, cost: 9 },
        { category: 'A', region: 'West', year: 2021, date: '2021-01-01', sales: 21, cost: 21 },
        { category: 'A', region: 'Other', year: 2022, date: '2022-01-01', sales: 2, cost: 3 },
        { category: 'A', region: 'Null', year: null, date: null, sales: null, cost: 32 },
    ];
    const plan = detailPlan(c, { category: 'A' }, host(data));
    if (plan.kind !== 'groups') throw Error(plan.kind);
    const groups = await plan.load();
    const rows = (await Promise.all(groups.map(g => g.computation(raw)))).flat();
    expect(rows).toEqual(data.slice(0, 3));
});

describe('classic Vega paths', () => {
    const compute = host(source);
    const classic = { renderer: 'vega-lite' } as const;
    const series = { ...base, filters: [] };

    test.each(['line', 'area', 'trail', 'auto'])('%s never queries all groups for an aggregate series coordinate', geom => {
        for (const channel of ['color', 'opacity']) {
            const columns = geom === 'auto' ? [{ ...category, semanticType: 'temporal' as const }] : series.columns;
            const c = chart({ ...series, columns, [channel]: [sales] }, { geoms: [geom] }, classic);
            expect(detailPlan(c, {}, compute).kind).toBe('missing');
            expect(detailPlan(c, { category: 'A' }, compute).kind).toBe('rows');
        }
        expect(compute).not.toHaveBeenCalled();
    });

    test.each(['line', 'area', 'trail'])('%s never expands a limited raw path to unplotted rows', geom => {
        const raw = chart(series, { geoms: [geom], limit: 2, defaultAggregated: false }, classic);
        expect(detailPlan(raw, {}, compute).kind).toBe('missing');
        expect(detailPlan(raw, { category: 'A', sales: 8 }, compute).kind).toBe('rows');
        expect(detailPlan(chart(series, { ...raw.config, limit: -1 }, classic), {}, compute).kind).toBe('rows');
    });

    test('size splits lines only, and ordinary dimension series still open without a complete point key', () => {
        const sized = { ...series, size: [sales] };
        for (const geom of ['area', 'trail']) {
            expect(detailPlan(chart(sized, { geoms: [geom] }, classic), {}, compute).kind).toBe('rows');
            expect(detailPlan(chart(series, { geoms: [geom], limit: 2 }, classic), {}, compute).kind).toBe('missing');
        }
        expect(detailPlan(chart(sized, { geoms: ['line'] }, classic), {}, compute).kind).toBe('missing');
        expect(detailPlan(chart(sized, { geoms: ['line'], defaultAggregated: false }, classic), { sales: 8 }, compute).kind).toBe('rows');
    });

    test.each(['line', 'area', 'trail'])('%s uses the actual qualifying tuples without replaying the chart or crossing pairs', async geom => {
        const c = chart(boxes.encodings, { geoms: [geom] }, classic);
        const request = projectedWorkflow(c);
        const compute = host(orders);
        const path = [
            { category: 'A', region: 'East', channel: 'Web', sales_sum: 16 },
            { category: 'A', region: 'West', channel: 'Shop', sales_sum: 21 },
        ];
        const plan = detailPlan(c, { category: 'A' }, compute, { request, path });
        if (plan.kind !== 'groups') throw Error(plan.kind);
        const groups = await plan.load();
        expect(compute).not.toHaveBeenCalled();
        expect(groups).toHaveLength(2);
        expect(groups[0].label).toContain('East');
        expect(await groups[0].computation(raw)).toEqual(orders.slice(0, 2));
        expect(await groups[1].computation(raw)).toEqual(orders.slice(2, 4));
        expect(detailPlan(c, {}, compute, { request, path: [] }).kind).toBe('missing');
        expect(detailPlan(c, {}, compute, { request, path: [{ ...path[0] }, { category: 'A' }] }).kind).toBe('missing');
        expect(detailPlan(c, {}, compute, 'expired').kind).toBe('missing');
    });

    test('a limited aggregate path can combine null and ordinary keys without using the measure as a predicate', async () => {
        const c = chart({ ...series, color: [sales] }, { geoms: ['area'], limit: 2 }, classic);
        const compute = host(source);
        const request = projectedWorkflow(c);
        const plan = detailPlan(c, {}, compute, { request, path: [{ category: null }, { category: 'A' }] });
        if (plan.kind !== 'groups') throw Error(plan.kind);
        const groups = await plan.load();
        expect(groups).toHaveLength(1);
        expect(compute).not.toHaveBeenCalled();
        expect(await groups[0].computation(raw)).toEqual([...source.slice(0, 3), source[4]]);
        expect(JSON.stringify(compute.mock.calls)).not.toContain('sales_sum');
    });

    test('a raw limit can split identical projected rows. Only an exact match may open its rows', async () => {
        const c = chart(series, { geoms: ['trail'], limit: 2, defaultAggregated: false }, classic);
        const path = source.slice(0, 2);
        const request = projectedWorkflow(c);
        for (const extra of [false, true]) {
            const compute = host(extra ? [...source, { ...path[0] }] : source);
            const plan = detailPlan(c, { category: 'A' }, compute, { request, path });
            if (plan.kind !== 'groups') throw Error(plan.kind);
            const groups = await plan.load();
            expect(compute).toHaveBeenCalledTimes(1);
            expect(compute.mock.calls[0][0].limit).toBeLessThanOrEqual(3);
            expect(compute.mock.calls[0][0].workflow).toContainEqual(expect.objectContaining({ type: 'view', query: [
                expect.objectContaining({ op: 'aggregate', groupBy: ['category', 'sales'] }),
            ] }));
            if (extra) expect(groups).toHaveLength(0);
            else expect(await groups[0].computation(raw)).toEqual(path);
        }
    });

    function rawPath(path: IRow[], compute: ReturnType<typeof host>) {
        const c = chart(series, { geoms: ['area'], limit: path.length, defaultAggregated: false }, classic);
        const request: IDataQueryPayload = {
            workflow: [{ type: 'view', query: [{ op: 'raw', fields: Object.keys(path[0]) }] }], limit: path.length,
        };
        const plan = detailPlan(c, {}, compute, { request, path });
        if (plan.kind !== 'groups') throw Error(plan.kind);
        return plan.load();
    }

    test('a grouped scan may return both unplotted cross-combinations before the plotted pairs', async () => {
        const path = [{ category: 'A', sales: 1 }, { category: 'B', sales: 2 }];
        const cross = [{ category: 'A', sales: 2 }, { category: 'B', sales: 1 }];
        const compute = host([...cross, ...path]);
        const groups = await rawPath(path, compute);
        expect(groups).toHaveLength(2);
        expect(compute).toHaveBeenCalledTimes(1);
        expect(compute.mock.calls[0][0].limit).toBeLessThanOrEqual(5);
        for (const [i, group] of groups.entries()) {
            expect(await group.computation(raw)).toEqual([path[i]]);
        }
        const duplicate = host([...cross, ...path, path[1]]);
        expect(await rawPath(path, duplicate)).toEqual([]);
        expect(duplicate).toHaveBeenCalledTimes(1);
    });

    // A wide sparse path has many more possible combinations than actual observations.
    const bits = (n: number) => Object.fromEntries(Array.from({ length: 64 }, (_, i) => [i ? 'field' + i : 'count', n >> (i % 12) & 1]));
    const cross = Array.from({ length: 300 }, (_, i) => bits(100 + i));
    test.each([false, true])('large products use bounded checks and respect multiplicities (extra duplicate: %s)', async extra => {
        const path = [bits(0), bits(0), bits(4095)];
        const compute = host([...cross, ...path, ...(extra ? [path[2]] : [])]);
        const groups = await rawPath(path, compute);
        const checks = compute.mock.calls.map(([payload]) => payload);
        expect(checks.length).toBeLessThanOrEqual(5);
        expect(checks.reduce((sum, q) => sum + q.limit!, 0)).toBeLessThanOrEqual(2 + 265);
        for (const [i, check] of checks.entries()) {
            expect(check.limit).toBeLessThanOrEqual(i ? 2 : 2 + 257);
            expect(check.workflow.at(-1)).toMatchObject({ type: 'view', query: [{
                op: 'aggregate', groupBy: Object.keys(path[0]), measures: [{ field: '*', agg: 'count', asFieldKey: 'count_' }],
            }] });
            if (i) {
                const step = check.workflow[0];
                if (step.type !== 'filter') throw Error(step.type);
                expect(step.filters).toHaveLength(64);
                expect(step.filters.every(f => f.rule.type === 'one of' && f.rule.value.length === 1)).toBe(true);
            }
        }
        if (extra) expect(groups).toEqual([]);
        else {
            expect(groups).toHaveLength(2);
            expect(await groups[0].computation(raw)).toEqual(path.slice(0, 2));
            expect(await groups[1].computation(raw)).toEqual([path[2]]);
        }
    });

    test('a capped count scan may verify four outstanding tuples but no duplicate response is accepted', async () => {
        const path = [0, 1, 2, 4095].map(bits);
        const data = [...cross, ...path];
        const compute = host(data);
        expect(await rawPath(path, compute)).toHaveLength(4);
        expect(compute.mock.calls.map(([q]) => q.limit)).toEqual([path.length + 257, 2, 2, 2, 2]);

        const first = { ...path[0], count_: 1 };
        for (const reply of [[first, first], [{ ...path[1], count_: 1 }], []]) {
            const invalid = host(data);
            invalid.mockImplementationOnce(q => local(data, q.workflow, q.limit)).mockResolvedValueOnce(reply);
            expect(await rawPath(path, invalid)).toEqual([]);
            expect(invalid).toHaveBeenCalledTimes(2);
        }
    });

    test('too many unresolved projections never cause a per-row query loop or a wider lookup', async () => {
        const path = [0, 1, 2, 3, 4, 4095].map(bits);
        const compute = host([...cross, ...path]);
        expect(await rawPath(path, compute)).toEqual([]);
        expect(compute).toHaveBeenCalledTimes(1);
        expect(compute.mock.calls[0][0].limit).toBeLessThanOrEqual(path.length + 257);
    });

    test('a second count row for the same key cannot override the multiplicity check', async () => {
        const path = [{ category: 'A', sales: 1 }, { category: 'B', sales: 2 }];
        const compute = host(path);
        compute.mockResolvedValueOnce([...path.map(row => ({ ...row, count: 1 })), { ...path[0], count: 2 }]);
        expect(await rawPath(path, compute)).toEqual([]);
        expect(compute).toHaveBeenCalledTimes(1);
    });

    test.each([category, sales])('a limited raw Auto mark with Row count on $fid keeps its non-virtual field', field => {
        const count = mea(COUNT_FIELD_ID);
        const c = chart({ ...series, rows: [count], columns: [field] }, { geoms: ['auto'], limit: 10, defaultAggregated: false }, classic);
        expect(detailPlan(c, { [field.fid]: 'A', [COUNT_FIELD_ID]: 1 }, compute).kind).toBe('rows');
    });
});

test('a legacy box retains dates that its browser normalized before plotting', async () => {
    const date: IViewField = { ...dim('date'), semanticType: 'temporal' };
    const c = chart({ ...base, dimensions: [category, date], rows: [date] },
        { geoms: ['boxplot'] }, { renderer: 'vega-lite' });
    const data = [
        { category: 'A', date: '2024-02-31', sales: 17 },
        { category: 'A', date: 'invalid', sales: 18 },
        { category: 'A', date: '2024-03-01', sales: 19 },
    ];
    const plan = detailPlan(c, { category: 'A' }, host(data));
    if (plan.kind !== 'groups') throw Error(plan.kind);
    const groups = await plan.load();
    const rows = (await Promise.all(groups.map(g => g.computation(raw)))).flat();
    expect(rows).toEqual(data.filter(row => Number.isFinite(Date.parse(row.date))));
});
