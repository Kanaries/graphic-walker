import { lightTheme } from '../../../../worksheet-renderer/src/color';
import { worksheetImageGrid } from '../../../../worksheet-renderer/src/imageExport';
import { buildModel } from '../../../../worksheet-renderer/src/model';
import { chart, dim, drawn, mea } from './testing';

const sales = mea('Sales'), cost = mea('Cost');
const customer = { ...mea('Customer', 'distinctCount'), semanticType: 'nominal' as const };
const rating = { ...mea('Rating', 'mean'), semanticType: 'ordinal' as const };
const year = { ...dim('Year'), semanticType: 'quantitative' as const };
const data = [
    { Sales: 5, Cost: 13, Customer: 1, Rating: 2, Year: 2022, Region: 'E' },
    { Sales: 20, Cost: 5, Customer: 2, Rating: 4, Year: 2023, Region: 'W' },
];
const auto = { geoms: ['auto'] };
const normalize = { stack: 'normalize' as const };

test.each([false, true])('a normalized point and bar keep Cost in separate units, transposed = %s', async transpose => {
    for (const repeated of [[sales, customer], [customer, sales]]) {
        const axes = transpose ? { columns: repeated, rows: [cost] } : { columns: [cost], rows: repeated };
        const { model, results, csv } = await drawn(chart(axes, auto, normalize), data);
        const scales = model.panes.map(p => (transpose ? p.yAxis : p.xAxis)!.scale!);
        const share = scales[repeated.indexOf(transpose ? customer : sales)];
        const raw = scales[repeated.indexOf(transpose ? sales : customer)];
        expect(share.key).not.toEqual(raw.key);
        expect(share.domain).toEqual([0, 1]);
        expect(share.labels).toContain('100%');
        expect(raw.domain[0]).toBeLessThan(18);
        expect(raw.domain[1]).toBeGreaterThanOrEqual(18);
        expect(raw.labels!.join('')).not.toContain('%');
        expect(csv[0]).toContain('18');
        const { charts, combinedData } = await worksheetImageGrid(model, results, lightTheme, 'svg');
        for (const svg of [combinedData, ...charts.map(c => c.data)]) {
            expect(svg).toContain('100%');
            expect(svg).not.toMatch(/[1-9][\d,]{3,}%/);
        }
    }
});

test.each([true, false])('a year position stays numeric beside shares, aggregated = %s', async defaultAggregated => {
    const { model } = await drawn(chart({ columns: [year], rows: [sales, rating] }, { ...auto, defaultAggregated }, normalize), data);
    const [point, bar] = model.panes;
    expect(point.xDomain).toEqual([0, 1]);
    expect(bar.xDomain[0]).toBeGreaterThan(2000);
    expect(bar.xDomain[1]).toBeLessThan(2050);
    expect(bar.xAxis!.scale!.labels!.join('')).not.toContain('%');
});

test('a matrix splits both mixed axes but leaves the uniform axes shared', async () => {
    const { model } = await drawn(chart({ columns: [cost, rating], rows: [sales, customer] }, auto, normalize), data);
    const [point, right, below, last] = model.panes;
    expect(point.xDomain).toEqual([0, 1]);
    expect(point.yDomain).toEqual([0, 25]);
    expect(right.yDomain).toEqual([0, 1]);
    expect(below.xDomain[0]).toBeGreaterThan(1);
    expect(point.xAxis!.scale!.key).not.toEqual(below.xAxis!.scale!.key);
    expect(point.yAxis!.scale!.key).not.toEqual(right.yAxis!.scale!.key);
    expect(last.xAxis).toBeUndefined();
    expect(last.yAxis).toBeUndefined();
    expect(last.xDomain).toEqual(right.xDomain);
    expect(last.yDomain).toEqual(below.yDomain);
});

test('facets share a zoom only within the same units, including after model reconstruction', async () => {
    const { model, plan, results } = await drawn(chart({ columns: [dim('Region'), cost], rows: [sales, customer] }, auto, normalize), data);
    const [a, b, c, d] = model.panes.map(p => p.xAxis!.scale!);
    expect(a.key).toBe(b.key);
    expect(c.key).toBe(d.key);
    expect(a.key).not.toBe(c.key);
    const zoom = { [a.key!]: [0, .5] as const };
    const after = buildModel(plan, results, undefined, undefined, zoom);
    expect(after.panes.map(p => p.xDomain)).toEqual([[0, .5], [0, .5], c.domain, d.domain]);
});

test.each([false, true])('centered and raw Auto views keep separate Cost scales across facets, transposed = %s', async transpose => {
    const repeated = [sales, customer];
    const facets = [dim('Region'), cost];
    const axes = transpose ? { columns: repeated, rows: facets } : { columns: facets, rows: repeated };
    const { model, plan, results } = await drawn(chart(axes, auto, { stack: 'center' }), data);
    // A point centers the first quantitative axis. A bar centers its length.
    const centered = model.panes.filter(p => (transpose ? p.column : p.row).branch.position!.field === (transpose ? 'Customer' : 'Sales'));
    const raw = model.panes.filter(p => !centered.includes(p));
    const scales = (panes: typeof model.panes) => panes.map(p => (transpose ? p.yAxis : p.xAxis)!.scale!);
    const [east, west] = scales(centered);
    expect(east.key).toBe(west.key);
    expect(east.domain).toEqual([0, 13]);
    expect(centered.map(p => p.marks.map(m => [m.start, m.end]))).toEqual([[[0, 13]], [[4, 9]]]);
    const [a, b] = scales(raw);
    expect(a.key).toBe(b.key);
    expect(a.key).not.toBe(east.key);
    const zoom = { [east.key!]: [2, 11] as const };
    const after = buildModel(plan, results, undefined, undefined, zoom);
    expect(scales(after.panes).map(s => s.domain)).toEqual(model.panes.map(p => centered.includes(p) ? [2, 11] : a.domain));
    const { charts, combinedData } = await worksheetImageGrid(model, results, lightTheme, 'svg');
    expect(charts).toHaveLength(repeated.length);
    for (const svg of [combinedData, ...charts.map(c => c.data)]) {
        expect(svg).toContain('>E<');
        expect(svg).toContain('>W<');
        expect(svg).not.toMatch(/NaN|Infinity|100%/);
    }
});
