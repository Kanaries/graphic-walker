import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { chart, dim, drawn, mea } from './testing';

const date = { ...dim('Date'), semanticType: 'temporal' as const, offset: 0 };
const next = { ...date, fid: 'Next', name: 'Next' };
const index = { ...dim('X'), semanticType: 'quantitative' as const };
const sales = mea('Sales'), cost = mea('Cost'), region = dim('Region');
const observations = [
    { Date: '2024-01-01', Region: 'A', Sales: 10 },
    { Date: '2024-01-01', Region: 'A', Sales: 10 },
    { Date: '2024-01-01', Region: 'B', Sales: 6 },
    { Date: '2024-02-01', Region: 'B', Sales: 15 },
    { Date: '2024-04-01', Region: 'A', Sales: 9 },
];
const scene = (model: Awaited<ReturnType<typeof drawn>>['model']) =>
    buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items;
const corners = (path: string) => path.replace(/[MZ]/g, '').split('L').map(pair => pair.split(',').map(Number));

for (const geom of ['bar', 'area'] as const) {
    test.each([false, true])(`${geom} stacks repeated dates per position, transposed = %s`, async horizontal => {
        const axes = horizontal ? { columns: [sales], rows: [date] } : { columns: [date], rows: [sales] };
        const c = chart({ ...axes, color: [region] }, { geoms: [geom], timezoneDisplayOffset: 0, defaultAggregated: false });
        const { model, csv, sent } = await drawn(c, observations);
        expect(sent[0].workflow).toContainEqual({ type: 'view', query: [{ op: 'raw', fields: expect.arrayContaining(['Sales', 'Date', 'Region']) }] });
        expect(csv[0].split('\n')).toHaveLength(6);
        const pane = model.panes[0];
        expect(horizontal ? pane.xDomain : pane.yDomain).toEqual([0, 26]);
        const jan = pane.marks.filter(m => m.record.Date === '2024-01-01');
        expect(jan.map(m => [m.record.Region, m.start, m.end])).toEqual(horizontal
            ? [['A', 0, 10], ['A', 10, 20], ['B', 20, 26]]
            : [['B', 0, 6], ['A', 6, 16], ['A', 16, 26]]);
        const items = scene(model);
        const marks = items.filter(p => p.selection);
        expect(marks).toHaveLength(observations.length);
        expect(marks[0].tooltip).toContain('Jan 1, 2024');
        expect(marks[0].selection!.predicates).toContainEqual({ field: 'Date', value: '2024-01-01' });
        const atJan = marks.filter(p => p.selection!.values.Date === '2024-01-01');
        expect(new Set(atJan.map(p => horizontal ? p.y : p.x)).size).toBe(1);
        if (geom === 'bar') {
            expect(marks.every(p => p.kind === 'rect' && (horizontal ? p.height : p.width) === 5)).toBe(true);
            if (horizontal) expect(atJan[0].x + atJan[0].width!).toBeCloseTo(atJan[1].x);
            else expect(atJan[1].y + atJan[1].height!).toBeCloseTo(atJan[0].y);
        } else {
            const areas = items.filter(p => p.kind === 'shape').map(p => corners(p.path!));
            expect(areas.map(path => path.length).sort()).toEqual([6, 8]);
            const a = areas.find(path => path.length === 8)!;
            expect(a[2]).toEqual(a[5]); // The missing February observation has zero thickness.
            expect(horizontal ? a[0][1] > a[3][1] : a[0][0] < a[3][0]).toBe(true);
        }
    });

    test.each([false, true])(`${geom} groups repeated continuous dimensions when aggregation is on, transposed = %s`, async horizontal => {
        const axes = horizontal ? { columns: [index], rows: [date] } : { columns: [date], rows: [index] };
        const c = chart(axes, { geoms: [geom], defaultAggregated: true });
        const row = { X: 10, Date: '2024-01-01' };
        const { model, sent } = await drawn(c, [row, row]);
        expect(sent[0].workflow).toContainEqual({ type: 'view', query: [{ op: 'aggregate', groupBy: ['Date', 'X'], measures: [] }] });
        expect(model.panes[0].marks.map(m => m.end)).toEqual([10]);
    });

    test.each([false, true])(`${geom} uses Y for the length with two numbers, aggregate X = %s`, async aggregate => {
        const axes = aggregate ? { columns: [sales], rows: [index] } : { columns: [index], rows: [sales] };
        const c = chart(axes, { geoms: [geom], defaultAggregated: aggregate });
        const { model } = await drawn(c, [{ X: 1, Sales: 6 }, { X: 1, Sales: 4 }, { X: 3, Sales: 4 }]);
        const pane = model.panes[0];
        expect(pane.yDomain).toEqual(aggregate ? [0, 3] : [0, 10]);
        expect(pane.marks.map(m => [m.start, m.end])).toEqual(aggregate ? [[0, 1], [0, 3]] : [[0, 6], [6, 10], [0, 4]]);
        if (geom === 'area') expect(pane.xDomain).toEqual(aggregate ? [4, 10] : [1, 3]);
    });

    test.each([false, true])(`${geom} locates both date coordinates without accumulating timestamps, aggregated = %s`, async defaultAggregated => {
        const rows = ['2024-01-01', '2024-01-02', '2024-01-04'].map((Date, i) => ({ Date, Next: ['2024-02-01', '2024-02-04', '2024-02-07'][i] }));
        const c = chart({ columns: [date], rows: [next] }, { geoms: [geom], defaultAggregated, timezoneDisplayOffset: 0 }, { stack: 'normalize' });
        const { model, csv } = await drawn(c, rows);
        const pane = model.panes[0];
        expect(pane.xDomain).toEqual([Date.parse(rows[0].Date), Date.parse(rows[2].Date)]);
        expect(pane.yDomain).toEqual([Date.parse(rows[0].Next), Date.parse(rows[2].Next)]);
        expect(pane.marks.every(p => p.start === 0 && p.end === 0 && p.share === undefined)).toBe(true);
        expect(csv[0].split('\n')).toHaveLength(4);
        const items = scene(model);
        const marks = items.filter(p => p.selection);
        expect(marks).toHaveLength(3);
        if (geom === 'bar') {
            const [last, mid, first] = marks;
            expect(last.x).toBe(mid.x);
            expect(mid.width! / last.width!).toBeCloseTo(1 / 3);
            expect(mid.height! / last.height!).toBeCloseTo(1 / 2);
            expect(mid.y + mid.height!).toBeCloseTo(last.y + last.height!);
            expect([first.width, first.height]).toEqual([1, 1]);
            expect(mid.selection!.values).toEqual(rows[1]);
        } else {
            const path = corners(items.find(p => p.kind === 'shape')!.path!);
            expect(path.slice(0, 3)).toEqual(path.slice(3).reverse());
            expect((path[1][0] - path[0][0]) / (path[2][0] - path[0][0])).toBeCloseTo(1 / 3);
        }
    });
}

test.each([false, true])('a single date axis uses the configured size range along that axis, transposed = %s', async vertical => {
    for (const other of [[], [region]]) {
        const axes = vertical ? { columns: other, rows: [date] } : { rows: other, columns: [date] };
        const c = chart({ ...axes, size: [sales] }, { geoms: ['bar'], timezoneDisplayOffset: 0 },
            { scale: { size: { rangeMin: 6, rangeMax: 24 } } });
        const data = ['2024-01-01', '2024-01-02', '2024-04-01'].map((Date, i) => ({ Region: 'A', Date, Sales: [1, 2, 3][i] }));
        const { model } = await drawn(c, data);
        const marks = scene(model).filter(p => p.selection);
        expect(marks.map(p => vertical ? p.height : p.width)).toEqual([24, 18, 12]);
        expect(new Set(marks.map(p => vertical ? p.width : p.height)).size).toBe(1);
    }
});

test.each([false, true])('thin date bars label only the visible overlapping observation, transposed = %s', async vertical => {
    const axes = vertical ? { columns: [region], rows: [date] } : { rows: [region], columns: [date] };
    const c = chart({ ...axes, text: [sales] }, { geoms: ['bar'], defaultAggregated: false, timezoneDisplayOffset: 0 });
    const { model } = await drawn(c, [observations[0], { ...observations[0], Sales: 12 }, observations[4]]);
    const items = scene(model);
    const bars = items.filter(p => p.selection);
    const labels = items.filter(p => p.layer === 'body' && p.kind === 'text');
    expect(labels.map(p => p.text)).toEqual(['12', '9']);
    expect(bars[1].tooltip).toContain('Sales: 12');
    expect(vertical ? labels[0].y < bars[1].y : labels[0].x > bars[1].x + bars[1].width!).toBe(true);
    const blank = await drawn(c, [observations[0], { ...observations[0], Sales: null }]);
    expect(scene(blank.model).filter(p => p.layer === 'body' && p.kind === 'text')).toHaveLength(0);
});

test('two aggregate measures form a sparse area mesh without exporting or selecting imputed records', async () => {
    const c = chart({ columns: [sales], rows: [cost], color: [region] }, { geoms: ['area'] });
    const data = [
        { Region: 'A', Sales: 3, Cost: 2 }, { Region: 'B', Sales: 10, Cost: 5 },
        { Region: 'C', Sales: 15, Cost: 8 }, { Region: 'A', Sales: 2, Cost: 4 },
    ];
    const { model, csv } = await drawn(c, data);
    const pane = model.panes[0];
    expect(pane.xDomain).toEqual([5, 15]);
    expect(pane.yDomain).toEqual([0, 8]);
    expect(csv[0].split('\n')).toHaveLength(4);
    const items = scene(model);
    const spots = items.filter(p => p.selection);
    expect(spots).toHaveLength(3);
    expect(spots.map(p => p.selection!.predicates)).toEqual(['C', 'B', 'A'].map(value => [{ field: 'Region', value }]));
    const areas = items.filter(p => p.kind === 'shape').map(p => corners(p.path!));
    expect(areas).toHaveLength(3);
    areas.forEach((path, i) => {
        expect(path).toHaveLength(6);
        expect(path[2 - i][1]).toBeLessThan(path[3 + i][1]);
        if (i) expect(path.slice(3).reverse()).toEqual(areas[i - 1].slice(0, 3));
    });
});

test.each(['bar', 'area'] as const)('%s with non-linear value scale keeps individual observations and respects explicit bounds', async geom => {
    const c = chart({ columns: [date], rows: [sales], color: [region] }, { geoms: [geom], defaultAggregated: false },
        { scale: { row: { type: 'log', domainMin: 4, domainMax: 16 } } });
    const { model } = await drawn(c, observations);
    expect(model.panes[0].yDomain).toEqual([4, 16]);
    expect(model.panes[0].marks.every(m => m.start === 0 && m.end === m.record.Sales)).toBe(true);
    const items = scene(model);
    expect(items.filter(p => p.selection)).toHaveLength(5);
    expect(items.every(p => !p.path?.match(/NaN|Infinity/))).toBe(true);
});

test.each([true, false])('a missing duplicate does not cut a raw area at a populated date, horizontal = %s', async horizontal => {
    const axes = horizontal ? { columns: [sales], rows: [date] } : { columns: [date], rows: [sales] };
    const c = chart(axes, { geoms: ['area'], defaultAggregated: false });
    const point = (month: number, Sales: number | null) => ({ Date: Date.UTC(2024, month, 1), Sales });
    const first = point(0, 10), missing = point(0, null), last = point(1, 15);
    for (const rows of [[first, missing, last], [missing, first, last]]) {
        const { model, csv } = await drawn(c, rows);
        const items = scene(model);
        expect(items.filter(p => p.selection)).toHaveLength(2);
        expect(items.filter(p => p.kind === 'shape')).toHaveLength(1);
        expect(csv[0].split('\n')).toHaveLength(4);
    }
    const gap = await drawn(c, [first, point(1, null), point(2, 15)]);
    expect(scene(gap.model).filter(p => p.kind === 'shape')).toHaveLength(0);
});

test.each([false, true])('Auto never sums year identifiers when aggregate values tie, horizontal = %s', async horizontal => {
    const year = { ...dim('Year'), semanticType: 'quantitative' as const };
    const axes = horizontal ? { columns: [sales], rows: [year] } : { columns: [year], rows: [sales] };
    const c = chart(axes, { geoms: ['auto'] });
    const { model, csv } = await drawn(c, [{ Year: 2022, Sales: 10 }, { Year: 2023, Sales: 10 }]);
    const marks = scene(model).filter(p => p.selection);
    expect(marks).toHaveLength(2);
    expect(new Set(marks.map(p => horizontal ? p.y : p.x)).size).toBe(2);
    expect(new Set(marks.map(p => horizontal ? p.x : p.y)).size).toBe(1);
    expect((horizontal ? model.panes[0].yDomain : model.panes[0].xDomain)![1]).toBeLessThan(3000);
    expect(csv[0]).toContain('2023,10');
});
