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
