import { autoMark } from '../../vis/spec/mark';
import { chartToWorksheet } from './adapter';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { chart, dim as category, drawn, mea } from './testing';

const dim = (id: string, semanticType: ReturnType<typeof category>['semanticType'] = 'nominal') => ({ ...category(id), semanticType });
const rating = { ...mea('Rating', 'mean'), semanticType: 'ordinal' as const };
const customer = { ...mea('Customer', 'distinctCount'), semanticType: 'nominal' as const };
const fields = [undefined, dim('Cat'), dim('Rank', 'ordinal'), dim('X', 'quantitative'), dim('Date', 'temporal'), mea('Sales'), rating, customer];

test.each([true, false])('automatic marks use the terminal semantic types in either orientation, aggregated = %s', async defaultAggregated => {
    for (const x of fields) for (const y of fields) {
        if (!x && !y) continue;
        const stored = chart({ columns: x ? [x] : [], rows: y ? [y] : [] }, { geoms: ['auto'], defaultAggregated });
        const original = JSON.stringify(stored);
        const expected = autoMark([x, y].flatMap(f => f ? [f.semanticType] : []), defaultAggregated);
        expect(chartToWorksheet(stored).spec?.mark).toBe(expected);
        const result = await drawn(stored, [{ Cat: 'A', Rank: 1, X: 5, Date: '2024-01-01', Sales: 100, Rating: 4, Customer: 8 }]);
        expect(result.model.panes.flatMap(pane => pane.marks)).toHaveLength(1);
        expect(JSON.stringify(stored)).toBe(original);
    }
});

test('headers and hidden text cannot change an automatic scatter or leak into its fields', () => {
    const { spec, viewMeasures } = chartToWorksheet(chart({
        columns: [dim('Region'), dim('X', 'quantitative')], rows: [dim('Category'), mea('Sales')], text: [mea('Cost')],
    }));
    expect(spec!.mark).toBe('point');
    expect(spec!.text).toBeUndefined();
    expect(viewMeasures.map(f => f.fid)).toEqual(['Sales']);
});

test('an explicit mark always wins and the automatic chooser does not affect explicit channels', () => {
    const fields = { columns: [dim('Cat')], rows: [dim('Region')], text: [mea('Cost')] };
    expect(chartToWorksheet(chart(fields, { geoms: ['text'] })).spec).toMatchObject({ mark: 'text', text: 'text' });
    expect(chartToWorksheet(chart(fields, { geoms: ['rect'] })).spec!.mark).toBe('rect');
});

test.each([false, true])('Auto preserves numeric and calendar positions and supports distinct counts, transposed = %s', async transpose => {
    const axes = (x: ReturnType<typeof category>, y: ReturnType<typeof category>) => transpose
        ? { columns: [y], rows: [x] } : { columns: [x], rows: [y] };
    const config = { geoms: ['auto'], timezoneDisplayOffset: 0 };
    const sales = mea('Sales');
    const data = [2022, 2023].map(Year => ({ Cat: 'A', Year, Sales: 10, Date: Date.UTC(Year, 0, 1) }));
    const { plan, model } = await drawn(chart(axes(dim('Year', 'quantitative'), sales), config), data);
    expect(plan.spec.mark).toBe('point');
    const marks = (m: typeof model) => buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }).items.filter(p => p.selection);
    const points = marks(model);
    expect(points).toHaveLength(2);
    expect(new Set(points.map(p => transpose ? p.y : p.x))).toHaveProperty('size', 2);
    expect(new Set(points.map(p => transpose ? p.x : p.y))).toHaveProperty('size', 1);
    for (const stack of ['stack', 'normalize'] as const) {
        const c = chart(axes({ ...dim('Date', 'temporal'), offset: 0 }, dim('Cat')), config, { stack });
        const bars = await drawn(c, data);
        const domain = bars.model.panes[0][transpose ? 'yDomain' : 'xDomain']!;
        expect(bars.plan.spec.mark).toBe('bar');
        expect(domain[0]).toBeGreaterThan(Date.UTC(2020, 0, 1));
        expect(domain[1]).toBeLessThan(Date.UTC(2025, 0, 1));
        expect(marks(bars.model).map(b => transpose ? b.height : b.width)).toEqual([5, 5]);
    }
    const count = { ...mea('Cat', 'distinctCount'), semanticType: 'nominal' as const };
    const pair = await drawn(chart(axes(count, sales), config), data);
    expect(pair.plan.spec.mark).toBe('bar');
    expect(marks(pair.model)).toHaveLength(1);
    expect(pair.csv[0]).toContain('distinctCount(Cat)');
});
