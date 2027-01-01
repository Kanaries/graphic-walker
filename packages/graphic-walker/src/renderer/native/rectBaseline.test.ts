import { scaleInsets } from '../../../../worksheet-renderer/src/layout';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { WorksheetModel } from '../../../../worksheet-renderer/src/types';
import { chart, dim, drawn, mea } from './testing';
import { chartToWorksheet, markFields } from './adapter';

const cat = dim('Cat'), region = dim('Region'), sales = mea('Sales'), cost = mea('Cost'), weight = mea('Weight');
const index = { ...dim('X'), semanticType: 'quantitative' as const };
const date = { ...dim('Date'), semanticType: 'temporal' as const, offset: 0 };
const data = [
    { Cat: 'A', X: 1, Region: 'East', Sales: 4, Cost: 3, Weight: 1, Date: '2024-01-01' },
    { Cat: 'B', X: 2, Region: 'East', Sales: 8, Cost: 9, Weight: 3, Date: '2024-02-01' },
    { Cat: 'C', X: 3, Region: 'West', Sales: 12, Cost: 6, Weight: 2, Date: '2024-03-01' },
];
const config = { geoms: ['rect'], timezoneDisplayOffset: 0 };
const rectangles = (m: WorksheetModel) =>
    buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }).items.filter(p => p.kind === 'rect' && p.selection);
const span = (layout: WorksheetModel['columns']) => {
    const { start, end } = scaleInsets(layout.leaves[0]);
    return layout.size - start - end;
};

describe.each([true, false])('rectangles, aggregate = %s', defaultAggregated => {
    const options = { ...config, defaultAggregated };
    test.each([true, false])('with a category, measure and numeric dimension lengths share a zero line, transposed = %s', async flat => {
        for (const field of [sales, index]) {
            const axes = flat ? { columns: [field], rows: [cat] } : { columns: [cat], rows: [field] };
            const { model, csv } = await drawn(chart(axes, options), data);
            const distance = span(flat ? model.columns : model.rows);
            const marks = rectangles(model);
            expect(marks).toHaveLength(3);
            const starts = marks.map(m => flat ? m.x : m.y + m.height!);
            for (const [i, m] of marks.entries()) {
                expect(starts[i]).toBeCloseTo(starts[0]);
                expect(flat ? m.width : m.height).toBeCloseTo((i + 1) * distance / 3);
                expect(m.tooltip).toContain('Cat: ' + data[i].Cat);
                expect(markFields(m.selection!.predicates)).toMatchObject({ Cat: data[i].Cat });
            }
            expect(csv[0].split('\n')).toHaveLength(4);
        }
    });

    test('both measures span their domains, with original values in the tooltip and CSV', async () => {
        const { model, csv } = await drawn(chart({ columns: [sales], rows: [cost], color: [cat] }, options), data);
        expect(rectangles(model)).toHaveLength(3);
        for (const m of rectangles(model)) {
            const row = data.find(row => row.Cat === m.selection!.values.Cat)!;
            expect(m.width).toBeCloseTo(span(model.columns) * row.Sales / 12);
            expect(m.height).toBeCloseTo(span(model.rows) * row.Cost / 9);
            expect(m.tooltip).toContain('Cat: ' + row.Cat);
            expect(m.tooltip).toContain(': ' + row.Cost);
        }
        expect(csv[0].split('\n')).toHaveLength(4);
    });

    test('a date extends from the first timestamp and a zero interval is still selectable', async () => {
        const { model } = await drawn(chart({ columns: [date], rows: [sales] }, options), data);
        const [jan, feb, mar] = rectangles(model);
        expect(jan.width).toBe(1);
        expect(markFields(jan.selection!.predicates)).toMatchObject({ Date: data[0].Date });
        expect(jan.x).toBeCloseTo(mar.x);
        expect(feb.x).toBeCloseTo(mar.x);
        expect(feb.width! / mar.width!).toBeCloseTo(31 / 60);
        expect(jan.height! / mar.height!).toBeCloseTo(1 / 3);
    });

    test.each(['none', 'stack', 'normalize', 'center'] as const)('color groups overlap independently under %s', async stack => {
        const { model } = await drawn(chart({ columns: [sales], rows: [cat], color: [region] }, options, { stack }),
            [data[0], { ...data[0], Sales: 12, Region: 'West' }]);
        expect(model.panes[0].xDomain).toEqual([0, 12]);
        const items = rectangles(model);
        expect(items[0].x).toBeCloseTo(items[1].x);
        const widths = items.map(p => p.width!).sort((a, b) => a - b);
        expect(widths[0] / widths[1]).toBeCloseTo(1 / 3);
        expect(new Set(items.map(p => p.selection!.id)).size).toBe(2);
    });
});

test('Size still changes categorical widths but never replaces a value interval', async () => {
    const { model } = await drawn(chart({ columns: [cat], rows: [sales], size: [weight] }, config), data);
    const [a, b, c] = rectangles(model);
    expect(a.width!).toBeLessThan(c.width!);
    expect(c.width!).toBeLessThan(b.width!);
    expect(b.height!).toBeCloseTo(2 * a.height!);
    expect(c.height!).toBeCloseTo(3 * a.height!);
    const axes = { columns: [sales], rows: [cost], size: [weight], color: [cat] };
    const both = chart(axes, config);
    expect(chartToWorksheet(both).notes).toContain('Size is not drawn on rect marks.');
    const full = await drawn(both, data);
    expect(full.model.channels.size).toBeUndefined();
    expect(full.csv[0]).toContain('sum(Weight)');
    expect(rectangles(full.model)[0].tooltip).toContain('sum(Weight): 1');
    const compact = await drawn(chart(axes, config, { rectFromBaseline: false }), data);
    const squares = rectangles(compact.model);
    expect(squares.every(m => m.width === m.height && m.width! <= 10)).toBe(true);
    expect(squares[0].width!).toBeLessThan(squares[1].width!);
});

test('categorical heat maps remain unchanged and an omitted axis keeps its full cell', async () => {
    const heat = { columns: [cat], rows: [region], color: [sales], size: [weight] };
    const original = await drawn(chart(heat, config, { rectFromBaseline: false }), data);
    const current = await drawn(chart(heat, config), data);
    expect(rectangles(current.model)).toEqual(rectangles(original.model));
    const { model } = await drawn(chart({ rows: [sales], color: [cat] }, config), data);
    for (const m of rectangles(model)) expect(m.width).toBeCloseTo(model.columns.size - 1);
    expect(rectangles(model)[0].height).toBeCloseTo(span(model.rows) / 3);
});
