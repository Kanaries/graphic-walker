import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { WorksheetModel } from '../../../../worksheet-renderer/src/types';
import type { IViewField } from '../../interfaces';
import { chart, dim, drawn, mea } from './testing';

const bin: IViewField = {
    ...dim('Bin'), semanticType: 'ordinal', computed: true,
    expression: { op: 'bin', as: 'Bin', num: 6, params: [{ type: 'field', value: 'Sales' }] },
};
const cost = mea('Cost'), total = mea('Sales'), region = dim('Region');
const data = [0, 2, 22, 23, 24, 59, 60].map((Sales, i) => ({ Sales, Cost: i + 1, Region: i % 2 ? 'A' : 'B' }));
const make = (geom: string, columns: IViewField[], rows: IViewField[], defaultAggregated = true) =>
    chart({ columns, rows, dimensions: [bin, region], measures: [cost, total] }, { geoms: [geom], defaultAggregated });
const marks = (m: WorksheetModel) => buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }).items.filter(p => p.selection);

describe.each([false, true])('binned positions, transposed = %s', transpose => {
    const config = (geom: string, aggregate = true) => make(geom, [transpose ? cost : bin], [transpose ? bin : cost], aggregate);

    test.each(['point', 'circle', 'line', 'trail', 'tick', 'text', 'area', 'rect', 'boxplot'])('%s keeps empty intervals and selections', async geom => {
        const { model, csv } = await drawn(config(geom), data);
        const axis = transpose ? model.rows : model.columns;
        expect(axis.leaves[0].kind).toBe('continuous');
        if (geom !== 'boxplot') expect(axis.leaves[0].scale!.domain).toEqual([0, geom === 'text' ? 50 : 60]);
        const positions = new Map<number, number>();
        for (const item of marks(model)) {
            const value = item.selection!.values.Bin;
            expect(item.selection!.predicates).toContainEqual({ field: 'Bin', value });
            expect(item.tooltip).toContain('Bin: ' + value.join(' – '));
            positions.set(value[0], transpose ? item.y + (item.height ?? 0) / 2 : item.x + (item.width ?? 0) / 2);
        }
        expect(positions.size).toBe(3);
        const [a, b, c] = [0, 20, 50].map(lower => positions.get(lower)!);
        expect(transpose ? a > b : a < b).toBe(true);
        expect((c - b) / (b - a)).toBeCloseTo(1.5);
        expect(csv).toEqual(['Bin,sum(Cost)\n0 – 10,3\n20 – 30,12\n50 – 60,13']);
    });

    test('raw box plots summarize only their own bin at each location', async () => {
        const { model, csv } = await drawn(config('boxplot', false), data);
        const boxes = model.panes[0].marks.filter(p => p.box);
        expect(boxes.map(m => [m.record.Bin, m.box!.median, m.box!.count])).toEqual([
            [[0, 10], 1.5, 2], [[20, 30], 4, 3], [[50, 60], 6.5, 2],
        ]);
        expect(csv[0].split('\n')).toHaveLength(data.length + 1);
    });
});

test('a bin header remains discrete even when a terminal bin shares a scale across facets and repeated views', async () => {
    const m = await drawn(make('point', [region, bin], [cost, total]), data);
    expect(m.model.panes).toHaveLength(4);
    expect(m.model.panes.map(p => p.xDomain)).toEqual(Array(4).fill([0, 60]));
    expect(m.model.columns.leaves.map(l => l.path[0].value)).toEqual(['A', 'B']);
    const header = await drawn(make('point', [bin, region], [cost]), data);
    expect(header.plan.columns[0].facets[0].display).toBe('discrete');
    expect(header.model.columns.groups.map(g => g.path[0].value)).toEqual([[0, 10], [20, 30], [50, 60]]);
});

test('a missing bin stays in the query and CSV but has no position, and a constant bin is visible', async () => {
    const spec = make('point', [bin], [cost]);
    const { model, csv } = await drawn(spec, [...data, { Sales: null, Cost: 100 }]);
    expect(marks(model)).toHaveLength(3);
    expect(csv[0]).toContain('\n,100');
    expect(model.panes[0].yDomain[1]).toBeLessThan(100);
    const single = await drawn(spec, [{ Sales: 7, Cost: 4 }]);
    expect(marks(single.model)[0].selection!.values.Bin).toEqual([7, 7]);
});

test('top bins are ranked by the aggregate before a continuous axis places them in numeric order', async () => {
    const spec = chart({ columns: [{ ...bin, sort: 'descending' }], rows: [cost], dimensions: [bin], measures: [cost, total] },
        { geoms: ['point'], limit: 2 });
    const { model, csv, sent } = await drawn(spec, data);
    expect(sent[0].workflow.at(-1)).toMatchObject({ type: 'sort', sort: 'descending', by: ['__ws_rowm0'] });
    expect(csv).toEqual(['Bin,sum(Cost)\n50 – 60,13\n20 – 30,12']);
    const points = marks(model).sort((a, b) => a.x - b.x);
    expect(points.map(p => p.selection!.values.Bin)).toEqual([[20, 30], [50, 60]]);
    expect(model.panes[0].xDomain).toEqual([20, 60]);
});

test('a binned heat map still draws the Size channel it lists in the legend', async () => {
    const spec = make('rect', [bin], [bin]);
    spec.encodings.size = [cost];
    const { model } = await drawn(spec, data);
    const cells = marks(model).sort((a, b) => a.x - b.x);
    expect(cells).toHaveLength(3);
    for (const key of ['width', 'height'] as const) {
        expect(cells[0][key]).toBeLessThan(cells[1][key]!);
        expect(cells[1][key]).toBeLessThan(cells[2][key]!);
    }
});

test('binned table cells display full numbers', async () => {
    const spec = make('text', [bin], [region]);
    spec.encodings.text = [cost];
    const { model } = await drawn(spec, [0, 22, 60].map(Sales => ({ Sales, Cost: 12345, Region: 'A' })));
    expect(marks(model).map(m => m.text)).toEqual(['12,345', '12,345', '12,345']);
});

test.each([false, true])('text in a faceted ten-bin table keeps its values, grouping and space, transposed = %s', async transpose => {
    const ten = { ...bin, expression: { ...bin.expression!, num: 10 } };
    const row = dim('Row');
    const spec = chart({
        rows: transpose ? [region, ten] : [row], columns: transpose ? [row] : [region, ten],
        dimensions: [region, ten, row], measures: [total, cost], text: [cost],
    }, { geoms: ['text'] });
    const input = ['A', 'B', 'C'].flatMap(Region => Array.from({ length: 10 }, (_, i) => ({
        Sales: i === 9 ? 100 : i * 10, Cost: 12345, Region, Row: 'All',
    })));
    const { model, csv, plan, sent } = await drawn(spec, input);
    expect(sent).toHaveLength(1);
    expect([...plan.tasks[0].groupBy].sort()).toEqual(['Bin', 'Region', 'Row']);
    expect(csv[0].split('\n')).toHaveLength(31);
    const points = marks(model);
    expect(points).toHaveLength(30);
    expect(new Set(points.map(p => p.selection!.id)).size).toBe(30);
    for (const item of points) {
        expect(item.text).toBe('12,345');
        expect(item.tooltip).toContain('sum(Cost): 12,345');
        expect(item.selection!.predicates).toContainEqual({ field: 'Bin', value: item.selection!.values.Bin });
    }
    const own = points.filter(p => p.selection!.values.Region === 'B');
    const locations = own.map(p => transpose ? p.y : p.x).sort((a, b) => a - b);
    for (let i = 1; i < locations.length; i++) expect(locations[i] - locations[i - 1]).toBeGreaterThan(transpose ? 12 : 40);
});
