import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { WorksheetModel } from '../../../../worksheet-renderer/src/types';
import type { IViewField } from '../../interfaces';
import { chart, dim, drawn, mea } from './testing';

const sales = mea('Sales'), cost = mea('Cost'), weight = mea('Weight');
const x = { ...dim('X'), semanticType: 'quantitative' as const };
const date = { ...dim('Date'), semanticType: 'temporal' as const, offset: 0 };
const region = dim('Region'), id = dim('ID');
const input = [1, 2, 3, 4, 5, 6, 50, 52, 55, 57, 59].map((Sales, i) => ({
    Sales, Cost: Sales < 10 ? 1 : 3, X: Sales < 10 ? 1 : 3, Date: Sales < 10 ? '2024-01-01' : '2024-01-03', ID: String(i),
}));
const boxes = (columns: IViewField[], rows: IViewField[], aggregate = false, channels = {}) =>
    chart({ columns, rows, dimensions: [x, date, region, id], measures: [sales, cost, weight], ...channels },
        { geoms: ['boxplot'], defaultAggregated: aggregate, timezoneDisplayOffset: 0 });
const marks = (m: WorksheetModel) => buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }).items.filter(p => p.selection);
const summary = [
    { count: 6, low: 1, q1: 2.25, median: 3.5, q3: 4.75, high: 6 },
    { count: 5, low: 50, q1: 52, median: 55, q3: 57, high: 59 },
];

test.each([cost, x])('a numeric position on $fid separates complete distributions of Sales', async group => {
    const { model, sent, csv } = await drawn(boxes([group], [sales]), input);
    expect(sent).toHaveLength(1);
    expect(model.columns.leaves[0].kind).toBe('continuous');
    expect(model.panes[0].marks.map(m => m.box)).toEqual(summary);
    expect(csv[0].split('\n')).toHaveLength(input.length + 1);
    expect(csv[0].split('\n')[0]).toBe(group === x ? 'X,Sales' : 'Sales,Cost');
    const items = marks(model);
    expect(new Set(items.map(m => m.selection!.id)).size).toBe(2);
    for (const item of items) {
        const value = item.selection!.values[group.fid];
        expect(item.selection!.predicates).toEqual([{ field: group.fid, value }]);
        expect(item.tooltip).toContain(group.fid + ': ' + value);
        expect(item.tooltip).toContain(value === 1 ? 'Median: 3.5' : 'Median: 55');
    }
});

test.each([true, false])('a single continuous dimension respects the query grain, horizontal = %s', async horizontal => {
    const rows = [1, 1, 2, 4, 1, 2, 4].map(X => ({ X }));
    const run = (aggregate: boolean) => drawn(boxes(horizontal ? [x] : [], horizontal ? [] : [x], aggregate), rows);
    const raw = await run(false);
    const grouped = await run(true);
    expect(raw.model.panes[0].marks[0].box).toEqual({ count: 7, low: 1, q1: 1, median: 2, q3: 3, high: 4 });
    expect(grouped.model.panes[0].marks[0].box).toEqual({ count: 3, low: 1, q1: 1.5, median: 2, q3: 3, high: 4 });
    expect(raw.csv).toEqual(['X\n1\n1\n2\n4\n1\n2\n4']);
    expect(grouped.csv).toEqual(['X\n1\n2\n4']);
});

test.each([true, false])('a date can group numeric observations on either axis, horizontal = %s', async horizontal => {
    const spec = boxes([horizontal ? sales : date], [horizontal ? date : sales]);
    const { model, csv } = await drawn(spec, input);
    expect(csv[0].split('\n')[0]).toBe('Date,Sales');
    expect(model.panes[0].marks.map(m => m.box)).toEqual(summary);
    expect((horizontal ? model.rows : model.columns).leaves[0].scale!.step).toBe(2 * 86400000);
    const first = marks(model)[0];
    expect(first.selection!.predicates).toEqual([{ field: 'Date', value: '2024-01-01' }]);
    expect(first.tooltip).toContain('Date: Jan 1, 2024');
});

test('when both axes are quantitative the vertical field supplies the observations, including aggregate groups', async () => {
    const raw = await drawn(boxes([sales], [x]), input);
    expect(raw.model.panes[0].marks).toHaveLength(11);
    expect(raw.model.panes[0].marks[0].box).toMatchObject({ count: 1, median: 1 });
    const aggregated = await drawn(boxes([cost], [sales], true, { details: [id] }), input);
    expect(aggregated.model.panes[0].marks.map(m => m.box)).toEqual(summary);
    const items = marks(aggregated.model);
    expect(new Set(items.map(item => item.selection!.id)).size).toBe(2);
    expect(items[0].selection!.predicates).toEqual([]);
    expect(items[0].tooltip).toContain('sum(Cost): 1');
    expect(aggregated.sent).toHaveLength(1);
    expect(aggregated.csv[0].split('\n')).toHaveLength(12);
});
