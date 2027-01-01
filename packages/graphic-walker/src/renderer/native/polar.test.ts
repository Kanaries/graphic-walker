import { buildScene, type Primitive } from '../../../../worksheet-renderer/src/scene';
import type { WorksheetModel } from '../../../../worksheet-renderer/src/types';
import type { IViewField, IVisualLayout } from '../../interfaces';
import { chartToWorksheet, markFields } from './adapter';
import { chart, dim, drawn, mea } from './testing';

const cat = dim('Cat'), region = dim('Region'), sales = mea('Sales'), cost = mea('Cost');
const data = [10, 20, 8, 9, 6, 15, 7].map((Sales, i) => ({
    Sales, Cat: 'AABCABC'[i], Region: i < 4 ? 'East' : 'West', Cost: [1, 9, 4, 3, 12, 5, 2][i],
}));
const pie = (theta: IViewField, radius: IViewField, raw = false, layout: Partial<IVisualLayout> = {}) =>
    chart({ theta: [theta], radius: [radius], color: [cat], dimensions: [cat, region], measures: [sales, cost] },
        { geoms: ['arc'], defaultAggregated: !raw }, layout);
const active = (model: WorksheetModel) =>
    buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter(m => m.kind === 'shape' && m.selection);
const outer = (s: Primitive) => Number(s.path!.match(/A([\d.]+),/)?.[1]);

test('radius/agg reads both aggregates once and exports their original values', async () => {
    const c = pie(sales, cost);
    const adapted = chartToWorksheet(c);
    expect(adapted.notes).toEqual([]);
    expect(adapted.viewMeasures).toEqual([sales, cost]);
    const { model, csv, sent } = await drawn(c, data);
    expect(sent).toHaveLength(1);
    expect(csv).toEqual(['Cat,sum(Sales),sum(Cost)\nA,36,22\nB,23,9\nC,16,5']);
    const shapes = active(model);
    expect(shapes).toHaveLength(3);
    expect(model.panes[0].marks.map(m => [m.start, m.end])).toEqual([[0, 1], [0, 23 / 36], [0, 16 / 36]]);
    for (const [index, cost] of [22, 9, 5].entries()) {
        const shape = shapes[index];
        expect(outer(shape) / outer(shapes[0])).toBeCloseTo(cost / 22);
        expect(shape.tooltip).toContain('sum(Cost): ' + cost);
        expect(shape.tooltip).not.toContain('Share');
        expect(markFields(shape.selection!.predicates)).toEqual({ Cat: 'ABC'[index] });
        expect(shape.selection!.values.__ws_radius).toBe(cost);
    }
});

test.each([false, true])('a sqrt radius keeps every disc selectable without reordering the CSV, raw = %s', async raw => {
    const c = chart({ radius: [cost], color: [cat] }, { geoms: ['arc'], defaultAggregated: !raw }, { scale: { radius: { type: 'sqrt' } } });
    const { model, csv } = await drawn(c, [5, 9, 22].map((Cost, i) => ({ Cat: 'ABC'[i], Cost })));
    const shapes = active(model);
    expect(shapes.map(p => p.selection!.values.Cat)).toEqual(['C', 'B', 'A']);
    expect(outer(shapes[2]) / outer(shapes[0])).toBeCloseTo(Math.sqrt(5 / 22));
    expect(markFields(shapes[2].selection!.predicates)).toEqual(raw ? { Cat: 'A', Cost: 5 } : { Cat: 'A' });
    expect(csv[0]).toEqual('Cat,' + (raw ? 'Cost' : 'sum(Cost)') + '\nA,5\nB,9\nC,22');
});

test('radius/raw keeps duplicate input observations, both source predicates and original order', async () => {
    const records = [...data, data[1]];
    const { model, csv, sent } = await drawn(pie(sales, cost, true), records);
    expect(sent).toHaveLength(1);
    expect(csv[0].split('\n')).toEqual(['Cat,Cost,Sales', ...records.map(r => [r.Cat, r.Cost, r.Sales].join(','))]);
    const shapes = active(model);
    expect(shapes).toHaveLength(records.length);
    for (const [i, r] of records.entries()) {
        expect(model.panes[0].marks[i]).toMatchObject({ start: 0, end: r.Sales / 20, radii: [0, r.Cost / 12] });
        expect(markFields(shapes[i].selection!.predicates)).toEqual({ Cat: r.Cat, Cost: r.Cost, Sales: r.Sales });
    }
});

test('arc-scale applies both domain maxima without changing query values', async () => {
    const c = pie(sales, cost, false, { scale: { theta: { domainMax: 100 }, radius: { domainMax: 80 } } });
    expect(chartToWorksheet(c).notes).toEqual([]);
    const { model, csv } = await drawn(c, data);
    expect(model.panes[0].marks.map(m => [m.start, m.end, ...m.radii!])).toEqual([
        [0, .36, 0, 22 / 80], [0, .23, 0, 9 / 80], [0, .16, 0, 5 / 80],
    ]);
    expect(outer(active(model)[0])).toBeCloseTo(70 * 22 / 80);
    expect(csv).toEqual((await drawn(pie(sales, cost), data)).csv);
});

test.each([false, true])('a radius dimension splits the stacks independently of color, raw = %s', async raw => {
    const { model, csv } = await drawn(pie(sales, region, raw), data);
    const shapes = active(model);
    expect(shapes).toHaveLength(raw ? 7 : 6);
    expect(model.colors).toEqual(['A', 'B', 'C']);
    expect(csv[0].split('\n')[0]).toBe(raw ? 'Cat,Region,Sales' : 'Cat,Region,sum(Sales)');
    const east = model.panes[0].marks.filter(m => m.record.Region === 'East');
    const west = model.panes[0].marks.filter(m => m.record.Region === 'West');
    expect(east.at(-1)!.end).toBe(1);
    expect(west.at(-1)!.end).toBe(28 / 47);
    expect(west.every(m => m.radii![0] === .5 && m.radii![1] === 1)).toBe(true);
    expect(east.every(m => m.radii![0] === 0 && m.radii![1] === .5)).toBe(true);
    expect(shapes.at(-2)!.tooltip).toContain('Region: West');
    expect(markFields(shapes.at(-2)!.selection!.predicates)).toEqual({ Cat: 'B', Region: 'West', ...(raw ? { Sales: 15 } : {}) });
});

test('repeated measures are described and exported once, retaining distinct aggregates', async () => {
    const c = pie(sales, sales);
    c.encodings.color = [sales];
    const same = await drawn(c, data);
    expect(same.csv).toEqual(['sum(Sales)\n75']);
    expect(active(same.model)[0].tooltip).toBe('sum(Sales): 75');
    c.encodings.radius = [mea('Sales', 'max')];
    const different = await drawn(c, data);
    expect(different.csv).toEqual(['sum(Sales),max(Sales)\n75,20']);
    expect(active(different.model)[0].tooltip).toBe('sum(Sales): 75\nmax(Sales): 20');
});

test('independent polar scales apply to each member cell, including cells with one member', async () => {
    const c = pie(sales, cost, false, { resolve: { radius: true, theta: true } });
    c.layout.pieFacets = true;
    c.encodings.columns = [region];
    expect(chartToWorksheet(c).spec!.scales).toEqual({ theta: { independent: true }, radius: { independent: true } });
    const { model } = await drawn(c, data);
    const first = model.panes[0].marks.filter(m => m.record.Cat === 'A');
    expect(first.map(m => [m.end, m.radii![1]])).toEqual([[1, 1], [6 / 15, 1]]);
});

test('a quantitative radius dimension and categorical text cannot request a sum for sorting', async () => {
    const x: IViewField = { ...dim('Cost'), semanticType: 'quantitative' };
    const c = pie(cat, x);
    c.encodings.measures = [];
    c.encodings.dimensions.push(x);
    c.layout.pieFacets = true;
    c.encodings.rows = [{ ...region, sort: 'ascending' }];
    c.encodings.text = [cat];
    const { plan, sent } = await drawn(c, data);
    expect(plan.rankings).toHaveLength(0);
    expect(plan.tasks[0].measures).toEqual([]);
    expect(sent).toHaveLength(1);
    const byRadius = pie(cat, cost);
    byRadius.layout.pieFacets = true;
    byRadius.encodings.rows = c.encodings.rows;
    expect((await drawn(byRadius, data)).plan.rankings.map(r => r.by.field)).toEqual(['Cost']);
});

test('a date expression shared with color has formatted polar tooltips and a chronological legend', async () => {
    const date: IViewField = { ...dim('Date'), semanticType: 'temporal', offset: 0 };
    const expr: IViewField = { ...date, fid: 'Copy', name: 'Copy', computed: true,
        expression: { op: 'expr', as: 'Copy', params: [{ type: 'sql', value: '"Date"' }] } };
    const c = pie(sales, expr, true);
    c.encodings.dimensions = [date, expr];
    c.encodings.color = [expr];
    c.config.timezoneDisplayOffset = 0;
    const { model } = await drawn(c, [10, 9].map(day => ({ Sales: 1, Date: Date.UTC(2024, 0, day) })));
    expect(active(model)[0].tooltip).toContain('Copy: Jan 10, 2024');
    expect(model.legends[0].entries.map(e => e.label)).toEqual(['Jan 9, 2024', 'Jan 10, 2024']);
});

test.each([false, true])('normalizing a repeated polar measure creates one angular stack, raw = %s', async raw => {
    const c = pie(sales, sales, raw, { stack: 'normalize' });
    const { model, csv } = await drawn(c, data);
    const values = raw ? data.map(d => d.Sales) : [36, 23, 16];
    const before = raw ? [0, 10, 36, 59, 30, 44, 68] : [0, 36, 59];
    const shapes = active(model);
    expect(csv[0].split('\n')[0]).toBe(raw ? 'Cat,Sales' : 'Cat,sum(Sales)');
    expect(shapes).toHaveLength(values.length);
    model.panes[0].marks.forEach((mark, i) => {
        expect(mark.start).toBeCloseTo(before[i] / 75);
        expect(mark.end).toBeCloseTo((before[i] + values[i]) / 75);
        expect(mark.radii).toEqual([0, values[i] / Math.max(...values)]);
        expect(shapes[i].tooltip).toContain('Share: ' + model.format.share(values[i] / 75));
    });
    if (raw) return;
    c.encodings.radius = [mea('Sales', 'max')];
    const distinct = await drawn(c, data);
    expect(distinct.model.panes[0].marks.map(m => [m.start, m.end, m.radii![1]])).toEqual([[0, 1, 1], [0, 1, .75], [0, 1, .45]]);
    expect(distinct.csv[0].split('\n')[0]).toBe('Cat,sum(Sales),max(Sales)');
});
