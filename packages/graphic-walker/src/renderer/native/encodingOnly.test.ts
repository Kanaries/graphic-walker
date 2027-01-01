import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { MEA_VAL_ID } from '../../constants';
import { chartToWorksheet } from './adapter';
import { chart, dim, drawn, mea } from './testing';

const data = [
    { Region: 'East', Sales: 25, Cost: 1 },
    { Region: 'West', Sales: 25, Cost: 2 },
    { Region: 'East', Sales: 25, Cost: 1 },
];

const body = ({ model }: Awaited<ReturnType<typeof drawn>>) =>
    buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter(item => item.selection);

test('text alone draws and exports the aggregate, or one line for each source record including duplicates', async () => {
    const text = { text: [mea('Sales')] };
    const total = await drawn(chart(text, { geoms: ['text'] }), data);
    expect(total.csv).toEqual(['sum(Sales)\n75']);
    expect(body(total)).toMatchObject([{ text: '75', tooltip: 'sum(Sales): 75', selection: { predicates: [] } }]);

    const raw = await drawn(chart(text, { geoms: ['text'], defaultAggregated: false }), data);
    expect(raw.csv).toEqual(['Sales\n25\n25\n25']);
    const labels = body(raw);
    expect(labels.map(label => label.text)).toEqual(['25', '25', '25']);
    expect(new Set(labels.map(label => label.y)).size).toBe(3);
    expect(labels.every(label => label.selection!.rowPath.length === 0)).toBe(true);
});

test.each(['auto', 'bar', 'area', 'tick', 'point', 'circle', 'rect', 'line', 'trail', 'text'])('%s keeps the visible fields without a position', async geom => {
    const channels = { color: [dim('Region')], size: [mea('Sales')], ...(geom === 'text' && { text: [mea('Cost')] }) };
    for (const defaultAggregated of [true, false]) {
        const result = await drawn(chart(channels, { geoms: [geom], defaultAggregated }), data);
        const items = body(result);
        if (geom === 'auto') expect(result.plan.spec.mark).toBe(defaultAggregated ? 'bar' : 'tick');
        expect(items).toHaveLength(defaultAggregated ? 2 : 3);
        expect(items[0].tooltip).toContain(defaultAggregated ? 'sum(Sales): 50' : 'Sales: 25');
        expect(items[0].selection?.predicates).toContainEqual({ field: 'Region', value: 'East' });
        expect(items.at(-1)?.tooltip).toContain('Region: West');
        expect(result.csv[0].split('\n')).toHaveLength(items.length + 1);
        if (geom === 'point' && defaultAggregated) {
            expect(items[0].size).toBeGreaterThan(items[1].size!);
            expect(items[0].stroke).not.toBe(items[1].stroke);
        }
    }
});

test('a single visible field is sufficient for size, color, opacity, shape, detail or angle', async () => {
    for (const channel of ['size', 'color', 'opacity', 'shape', 'details']) {
        const result = await drawn(chart({ [channel]: [dim('Region')] }, { geoms: ['point'] }), data);
        expect(body(result)).toHaveLength(2);
        expect(result.csv).toEqual(['Region\nEast\nWest']);
    }
    for (const channel of ['size', 'color', 'opacity']) {
        const result = await drawn(chart({ [channel]: [mea('Sales')] }, { geoms: ['point'] }), data);
        expect(body(result)).toMatchObject([{ kind: 'symbol', tooltip: 'sum(Sales): 75' }]);
        expect(result.csv).toEqual(['sum(Sales)\n75']);
    }
    const pie = await drawn(chart({ theta: [mea('Sales')] }, { geoms: ['arc'] }), data);
    expect(body(pie)).toMatchObject([{ kind: 'shape', tooltip: expect.stringContaining('sum(Sales): 75') }]);
});

test('radius alone queries the measure and draws a disc or contiguous rings, with the values in the export', async () => {
    const channels = { radius: [mea('Cost')] };
    const total = await drawn(chart(channels, { geoms: ['arc'] }), data);
    expect(total.csv).toEqual(['sum(Cost)\n4']);
    expect(body(total)).toMatchObject([{ kind: 'shape', tooltip: 'sum(Cost): 4' }]);

    const raw = await drawn(chart(channels, { geoms: ['arc'], defaultAggregated: false }), data);
    expect(raw.csv).toEqual(['Cost\n1\n2\n1']);
    expect(raw.model.panes[0].marks.map(m => [m.start, m.end])).toEqual([[0, .25], [.25, .75], [.75, 1]]);
    expect(body(raw).map(m => m.path!.match(/A/g)?.length)).toEqual([2, 4, 4]);
    expect(body(raw)[1].selection?.predicates).toEqual([{ field: 'Cost', value: 2 }]);
});

test('only inactive shelves leave the canvas blank, while active unsupported input explains the problem', () => {
    expect(chartToWorksheet(chart({ text: [mea('Sales')], theta: [mea('Sales')], radius: [mea('Cost')] }, { geoms: ['point'] })).empty).toBe(true);
    expect(chartToWorksheet(chart({ details: [dim('Region')] }, { geoms: ['text'] })).empty).toBe(true);
    expect(chartToWorksheet(chart({ text: [mea('Sales')] }, { geoms: ['auto'] })).empty).toBe(true);
    expect(chartToWorksheet(chart({ size: [mea(MEA_VAL_ID)] }, { geoms: ['point'] })).error).toMatch(/Measure values/);
    expect(chartToWorksheet(chart({ radius: [mea(MEA_VAL_ID)] }, { geoms: ['point'] })).empty).toBe(true);
});

test('a lone measure on Shape draws a symbol with its aggregate and one CSV column', async () => {
    const result = await drawn(chart({ shape: [mea('Sales')] }, { geoms: ['point'] }), data);
    expect(result.model.channels.shape?.members).toEqual([75]);
    expect(body(result)).toHaveLength(1);
    expect(body(result)[0].tooltip).toContain('sum(Sales): 75');
    expect(result.csv).toEqual(['sum(Sales)\n75']);
});

const costDimension = { ...dim('Cost'), semanticType: 'quantitative' as const };
const sortedRegion = { ...dim('Region'), sort: 'descending' as const };

test.each([true, false])('an unpositioned quantitative dimension retains its grouping, aggregated = %s', async defaultAggregated => {
    const c = chart({ theta: [costDimension], color: [dim('Region')] }, { geoms: ['arc'], defaultAggregated });
    const { plan, sent, csv } = await drawn(c, data);
    expect(sent).toHaveLength(1);
    expect(plan.tasks[0].measures).toEqual([]);
    expect(plan.tasks[0].groupBy).toEqual(['Cost', 'Region']);
    expect(csv).toEqual([defaultAggregated ? 'Cost,Region\n1,East\n2,West' : 'Cost,Region\n1,East\n2,West\n1,East']);
});

test.each([true, false])('a sorted facet never requests the sum of a quantitative angle dimension, aggregated = %s', async defaultAggregated => {
    const c = chart({ rows: [sortedRegion], theta: [costDimension] }, { geoms: ['arc'], defaultAggregated }, { pieFacets: true });
    const { plan, sent, marks } = await drawn(c, data);
    expect(plan.rankings).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(plan.tasks[0].measures).toEqual([]);
    expect(marks).toHaveLength(defaultAggregated ? 2 : 3);
});

test('a sorted facet uses the actual measure when the angle is a quantitative dimension', async () => {
    const c = chart({ rows: [sortedRegion], theta: [costDimension], color: [mea('Sales')] }, { geoms: ['arc'] }, { pieFacets: true });
    const { plan, model } = await drawn(c, data);
    expect(plan.rankings.map(r => [r.by.field, r.by.aggregate])).toEqual([['Sales', 'sum']]);
    expect(model.rows.leaves.map(leaf => leaf.path[0].value)).toEqual(['East', 'West']);
});
