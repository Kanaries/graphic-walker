import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { WorksheetModel } from '../../../../worksheet-renderer/src/types';
import { chart, dim, drawn, mea } from './testing';

const cat = dim('Cat'), sales = mea('Sales'), cost = mea('Cost');
const date = { ...dim('Date'), semanticType: 'temporal' as const, offset: 0 };
const data = [10, 20, 8, 9, 6, 15, 7].map((Sales, i) => ({
    Sales, Cost: [1, 9, 4, 3, 12, 5, 2][i], Cat: 'AABCABC'[i], Date: '2024-0' + '1124124'[i] + '-01',
}));
const marks = (model: WorksheetModel) => buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter(p => p.selection);

test.each([false, true])('numeric strings stack like numbers and retain their original selection, transposed = %s', async horizontal => {
    const shelves = { rows: [horizontal ? cat : sales], columns: [horizontal ? sales : cat], dimensions: [cat], measures: [sales] };
    const spec = chart(shelves, { geoms: ['bar'], defaultAggregated: false });
    const numbers = await drawn(spec, data);
    const strings = await drawn(spec, data.map(row => ({ ...row, Sales: String(row.Sales) })));
    expect(strings.sent).toHaveLength(1);
    expect(strings.model.warnings).toBeUndefined();
    const bars = marks(strings.model);
    expect(bars).toHaveLength(7);
    const rects = (model: WorksheetModel) => marks(model).map(({ x, y, width, height }) => [x, y, width, height]);
    expect(rects(strings.model)).toEqual(rects(numbers.model));
    expect(bars[0].selection!.predicates).toContainEqual({ field: 'Sales', value: '10' });
    expect(bars[0].tooltip).toContain('Sales: 10');
    expect(strings.csv).toEqual(numbers.csv);
});

test('a malformed source value omits one point, with its original value retained in the export', async () => {
    const spec = chart({ rows: [cost], columns: [sales], measures: [sales, cost] }, { geoms: ['point'], defaultAggregated: false });
    const { model, csv, sent } = await drawn(spec, data.map((row, i) => i ? row : { ...row, Sales: 'bad' }));
    expect(sent).toHaveLength(1);
    expect(marks(model)).toHaveLength(6);
    expect(model.warnings).toEqual([{ code: 'axis-value-omitted', axis: 'x', field: 'Sales', label: 'Sales', reason: 'invalid-number', count: 1 }]);
    expect(model.panes[0].records).toHaveLength(7);
    expect(csv[0]).toContain('bad');
    expect(marks(model)[0].selection!.predicates).toContainEqual({ field: 'Sales', value: 20 });
});

test.each([['line', 'invalid', 'invalid-date'], ['point', '', 'missing'], ['point', '  ', 'missing']])(
    'a %s ignores the date %j without losing valid dates or rewriting query results', async (geom, invalid, reason) => {
        const spec = chart({ rows: [sales], columns: [date], dimensions: [date], measures: [sales] }, { geoms: [geom] });
        const { model, sent, csv } = await drawn(spec, data.map((row, i) => i ? row : { ...row, Date: invalid }));
        const items = marks(model);
        expect(sent).toHaveLength(1);
        expect(items).toHaveLength(3);
        expect(items.map(p => p.selection!.values.Date).sort()).toEqual(['2024-01-01', '2024-02-01', '2024-04-01']);
        expect(items[0].selection!.predicates).toContainEqual({ field: 'Date', value: items[0].selection!.values.Date });
        expect(items.every(p => Number.isFinite(p.x) && Number.isFinite(p.y) && !p.tooltip!.includes('1970'))).toBe(true);
        expect(model.warnings).toEqual([{ code: 'axis-value-omitted', axis: 'x', field: 'Date', label: 'Date', reason, count: 1 }]);
        expect(csv[0].split('\n')).toContain(invalid + ',10');
    }
);

test.each([false, true])('an invalid measure does not erase a valid neighbouring pane, transposed = %s', async horizontal => {
    const shelves = (measures: typeof sales[]) => chart({
        rows: horizontal ? [cat] : measures, columns: horizontal ? measures : [cat], dimensions: [cat], measures: [sales, cost],
    }, { geoms: ['bar'], defaultAggregated: false });
    const input = data.map(row => ({ ...row, Cost: 'n/a' }));
    const { model, csv } = await drawn(shelves([sales, cost]), input);
    expect(marks(model)).toHaveLength(input.length);
    const axes = horizontal ? model.columns : model.rows;
    expect(axes.leaves[0].scale!.ticks.length).toBeGreaterThan(0);
    expect(axes.leaves[1].scale!.ticks).toEqual([]);
    expect(model.warnings).toEqual([{
        code: 'axis-value-omitted', axis: horizontal ? 'x' : 'y', field: 'Cost', label: 'Cost', reason: 'invalid-number', count: input.length,
    }]);
    expect(csv.join('\n').match(/n\/a/g)).toHaveLength(input.length);
    await expect(drawn(shelves([cost]), input)).rejects.toThrow(/Continuous field Cost.*not a number: n\/a/);
});

test.each([false, true])('a raw line scales the measure only at known dates, transposed = %s', async horizontal => {
    const spec = chart({
        columns: [horizontal ? sales : date], rows: [horizontal ? date : sales], dimensions: [date], measures: [sales],
    }, { geoms: ['line'], defaultAggregated: false });
    const input = [
        { Date: '2024-01-01', Sales: 1 }, { Date: 'invalid', Sales: 999 }, { Date: '2024-01-03', Sales: 3 },
    ];
    const { model, csv, sent } = await drawn(spec, input);
    const pane = model.panes[0];
    expect((horizontal ? pane.xDomain : pane.yDomain)[1]).toBe(3);
    expect(marks(model).map(p => p.selection!.values.Sales)).toEqual([1, 3]);
    expect(model.warnings).toEqual([{
        code: 'axis-value-omitted', axis: horizontal ? 'y' : 'x', field: 'Date', label: 'Date', reason: 'invalid-date', count: 1,
    }]);
    expect(csv[0]).toMatch(/(999,invalid|invalid,999)/);
    expect(sent).toHaveLength(1);
});

test.each([false, true])('time axes preserve typed epoch keys and omit only unreadable dates, transposed = %s', async horizontal => {
    const recorded = { ...date, offset: 300 };
    const spec = chart({
        columns: [horizontal ? sales : recorded], rows: [horizontal ? recorded : sales], dimensions: [recorded], measures: [sales],
    }, { geoms: ['point'], defaultAggregated: false, timezoneDisplayOffset: 480 });
    const ms = Date.UTC(2024, 0, 1);
    const values = [String(-ms), BigInt(0), BigInt(ms), String(ms)];
    const input = [...values, '8640000000000001', '2024-02-30'].map((Date, i) => ({ Date, Sales: i + 1 }));
    const { model, csv, sent } = await drawn(spec, input);
    expect(sent).toHaveLength(1);
    const items = marks(model);
    expect(items.map(p => p.selection!.values.Date)).toEqual(values);
    expect(horizontal ? items[2].y : items[2].x).toBe(horizontal ? items[3].y : items[3].x);
    const pane = model.panes[0];
    expect(horizontal ? pane.yDomain : pane.xDomain).toEqual([-ms - 480 * 60000, ms - 480 * 60000]);
    expect(model.warnings).toEqual([{
        code: 'axis-value-omitted', axis: horizontal ? 'y' : 'x', field: 'Date', label: 'Date', reason: 'invalid-date', count: 2,
    }]);
    expect(csv[0].split('\n')).toHaveLength(input.length + 1);
    for (const row of input) expect(csv[0]).toContain(String(row.Date));
});

test('the local query groups duplicate epochs before applying the display offset to an axis', async () => {
    const spec = chart({ rows: [sales], columns: [date], dimensions: [date], measures: [sales] }, { geoms: ['point'], timezoneDisplayOffset: 480 });
    const values = [BigInt(1704067200000), '-1704067200000'];
    const input = [...values, ...values].map((Date, i) => ({ Date, Sales: i + 1 }));
    const { model, plan, csv } = await drawn(spec, input);
    expect(plan.tasks[0].groupBy).toEqual(['Date']);
    const points = marks(model);
    expect(points).toHaveLength(2);
    for (const value of values) expect(points.some(p => p.selection!.predicates[0].value === value)).toBe(true);
    expect(csv).toEqual(['Date,sum(Sales)\n1704067200000,4\n-1704067200000,6']);
});
