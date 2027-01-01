import { lightTheme } from '../../../../worksheet-renderer/src/color';
import { worksheetImageGrid } from '../../../../worksheet-renderer/src/imageExport';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { chartToWorksheet } from './adapter';
import { calc, chart, dim, drawn, mea } from './testing';

const region = dim('Region'), sales = mea('Sales'), cost = mea('Cost');
const rating = { ...mea('Rating', 'mean'), semanticType: 'ordinal' as const };
const customer = { ...mea('Customer', 'distinctCount'), semanticType: 'nominal' as const };
const date = { ...dim('Date'), semanticType: 'temporal' as const, offset: 0 };
const x = { ...dim('X'), semanticType: 'quantitative' as const };
const data = [5, 1, 3, 7, 9].map((Sales, i) => ({
    Region: 'EWWEE'[i], Cat: 'ABBAC'[i], X: Sales, Date: '2024-0' + (i + 1) + '-01',
    Sales, Cost: [1, 3, 2, 4, 8][i], Rating: [1, 2, 2, 4, 3][i], Customer: [1, 1, 2, 1, 2][i],
}));
const auto = { geoms: ['auto'], timezoneDisplayOffset: 0 };
const scene = (model: Awaited<ReturnType<typeof drawn>>['model']) =>
    buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items;

describe.each([false, true])('repeated Auto views, transposed = %s', transpose => {
    const axes = (columns: typeof region[], rows: typeof region[]) => transpose ? { columns: rows, rows: columns } : { columns, rows };

    test.each([false, true])('categorical bars and points keep their own sizes, symbols and images, reversed = %s', async reverse => {
        const rows = reverse ? [customer, sales] : [sales, customer];
        const stored = chart({ ...axes([region], rows), shape: [region], size: [cost] }, auto, { scale: { size: { rangeMin: 3 } } });
        const original = JSON.stringify(stored);
        const { model, results, sent, csv } = await drawn(stored, data);
        const items = scene(model);
        const bars = items.filter(i => i.selection && i.kind === 'rect');
        const points = items.filter(i => i.selection && i.kind === 'symbol');
        expect(bars).toHaveLength(2);
        expect(bars[0].tooltip).toContain('sum(Sales): 21');
        expect(transpose ? bars[0].height : bars[0].width).toBeCloseTo(19);
        expect(points.map(i => i.symbol)).toEqual(['circle', 'square']);
        expect(points[0].tooltip).toContain('distinctCount(Customer): 2');
        expect(points[0].size).toBeCloseTo(361);
        expect(items.filter(i => i.layer === 'legend' && i.symbol).map(i => i.fill)).toEqual(['transparent', 'transparent']);
        expect(sent).toHaveLength(1);
        expect(csv[0].split('\n')).toHaveLength(3);

        const { charts, combinedData } = await worksheetImageGrid(model, results, lightTheme, 'svg');
        const bar = charts[rows.indexOf(sales)], point = charts[rows.indexOf(customer)];
        expect(bar.data).toMatch(/<path d="M[^"]+" fill="#4263eb"/);
        expect(point.data).toMatch(/<path transform="translate[^"]+" d="M[^"]+" stroke="#4263eb"/);
        // The shared axis title occurs once per cell. Only the point image also has a shape legend.
        expect(bar.data.match(/>Region</g)).toHaveLength(1);
        expect(point.data.match(/>Region</g)).toHaveLength(2);
        expect(combinedData).toContain('distinctCount(Customer)');
        expect(JSON.stringify(stored)).toEqual(original);
    });

    test.each([false, true])('dates select a line for quantities and five-pixel bars for ratings, aggregated = %s', async defaultAggregated => {
        const rows = transpose ? [rating, sales] : [sales, rating];
        const { model, csv, sent } = await drawn(chart(axes([date], rows), { ...auto, defaultAggregated }), [...data, data[0]]);
        const items = scene(model);
        const count = defaultAggregated ? 5 : 6;
        expect(items.filter(i => i.kind === 'path' && !i.under)).toHaveLength(1);
        const vertices = items.filter(i => i.selection && i.kind === 'symbol');
        expect(vertices).toHaveLength(count);
        expect(vertices[0].tooltip).toContain(defaultAggregated ? 'sum(Sales): 10' : 'Sales: 5');
        const bars = items.filter(i => i.selection && i.kind === 'rect');
        expect(bars.map(i => transpose ? i.height : i.width)).toEqual(Array(count).fill(5));
        expect(bars[0].selection!.predicates).toContainEqual({ field: 'Date', value: data[0].Date });
        expect(csv[0].split('\n')).toHaveLength(count + 1);
        expect(sent).toHaveLength(1);
    });

    test('a single raw date with ordinal values renders without reordering the raw projection', async () => {
        const raw = { ...auto, defaultAggregated: false };
        const { model, csv } = await drawn(chart(axes([date], [rating]), raw), data);
        expect(csv[0].split('\n')[0]).toBe(transpose ? 'Date,Rating' : 'Rating,Date');
        expect(scene(model).filter(i => i.selection && i.kind === 'rect')).toHaveLength(5);
        const scatter = await drawn(chart(axes([x], [sales]), raw), data);
        expect(scatter.csv[0].split('\n')[0]).toBe(transpose ? 'X,Sales' : 'Sales,X');
        expect(scene(scatter.model).filter(i => i.selection && i.kind === 'symbol')).toHaveLength(5);
    });

    test('a raw nominal measure can omit bad numbers without hiding its neighbour or changing the CSV', async () => {
        const stored = chart(axes([region], [sales, customer]), { ...auto, defaultAggregated: false });
        for (const values of [['A', 'B', 'C'], ['1', 'bad', '3']]) {
            const { model, results, csv, sent } = await drawn(stored, data.slice(0, 3).map((row, i) => ({ ...row, Customer: values[i] })));
            const items = scene(model).filter(i => i.selection);
            const bad = values.filter(value => isNaN(Number(value))).length;
            expect(items.filter(i => i.kind === 'rect')).toHaveLength(3);
            expect(items.filter(i => i.kind === 'symbol')).toHaveLength(3 - bad);
            expect(model.warnings).toMatchObject([{ field: 'Customer', axis: transpose ? 'x' : 'y', reason: 'invalid-number', count: bad }]);
            expect(sent).toHaveLength(1);
            expect(csv[0].split('\n').slice(1).map(row => row.split(',').at(-1))).toEqual(values);
            const { charts } = await worksheetImageGrid(model, results, lightTheme, 'svg');
            expect(charts[0].data).toContain('>Sales<');
            expect(charts[1].data).toContain('>Customer<');
            expect(charts[1].data.match(/<path transform="translate[^"]+" d="M[^"]+" stroke="#4263eb"/g) ?? []).toHaveLength(3 - bad);
        }
    });

    test('an empty opposite shelf still allows both a tick and a bar', async () => {
        const { model } = await drawn(chart(axes([], [sales, customer]), auto), data);
        const lengths = scene(model).filter(i => i.selection).map(i => transpose ? i.width : i.height);
        expect(lengths).toHaveLength(2);
        expect(lengths[0]).toBe(2);
        expect(lengths[1]).toBeGreaterThan(10);
    });
});

test.each([true, false])('both shelves repeat independently, aggregated = %s', async defaultAggregated => {
    const stored = chart({ columns: [cost, rating], rows: [sales, customer] }, { ...auto, defaultAggregated });
    const { model, results, sent, csv } = await drawn(stored, data);
    const marks = scene(model).filter(i => i.selection);
    const count = defaultAggregated ? 1 : data.length;
    expect(marks).toHaveLength(4 * count);
    expect(marks.filter(i => i.kind === 'symbol')).toHaveLength(count);
    expect(marks.filter(i => i.width === 2)).toHaveLength(defaultAggregated ? 0 : 2 * count);
    expect(sent).toHaveLength(1);
    expect(csv[0].split('\n')).toHaveLength(count + 1);
    const { charts } = await worksheetImageGrid(model, results, lightTheme, 'svg');
    expect(charts.map(c => [c.rowIndex, c.colIndex])).toEqual([[0, 0], [0, 1], [1, 0], [1, 1]]);
    expect(charts.map(c => c.data.includes('stroke="#4263eb"'))).toEqual([true, false, false, false]);
});

test('facets do not select marks and a shared quantitative domain includes the bar regardless of order', async () => {
    const stored = chart({ columns: [region, dim('Cat')], rows: [sales, customer], color: [region] }, auto);
    const { model } = await drawn(stored, data);
    expect(model.panes).toHaveLength(4);
    const items = scene(model).filter(i => i.selection);
    expect(items.filter(i => i.kind === 'symbol')).toHaveLength(3);
    expect(items.filter(i => i.kind === 'rect')).toHaveLength(3);
    const domains = async (rows: typeof region[]) => {
        const { model } = await drawn(chart({ columns: [cost], rows }, auto), data);
        return model.panes.map(p => p.xDomain);
    };
    const shared = await domains([sales, customer]);
    expect(shared[0]).toEqual(shared[1]);
    expect(shared[0]![0]).toBeLessThanOrEqual(0);
    expect(await domains([customer, sales])).toEqual(shared);
});

test('explicit and uniform marks keep the ordinary single-mark plan', () => {
    const fields = { columns: [region], rows: [sales, customer] };
    const explicit = chartToWorksheet(chart(fields, { geoms: ['point'] })).spec!;
    expect(explicit.mark).toBe('point');
    expect(explicit.views).toBeUndefined();
    const uniform = chartToWorksheet(chart({ ...fields, rows: [sales, cost] }, auto)).spec!;
    expect(uniform.mark).toBe('bar');
    expect(uniform.views).toBeUndefined();
});

test.each([false, true])('a vertical time line follows the dates across non-monotonic X values, aggregated = %s', async defaultAggregated => {
    for (const columns of [[x], [sales, rating]]) {
        const stored = chart({ rows: [date], columns }, { ...auto, defaultAggregated });
        const { model, csv } = await drawn(stored, [data[1], data[2], data[0]]);
        const items = scene(model);
        const vertices = items.filter(i => i.selection && i.kind === 'symbol');
        const path = items.find(i => i.kind === 'path' && !i.under)!.path!;
        const expected = data.slice(0, 3).map(({ Date }) => {
            const point = vertices.find(i => i.selection!.values.Date === Date)!;
            return point.x.toFixed(1) + ',' + point.y.toFixed(1);
        });
        expect(path).toBe('M' + expected.join('L'));
        expect(csv[0].split('\n')[1]).toContain(data[1].Date);
    }
});

test.each([false, true])('empty axes use the visible channels and ignore stale Text, aggregated = %s', async defaultAggregated => {
    const config = { ...auto, defaultAggregated };
    const text = [calc('Old', 'Old', 'sum(Cost)', 'aggregate')];
    const shape = chart({ shape: [region], text }, config);
    const { plan, model, csv } = await drawn(shape, data);
    expect(plan.spec.mark).toBe('point');
    expect(scene(model).filter(i => i.selection)).toHaveLength(defaultAggregated ? 2 : 5);
    expect(csv[0].split('\n')[0]).toBe('Region');
    expect(chartToWorksheet(shape).notes).toEqual([]);
    expect(chartToWorksheet(chart({ text }, config)).empty).toBe(true);

    const other = await drawn(chart({ columns: [region], rows: [dim('Cat')], text: [cost] }, config), data);
    expect(other.plan.spec.mark).toBe('point');
    expect(other.csv[0]).not.toContain('Cost');
    expect(scene(other.model).filter(i => i.selection).every(i => i.kind === 'symbol')).toBe(true);
});
