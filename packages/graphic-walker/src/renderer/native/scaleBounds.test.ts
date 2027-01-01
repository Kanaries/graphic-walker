import { buildModel } from '../../../../worksheet-renderer/src/model';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { chartToWorksheet } from './adapter';
import { chart, dim, drawn, mea } from './testing';

const date = { ...dim('Date'), semanticType: 'temporal' as const };
const rows = [
    { Cat: 'A', Date: Date.UTC(2024, 0, 1), Sales: 36, Cost: 22 },
    { Cat: 'B', Date: Date.UTC(2024, 1, 1), Sales: 23, Cost: 9 },
    { Cat: 'C', Date: Date.UTC(2024, 3, 1), Sales: 16, Cost: 5 },
];
const start = Date.UTC(2023, 9, 1), end = Date.UTC(2024, 6, 1);
const marks = (m: ReturnType<typeof buildModel>) => buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }).items.filter(p => p.kind === 'symbol' && p.selection);

test.each([false, true])('explicit time bounds are retained on either shelf, including one-ended bounds (transpose %s)', async transpose => {
    const fields = transpose ? { rows: [date], columns: [mea('Sales')] } : { columns: [date], rows: [mea('Sales')] };
    const axis = transpose ? 'row' : 'column';
    for (const [bounds, expected] of [
        [{ domainMin: start, domainMax: end }, [start, end]],
        [{ domainMin: start }, [start, rows[2].Date]],
        [{ domainMax: end }, [rows[0].Date, end]],
        [{ domainMax: 0 }, [-86_400_000, 0]],
        [{ domainMin: end }, [end, end + 86_400_000]],
    ] as const) {
        const { model } = await drawn(chart(fields, { geoms: ['point'], timezoneDisplayOffset: 0 }, { scale: { [axis]: bounds } }), rows);
        const scale = (transpose ? model.rows : model.columns).leaves[0].scale!;
        expect(scale.domain).toEqual(expected);
        expect(scale.full).toEqual(expected);
        expect(scale.fixed).toBe(true);
        expect(marks(model)).toHaveLength(expected[0] > rows[2].Date || expected[1] < rows[0].Date ? 0 : 3);
    }
});

test('a fixed time window clips marks without discarding data or selection fields', async () => {
    const { model, csv } = await drawn(chart({ columns: [date], rows: [mea('Sales')] }, { geoms: ['point'], timezoneDisplayOffset: 0 },
        { scale: { column: { domainMin: Date.UTC(2024, 0, 15), domainMax: Date.UTC(2024, 2, 1) } } }), rows);
    expect(marks(model).map(p => p.selection!.values.Date)).toEqual([rows[1].Date]);
    expect(csv[0].split('\n')).toHaveLength(4);
});

test('partially specified size and opacity ranges match the legacy point areas and opacity', async () => {
    const { model } = await drawn(chart({ columns: [dim('Cat')], rows: [mea('Sales')], size: [mea('Cost')], opacity: [mea('Cost')] },
        { geoms: ['point'] }, { scale: { size: { rangeMin: 60 }, opacity: { rangeMax: .4 } } }), rows);
    expect(model.channels.size?.range).toEqual([60, 361]);
    expect(model.channels.opacity?.range).toEqual([.3, .4]);
    expect(marks(model)).toHaveLength(3);
    for (const p of marks(model)) {
        const cost = rows.find(r => r.Cat === p.selection!.values.Cat)!.Cost;
        expect(p.size).toBeCloseTo(60 + (361 - 60) * cost / 22);
        expect(p.opacity).toBeCloseTo(.3 + .1 * (cost - 5) / 17);
    }
});

test('range overrides keep zero, both explicit ends, and the default appropriate to each mark', () => {
    for (const [mark, max, min] of [['point', 361, 9], ['circle', 361, 9], ['bar', 19, 2], ['tick', 19, 2],
        ['line', 4, 1], ['trail', 4, 1], ['text', 40, 8]] as const) {
        const fields = { columns: [dim('Cat')], rows: [mea('Sales')], size: [mea('Cost')], opacity: [mea('Cost')] };
        const options = (size: { rangeMin?: number; rangeMax?: number; type?: 'log' }) =>
            chartToWorksheet(chart(fields, { geoms: [mark] }, { scale: { size, opacity: { rangeMin: 0 } } })).spec!.scales!;
        expect(options({ rangeMin: 0 }).size?.range).toEqual([0, max]);
        expect(options({ rangeMax: 70 }).size?.range).toEqual([0, 70]);
        expect(options({ rangeMax: 70, type: 'log' }).size?.range).toEqual([min, 70]);
        expect(options({ rangeMin: 6, rangeMax: 7 }).size?.range).toEqual([6, 7]);
        expect(options({}).size).toBeUndefined();
        expect(options({}).opacity?.range).toEqual([0, .8]);
    }
});

test('one-sided size domain and range keep a quantitative zero baseline', async () => {
    const { model } = await drawn(chart({ columns: [dim('Cat')], rows: [mea('Sales')], size: [mea('Cost')] },
        { geoms: ['point'] }, { scale: { size: { domainMax: 30, rangeMax: 70 } } }), rows);
    expect(model.channels.size?.domain).toEqual([0, 30]);
    expect(marks(model).find(p => p.selection!.values.Cat === 'C')!.size).toBeCloseTo(5 * 70 / 30);
});

test('reversed date domains place earlier dates further right with all values retained', async () => {
    const { model } = await drawn(chart({ columns: [date], rows: [mea('Sales')] }, { geoms: ['point'], timezoneDisplayOffset: 0 },
        { scale: { column: { domainMin: end, domainMax: start } } }), rows);
    const points = marks(model).sort((a, b) => a.x - b.x);
    expect(points.map(p => p.selection!.values.Date)).toEqual(rows.map(r => r.Date).reverse());
});

test.each([false, true])('descending numeric axes clip both ends without removing query or export rows (transpose %s)', async transpose => {
    const fields = transpose ? { columns: [dim('Cat')], rows: [mea('Sales')] } : { columns: [mea('Sales')], rows: [dim('Cat')] };
    for (const raw of [false, true]) {
        const chartSpec = chart(fields, { geoms: ['point'], defaultAggregated: !raw }, {
            scale: { [transpose ? 'row' : 'column']: { domainMin: 10, domainMax: 6 } },
        });
        const data = [4, 6, 7, 9, 10, 12].map((Sales, i) => ({ Cat: String(i), Sales }));
        const { model, sent, csv } = await drawn(chartSpec, data);
        expect((transpose ? model.rows : model.columns).leaves[0].scale!.domain).toEqual([10, 6]);
        expect(sent).toHaveLength(1);
        expect(csv[0].split('\n')).toHaveLength(7);
        const points = marks(model);
        expect(points.map(p => p.selection!.values.Cat)).toEqual(['1', '2', '3', '4']);
        const pixels = points.map(p => transpose ? -p.y : p.x);
        expect(pixels[0]).toBeGreaterThan(pixels[3]);
        expect((pixels[1] - pixels[3]) / (pixels[0] - pixels[3])).toBeCloseTo(.75);
        expect(points[1].tooltip).toContain('7');
    }
});

test.each([false, true])('saved pixel ranges map numeric and temporal axes in pane coordinates (transpose %s)', async transpose => {
    const fields = transpose ? { rows: [date], columns: [mea('Sales')] } : { columns: [date], rows: [mea('Sales')] };
    const get = (column: { rangeMin?: number; rangeMax?: number }, row: typeof column) =>
        drawn(chart(fields, { geoms: ['point'], timezoneDisplayOffset: 0 }, { scale: { column, row } }), rows);
    const { model, sent, csv } = await get({ rangeMin: 0, rangeMax: 90 }, { rangeMin: 120, rangeMax: 0 });
    const points = marks(model);
    const span = (values: number[]) => Math.max(...values) - Math.min(...values);
    expect(span(points.map(p => p.x))).toBeCloseTo(transpose ? 50 : 90);
    expect(span(points.map(p => p.y))).toBeCloseTo(transpose ? 120 : 120 * 20 / 36);
    expect(csv[0].split('\n')).toHaveLength(4);
    const partial = await get({ rangeMax: 160 }, { rangeMin: 130 });
    expect(partial.sent).toEqual(sent);
    expect(partial.csv).toEqual(csv);
    expect(partial.model.plan.spec.scales?.columns?.range).toEqual([undefined, 160]);
    expect(partial.model.plan.spec.scales?.rows?.range).toEqual([130, undefined]);
    expect(span(marks(partial.model).map(p => p[transpose ? 'y' : 'x']))).toBeCloseTo(transpose ? 130 : 160);
});
