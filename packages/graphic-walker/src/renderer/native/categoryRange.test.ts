import { withChannelScales } from '../../../../worksheet-renderer/src/channels';
import { resultTables, tableToCSV } from '../../../../worksheet-renderer/src/export';
import { leafRange } from '../../../../worksheet-renderer/src/layout';
import { axesAt } from '../../../../worksheet-renderer/src/zoom';
import { buildModel } from '../../../../worksheet-renderer/src/model';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { IChannelScales, IChart, IRow } from '../../interfaces';
import { chartChannelScales } from './channelScales';
import { chart, dim, drawn, mea } from './testing';

const city = dim('City'), parent = dim('Parent'), region = dim('Region'), sales = mea('Sales'), cost = mea('Cost');
const fields = { dimensions: [city, parent, region], measures: [sales, cost] };
const data = [
    { Region: 'North', Parent: 'East', City: 'A', Sales: 10, Cost: 20 },
    { Region: 'North', Parent: 'East', City: 'B', Sales: 15, Cost: 9 },
    { Region: 'South', Parent: 'West', City: 'A', Sales: 35, Cost: 10 },
    { Region: 'South', Parent: 'West', City: 'C', Sales: 5, Cost: 12 },
];

async function render(c: IChart, host?: IChannelScales, rows: IRow[] = data) {
    const original = await drawn(c, rows);
    const plan = withChannelScales(original.plan, original.results, chartChannelScales(c, host, 'light'));
    const layout = (size?: number) => {
        const mode = size ? { fit: 'both' as const } : { stretch: 'both' as const };
        const model = buildModel({ ...plan, spec: { ...plan.spec, ...mode } }, original.results, { width: size ?? 480, height: size ?? 360 });
        const scene = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
        return { model, marks: scene.items.filter(p => p.selection) };
    };
    expect(plan.tasks).toBe(original.plan.tasks);
    expect(resultTables(plan, original.results).map(tableToCSV)).toEqual(original.csv);
    return layout;
}

for (const axis of ['column', 'row'] as const) {
    const x = axis === 'column';
    const shelves = x ? { columns: [city], rows: [sales] } : { rows: [city], columns: [sales] };
    const domain = ['B', 'Gap', 'A', 'C', 'B'];
    test.each(['bar', 'point', 'line', 'rect'])('%s on ' + axis + ' places ordered bands inside both forward and reversed ranges', async geom => {
        const c = chart({ ...fields, ...shelves }, { geoms: [geom] });
        for (const sign of [1, -1]) {
            const range = sign === 1 ? [10, 110] : [110, 10];
            const layout = await render(c, { [axis]: () => ({ domain, range }) });
            for (const size of [undefined, 500]) {
                const { model, marks } = layout(size);
                const bands = x ? model.columns : model.rows;
                expect(marks).toHaveLength(3);
                expect(bands.leaves.map(l => l.path[0].value)).toEqual(sign === 1 ? domain.slice(0, 4) : domain.slice(0, 4).reverse());
                for (const mark of marks) {
                    const { City } = mark.selection!.values;
                    const pos = x ? mark.x + (mark.width ?? 0) / 2 - model.frame.left : mark.y + (mark.height ?? 0) / 2 - model.frame.top;
                    expect(pos).toBeCloseTo(range[0] + sign * (domain.indexOf(City) + .5) * 25);
                    const [first, end] = leafRange(bands, pos, pos + .01);
                    expect(end).toBe(first + 1);
                    expect(bands.leaves[first].path[0].value).toBe(City);
                    expect(mark.selection!.predicates).toEqual([{ field: 'City', value: City }]);
                }
            }
        }
    });

    test(axis + ' saved endpoints work alone or override the host on their own side, resolving an open end after resize', async () => {
        const c = chart({ ...fields, ...shelves }, { geoms: ['circle'] }, { scale: { [axis]: { rangeMin: 18 } } });
        for (const options of [undefined, { range: [0, 108] }]) {
            const layout = await render(c, options && { [axis]: options });
            for (const size of [320, 600]) {
                const { model } = layout(size);
                const bands = x ? model.columns : model.rows;
                expect(bands.leaves[0].offset).toBe(18);
                expect(bands.leaves[0].size).toBeCloseTo(((options?.range[1] ?? bands.groups[0].size) - 18) / 3);
            }
        }
    });

    test(axis + ' range is local to each nested parent and repeated measure on a sparse chart', async () => {
        const categories = [region, parent, { ...city, sort: 'descending' as const }], values = [sales, cost];
        const axes = x ? { columns: categories, rows: values } : { rows: categories, columns: values };
        const c = chart({ ...fields, ...axes }, { geoms: ['point'] }, { resolve: { x: true, y: true } });
        const layout = await render(c, { [axis]: { domain, range: [250, 10] } });
        const { model, marks } = layout();
        const bands = x ? model.columns : model.rows;
        expect(marks).toHaveLength(8);
        expect(bands.groups).toHaveLength(2);
        expect(bands.groups[1].offset).toBeGreaterThanOrEqual(250);
        for (const mark of marks) {
            const { City, Region, Parent } = mark.selection!.values;
            const pane = model.paneIndex.get(mark.selection!.paneId)!;
            const group = x ? pane.column : pane.row;
            expect(group.path.map(p => p.value)).toEqual([Region, Parent]);
            const pos = (x ? mark.x - model.frame.left : mark.y - model.frame.top) - group.offset;
            expect(pos).toBeCloseTo(250 - (domain.indexOf(City) + .5) * 60);
        }
    });
}

test('a sparse heatmap maps both reversed scales to the right cells and leaves empty slots unselectable', async () => {
    const c = chart({ ...fields, rows: [parent], columns: [city], color: [sales] }, { geoms: ['rect'] });
    const layout = await render(c, {
        row: { domain: ['East', 'Empty', 'West'], range: [128, 8] },
        column: { domain: ['C', 'B', 'Gap', 'A'], range: [164, 4] },
    });
    const { model, marks } = layout();
    expect(marks).toHaveLength(4);
    for (const mark of marks) {
        const { Parent, City } = mark.selection!.values;
        expect(mark.x + mark.width! / 2 - model.frame.left).toBeCloseTo(24 + ['A', 'Gap', 'B', 'C'].indexOf(City) * 40);
        expect(mark.y + mark.height! / 2 - model.frame.top).toBeCloseTo(Parent === 'West' ? 28 : 108);
        expect(mark.selection!.rowPath[0].value).toBe(Parent);
        expect(mark.selection!.columnPath[0].value).toBe(City);
    }
});

test('negative output coordinates are translated together, and unusable extents leave every real category visible', async () => {
    const c = chart({ ...fields, columns: [city], rows: [sales] }, { geoms: ['bar'] });
    const negative = await render(c, { column: { range: [-20, 130] } });
    expect(negative().model.columns.leaves.map(l => l.offset)).toEqual([0, 50, 100]);
    for (const range of [[45, 45], [0, 1e12]] as [number, number][]) {
        const { model, marks } = (await render(c, { column: { range } }))();
        expect(marks).toHaveLength(3);
        expect(model.width).toBeLessThan(64_000);
        expect(model.columns.leaves.map(l => l.offset)).toEqual([0, 40, 80]);
        expect(model.warnings).toContainEqual(expect.objectContaining({ code: 'axis-range-fallback', field: 'City' }));
    }
});

test('subpixel category bands still carry the original heatmap selections along both directions', async () => {
    const c = chart({ ...fields, columns: [city], rows: [parent], color: [sales] }, { geoms: ['rect'] });
    const layout = await render(c, { column: { range: [0, 1] }, row: { range: [1, 0] } });
    const { marks } = layout();
    expect(marks).toHaveLength(data.length);
    for (const mark of marks) {
        expect(mark.width).toBeGreaterThan(0);
        expect(mark.width).toBeLessThanOrEqual(1 / 3);
        expect(mark.height).toBeGreaterThan(0);
        expect(mark.height).toBeLessThanOrEqual(.5);
    }
});

test('compact auto ranges have no empty trailing scroll region, and fitted charts keep their plot area', async () => {
    const c = chart({ ...fields, columns: [city], rows: [sales] }, { geoms: ['circle'] });
    const domain = Array.from({ length: 1000 }, (_, i) => 'slot' + i);
    const layout = await render(c, { column: { domain, range: [10, 330] } });
    expect(layout().model.columns.size).toBe(330);
    expect(layout(600).model.columns.size).toBeGreaterThan(500);
});

for (const axis of ['column', 'row'] as const) {
    const x = axis === 'column';
    const shelves = x ? { columns: [region, city], rows: [sales] } : { rows: [region, city], columns: [sales] };
    const category = x ? 'columns' : 'rows';
    const coord = x ? 'x' : 'y';
    const header = x ? 'columnHeader' : 'rowHeader';
    const c = chart({ ...fields, ...shelves }, { geoms: ['point'] }, { resolve: { x: true, y: true } });

    test(axis + ' leading and trailing margins zoom the correct independent pane while axis gaps stay inert', async () => {
        const { model } = (await render(c, { [axis]: { range: [100, 50] } }))(640);
        const bands = model[category];
        const viewport = { x: 0, y: 0, width: model.width, height: model.height };
        const { body } = buildScene(model, viewport);
        const at = (i: number) => axesAt(model, body, viewport, body.x0 + (x ? i : 100), body.y0 + (x ? 100 : i));
        expect(bands.gap).toBeGreaterThan(0);
        for (const group of bands.groups) {
            const slot = at(group.offset + 70);
            expect(slot[x ? 'y' : 'x']?.leaf.scale?.key).toBeDefined();
            expect(at(group.offset + 15)).toEqual(slot);
            expect(at(group.offset + group.size - 5)).toEqual(slot);
        }
        expect(at(bands.groups[1].offset - 2)).toEqual({});
    });

    test(axis + ' headers, member positions and pane dividers use their respective bounds', async () => {
        const { model } = (await render(c, { [axis]: { range: [50, 200] } }))(640);
        const { items, body } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
        const bands = model[category], origin = x ? body.x0 : body.y0;
        const divider = origin + bands.groups[1].offset;
        const dividers = items.filter(i => i.layer === header && i.kind === 'rect' && (x ? i.width === 1 : i.height === 1));
        expect(dividers.map(i => i[coord])).toEqual([divider]);
        expect(items.some(i => i.layer === 'body' && i.kind === 'rect' && i[coord] === divider)).toBe(true);
        const titles = items.filter(i => i.layer === header && i.tooltip?.startsWith('Region:'));
        expect(titles).toHaveLength(2);
        titles.forEach((title, index) => expect(title[coord]).toBeCloseTo(origin + bands.groups[index].offset + (x ? bands.groups[index].size / 2 : 16)));
    });

    test(axis + ' keeps the pane grid, facet header and local ticks when only a leading margin is in view', async () => {
        const { model } = (await render(c, { [axis]: { range: [800, 1600] } }))();
        for (const group of model[category].groups) {
            const viewport = { x: 0, y: 0, width: 420, height: 290, [coord]: group.offset };
            const scene = buildScene(model, viewport);
            expect(scene.visiblePanes).toBe(1);
            expect(scene.items.some(i => i.selection)).toBe(false);
            expect(scene.items.some(i => i.layer === header && i.tooltip === 'Region: ' + group.path[0].value)).toBe(true);
            expect(scene.items.some(i => i.layer === 'body' && i.under && (x ? i.height === 1 : i.width === 1))).toBe(true);
            expect(scene.items.some(i => i.layer === (x ? 'rowHeader' : 'xAxis') && i.kind === 'text' && i.fontSize === 10 && !i.tooltip)).toBe(true);
        }
    });
}

test('oversized band ranges retain natural label rotation', async () => {
    const c = chart({ ...fields, columns: [city], rows: [sales] }, { geoms: ['point'] });
    const rows = data.map(row => ({ ...row, City: 'Full category ' + row.City }));
    const { model } = (await render(c, { column: { range: [0, 1e12] } }, rows))();
    expect(model.frame.rotateColumnLabels).toBe(true);
});

for (const axis of ['column', 'row'] as const) {
    test.each(['host', 'saved'])('%s output endpoints position computed dates on ' + axis + ' except on pie facets', async source => {
        const date = { ...city, semanticType: 'temporal' as const, computed: true };
        const days = [1, 2, 3].map(day => Date.UTC(2024, 5, day));
        const rows = days.map((City, i) => ({ ...data[i], City }));
        for (const pie of [false, true]) {
            const other = pie ? [] : [sales];
            const shelves = axis === 'column' ? { columns: [date], rows: other } : { rows: [date], columns: other };
            const c = chart({ ...fields, dimensions: [date, region], ...shelves, theta: pie ? [sales] : [] }, { geoms: [pie ? 'arc' : 'bar'] },
                { pieFacets: pie, ...(source === 'saved' && { scale: { [axis]: { rangeMin: 260, rangeMax: 20 } } }) });
            const host = { [axis]: { domain: [days[0], days[2]], ...(source === 'host' && { range: [260, 20] }) } };
            const layout = await render(c, host, rows);
            for (const size of [undefined, 540]) {
                const { model, marks } = layout(size);
                const bands = axis === 'column' ? model.columns : model.rows;
                expect(bands.leaves.map(l => l.path[0].value)).toEqual(pie ? days : [...days].reverse());
                if (pie) expect(bands.groups[0].bandRange).toBeUndefined();
                else expect(bands.leaves.map(l => l.size)).toEqual([80, 80, 80]);
                expect(marks).toHaveLength(3);
            }
        }
    });
}
