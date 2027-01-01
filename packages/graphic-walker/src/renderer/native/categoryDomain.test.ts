import { withChannelScales } from '../../../../worksheet-renderer/src/channels';
import { resultTables, tableToCSV } from '../../../../worksheet-renderer/src/export';
import { buildModel } from '../../../../worksheet-renderer/src/model';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { AxisLayout } from '../../../../worksheet-renderer/src/types';
import type { IChannelScales, IChart, IRow } from '../../interfaces';
import { chartChannelScales } from './channelScales';
import { chart, dim, drawn, mea } from './testing';

const city = dim('City'), region = dim('Region'), sales = mea('Sales'), cost = mea('Cost');
const sorted = { ...city, sort: 'descending' as const };
const fields = { dimensions: [region, city], measures: [sales, cost] };
const data = [
    { Region: 'East', City: 'A', Sales: 10, Cost: 1 },
    { Region: 'East', City: 'A', Sales: 8, Cost: 2 },
    { Region: 'East', City: 'B', Sales: 4, Cost: 5 },
    { Region: 'West', City: 'A', Sales: 2, Cost: 4 },
    { Region: 'West', City: 'C', Sales: 30, Cost: 3 },
];

const members = (axis: AxisLayout) => axis.leaves.map(leaf => leaf.path.at(-1)!.value);
async function render(c: IChart, scales: IChannelScales, rows: IRow[] = data) {
    const original = await drawn(c, rows);
    const plan = withChannelScales(original.plan, original.results, chartChannelScales(c, scales, 'light'));
    const model = buildModel(plan, original.results);
    const items = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items;
    expect(plan.tasks).toBe(original.plan.tasks);
    expect(resultTables(plan, original.results).map(tableToCSV)).toEqual(original.csv);
    return { original, model, marks: items.filter(p => p.selection) };
}

for (const axis of ['column', 'row'] as const) {
    const horizontal = axis === 'column';
    test.each(['bar', 'point', 'line'])('%s on ' + axis + ' applies a host domain after the sorted query limit', async geom => {
        const shelves = horizontal ? { columns: [sorted], rows: [sales] } : { rows: [sorted], columns: [sales] };
        const c = chart({ ...fields, ...shelves }, { geoms: [geom], limit: 2 });
        const scale = jest.fn(() => ({ domain: ['A', 'B', 'A', 'Gap'] }));
        const { original, model, marks } = await render(c, { [axis]: scale });
        expect(original.sent.find(request => request.limit === 2)?.workflow.at(-1)).toMatchObject({ type: 'sort', sort: 'descending' });
        expect(original.marks.map(record => record.City)).toEqual(['C', 'A']);
        expect(scale).toHaveBeenCalledWith({ theme: 'light', semanticType: 'nominal', values: ['C', 'A'] });
        const layout = horizontal ? model.columns : model.rows;
        expect(members(layout)).toEqual(['A', 'B', 'Gap', 'C']);
        expect(model.plan.spec.order).toEqual(original.plan.spec.order);
        expect(marks).toHaveLength(2);
        for (const mark of marks) {
            const value = mark.selection!.values.City;
            const slot = layout.leaves[value === 'A' ? 0 : 3];
            const centre = horizontal ? mark.x + (mark.width ?? 0) / 2 - model.frame.left : mark.y + (mark.height ?? 0) / 2 - model.frame.top;
            expect(centre).toBeCloseTo(slot.offset + slot.size / 2);
            expect(mark.selection!.predicates).toEqual([{ field: 'City', value: slot.path[0].value }]);
        }
    });

    test(axis + ' repeats reserve slots in each observed parent without adding records or parent headers', async () => {
        const categories = [region, sorted], values = [sales, cost];
        const shelves = horizontal ? { columns: categories, rows: values } : { rows: categories, columns: values };
        const c = chart({ ...fields, ...shelves }, { geoms: ['circle'] });
        const { model, marks } = await render(c, { [axis]: { domain: ['B', 'Gap', 'C', 'A', 'B'] } });
        const layout = horizontal ? model.columns : model.rows;
        expect(layout.groups.map(group => group.path[0].value)).toEqual(['East', 'West']);
        expect(members(layout)).toEqual(['B', 'Gap', 'C', 'A', 'B', 'Gap', 'C', 'A']);
        expect(model.panes).toHaveLength(4);
        expect(marks).toHaveLength(8);
        for (const { selection } of marks) {
            const path = horizontal ? selection!.columnPath : selection!.rowPath;
            expect(path.map(part => part.value)).toEqual([selection!.values.Region, selection!.values.City]);
        }
    });
}

test('a heatmap reserves both axes independently, keeps unlisted members and leaves missing intersections blank', async () => {
    const c = chart({ ...fields, columns: [city], rows: [region], color: [sales] }, { geoms: ['rect'] });
    const { model, marks } = await render(c, { column: { domain: ['C', 'Gap', 'A'] }, row: { domain: ['West', 'North'] } });
    expect(members(model.rows)).toEqual(['West', 'North', 'East']);
    expect(members(model.columns)).toEqual(['C', 'Gap', 'A', 'B']);
    expect(marks).toHaveLength(4);
    for (const { selection, x, y, width, height } of marks) {
        const { Region, City } = selection!.values;
        expect(x + width! / 2).toBeCloseTo(model.frame.left + (members(model.columns).indexOf(City) + .5) * model.columns.leaves[0].size);
        expect(y + height! / 2).toBeCloseTo(model.frame.top + (members(model.rows).indexOf(Region) + .5) * model.rows.leaves[0].size);
    }
});

test('empty domains, omitted members and saved order lists do not create phantom observations', async () => {
    const c = chart({ ...fields, columns: [sorted], rows: [sales] }, { geoms: ['bar'] });
    const { model, original } = await render(c, { column: { domain: [] } });
    expect(members(model.columns)).toEqual(['C', 'A', 'B']);
    const listed = await render(c, { column: { domain: ['B', 'Gap'] } });
    expect(members(listed.model.columns)).toEqual(['B', 'Gap', 'C', 'A']);
    const { plan, results } = original;
    const id = plan.columns[0].position!.id;
    const order = { [id]: ['B', 'Gap'] };
    const custom = buildModel({ ...plan, rankings: [], spec: { ...plan.spec, order } }, results);
    expect(members(custom.columns)).toEqual(['B', 'A', 'C']);
    const empty = await render(c, { column: { domain: ['A', 'B'] } }, []);
    expect(empty.model.panes).toHaveLength(0);
    expect(empty.marks).toHaveLength(0);
});

test('raw tied values, the number 1, string "1" and null keep distinct keys and source predicates', async () => {
    const c = chart({ ...fields, columns: [city], rows: [sales] }, { geoms: ['point'], defaultAggregated: false });
    const rows = [1, '1', '1', null].map((City, Sales) => ({ City, Sales }));
    const { model, marks } = await render(c, { column: { domain: ['1', 'Gap', '1'] } }, rows);
    expect(members(model.columns).slice(0, 2)).toEqual(['1', 'Gap']);
    expect(new Set(members(model.columns))).toEqual(new Set(['1', 'Gap', 1, null]));
    expect(marks).toHaveLength(4);
    for (const { selection } of marks) expect(selection!.columnPath[0].value).toEqual(selection!.values.City);
});

test('a large parent and category product keeps every real member in host order and reports skipped gaps', async () => {
    const c = chart({ ...fields, columns: [region, city], rows: [sales] }, { geoms: ['bar'] });
    const data = Array.from({ length: 512 }, (_, group) => ['A', 'B', 'C'].map(City => ({ Region: String(group), City, Sales: 1 }))).flat();
    const domain = ['B', 'A', 'B', ...Array.from({ length: 510 }, (_, i) => 'Gap' + i)];
    const { model, marks } = await render(c, { column: { domain } }, data);
    expect(model.warnings).toEqual([{
        code: 'axis-slots-omitted', reason: 'domain-size', axis: 'x', label: 'City', field: 'City', count: 512 * 510,
    }]);
    expect(marks).toHaveLength(data.length);
    expect(members(model.columns)).toEqual(Array(512).fill(['B', 'A', 'C']).flat());
});

test.each(['quantitative', 'temporal'] as const)('faceted pies keep %s interval endpoints out of the member list', async semanticType => {
    const value = { ...city, semanticType };
    const c = chart({ ...fields, dimensions: [value, region], columns: [value], color: [region], theta: [sales] }, { geoms: ['arc'] }, { pieFacets: true });
    const first = semanticType === 'temporal' ? Date.UTC(2020, 4, 1) : 34;
    const second = first + (semanticType === 'temporal' ? 86_400_000 : 2);
    const rows = data.map((d, i) => ({ ...d, City: i < 3 ? first : second }));
    const scale = jest.fn(() => ({ domain: [first - 1, second + 1] as [number, number] }));
    const { model, marks } = await render(c, { column: scale }, rows);
    expect(scale).toHaveBeenCalledWith(expect.objectContaining({ semanticType }));
    expect(members(model.columns)).toEqual([first, second]);
    expect(marks).toHaveLength(2);
    const reordered = await render(c, { column: { domain: [second, first - 1] } }, rows);
    expect(members(reordered.model.columns)).toEqual([second, first]);
});

test('a custom computation returning BigInt keeps typed members, selections and exported values', async () => {
    const c = chart({ ...fields, columns: [city], rows: [sales] }, { geoms: ['point'], defaultAggregated: false });
    const high = BigInt('9007199254740993');
    const values = [high, String(high), BigInt('9007199254740992')];
    const rows = values.map((City, Sales) => ({ City, Sales: Sales + 1 }));
    const original = await drawn(c, [], async () => rows);
    const scales: IChannelScales = { column: ({ values }) => ({ domain: [...new Set(values)].reverse() }) };
    const plan = withChannelScales(original.plan, original.results, chartChannelScales(c, scales, 'light'));
    const model = buildModel(plan, original.results);
    const items = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items;
    expect(members(model.columns)).toEqual([...values].reverse());
    expect(items.flatMap(i => i.selection ? [i.selection.values.City] : [])).toEqual(values);
    expect(resultTables(plan, original.results).map(tableToCSV)).toEqual(original.csv);
    expect(original.csv[0]).toContain(String(high));
});

test('the final plot size determines which exports are affected by added empty slots', async () => {
    const c = chart({ ...fields, rows: [region, city], columns: [sales] }, { geoms: ['bar'] });
    const rows = Array.from({ length: 100 }, (_, i) => ({ City: 'A', Region: 'Region ' + i, Sales: i + 1 }));
    const domain = ['A', ...Array.from({ length: 49 }, (_, i) => 'Gap ' + i)];
    const { model, marks, original } = await render(c, { row: { domain } }, rows);
    expect(model.rows.leaves).toHaveLength(5000);
    expect(marks).toHaveLength(100);
    const warning = { code: 'axis-slots-export', axis: 'y', field: 'City', label: 'City', count: 4900 };
    expect(model.warnings).toEqual([{ ...warning, reason: 'png' }]);
    const target = { width: 1000, height: 400 };
    const { plan } = model;
    const stretched = buildModel({ ...plan, spec: { ...plan.spec, stretch: 'both' } }, original.results, target);
    expect(stretched.warnings).toEqual([{ ...warning, reason: 'png-svg' }]);
    const fitted = buildModel({ ...plan, spec: { ...plan.spec, fit: 'both' } }, original.results, target);
    expect(fitted.warnings).toBeUndefined();
    expect(fitted.rows.leaves).toHaveLength(5000);
    expect(fitted.height).toBeCloseTo(400);
    const vectorOnly = buildModel({ ...plan, spec: { ...plan.spec, fit: 'both' } }, original.results, { width: 4000, height: 26_000 });
    expect(vectorOnly.warnings).toEqual([{ ...warning, reason: 'svg' }]);
});

test.each(['column', 'row'] as const)('an undrilled computed date on %s does not add interval bounds as members', async axis => {
    const date = { ...city, semanticType: 'temporal' as const, computed: true };
    const shelves = axis === 'column' ? { columns: [date], rows: [sales] } : { columns: [sales], rows: [date] };
    const c = chart({ ...fields, dimensions: [date, region], ...shelves }, { geoms: ['bar'] });
    const first = Date.UTC(2024, 5, 1), second = Date.UTC(2024, 5, 2);
    const rows = data.map((d, i) => ({ ...d, City: i < 3 ? first : second }));
    const scale = jest.fn(() => ({ domain: [first - 1, second + 1] as [number, number] }));
    const { model, marks } = await render(c, { [axis]: scale }, rows);
    expect(scale).toHaveBeenCalledWith(expect.objectContaining({ semanticType: 'temporal' }));
    expect(members(axis === 'column' ? model.columns : model.rows)).toEqual([first, second]);
    expect(marks).toHaveLength(2);
});

for (const axis of ['column', 'row'] as const) {
    test.each(['bar', 'line', 'arc'])('%s on ' + axis + ' orders every member inside a host interval', async geom => {
        const pie = geom === 'arc';
        const field = pie ? { ...city, semanticType: 'quantitative' as const }
            : { ...city, computed: true, semanticType: 'temporal' as const };
        const opposite = pie ? [] : [sales];
        const shelves = axis === 'column' ? { columns: [field], rows: opposite } : { rows: [field], columns: opposite };
        const c = chart({ ...fields, dimensions: [field, region], ...shelves, theta: pie ? [sales] : [] }, { geoms: [geom] }, { pieFacets: pie });
        const domain = [1, 2, 3].map(day => pie ? day : Date.UTC(2024, 5, day));
        const rows = [2, 0, 1].map(i => ({ ...data[i], City: domain[i] }));
        for (const descending of [false, true]) {
            const scale = ({ values }: { values: number[] }) => {
                const ends = [Math.min(...values), Math.max(...values)];
                return { domain: (descending ? ends.reverse() : ends) as [number, number] };
            };
            const { model, marks } = await render(c, { [axis]: scale }, rows);
            expect(members(axis === 'column' ? model.columns : model.rows)).toEqual(descending ? [...domain].reverse() : domain);
            expect(marks).toHaveLength(3);
        }
    });
}

test.each(['bar', 'arc'])('a host interval controls %s display order after sorting and limiting the query', async geom => {
    const pie = geom === 'arc';
    const field = pie ? { ...sorted, semanticType: 'quantitative' as const }
        : { ...sorted, computed: true, semanticType: 'temporal' as const };
    const c = chart({ ...fields, dimensions: [field], columns: [field], rows: pie ? [] : [sales], theta: pie ? [sales] : [] },
        { geoms: [geom], limit: 3 }, { pieFacets: pie });
    const days = [1, 2, 3, 4].map(day => pie ? day : Date.UTC(2024, 5, day));
    const rows = days.map((City, i) => ({ City, Sales: 4 - i }));
    const { original, model } = await render(c, { column: { domain: [days[2], days[0]] } }, rows);
    expect(original.sent.find(request => request.limit === 3)?.workflow.at(-1)).toMatchObject({ type: 'sort', sort: 'descending' });
    expect(original.marks.map(record => record.City)).toEqual(days.slice(0, 3));
    expect(members(model.columns)).toEqual(days.slice(0, 3).reverse());
});

test.each(['bar', 'arc'])('temporal headers on %s follow time rather than the spelling of a date', async geom => {
    const pie = geom === 'arc';
    const date = { ...city, semanticType: 'temporal' as const, computed: !pie };
    const c = chart({ ...fields, dimensions: [date], columns: [date], rows: pie ? [] : [sales], theta: pie ? [sales] : [] },
        { geoms: [geom] }, { pieFacets: pie });
    const dates = ['Dec 01 2023', 'Jan 01 2024', 'Feb 01 2024'];
    const rows = dates.map((City, i) => ({ City, Sales: i + 1 }));
    for (const descending of [true, false]) {
        const domain = ['2023-12-01', '2024-02-01'];
        const { model, marks } = await render(c, { column: { domain: descending ? domain.reverse() : domain } }, rows);
        expect(members(model.columns)).toEqual(descending ? [...dates].reverse() : dates);
        expect(marks).toHaveLength(3);
    }
});
