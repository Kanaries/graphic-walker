import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { chart, dim, drawn, mea } from './testing';

const columns = [dim('Cat')], rows = [mea('Sales')];
const raw = { geoms: ['boxplot' as const], defaultAggregated: false };
const groups = [1, 2, 3, 4, 5, 6, 50, 52, 55, 57, 59].map((Sales) => ({ Cat: 'A', Region: Sales < 10 ? 'East' : 'West', Sales }));
const sample = [
    { Cat: 'A', Region: 'East', Sales: 10, Weight: 5 },
    { Cat: 'A', Region: 'East', Sales: 20, Weight: 5 },
    { Cat: 'A', Region: 'West', Sales: 6, Weight: 2 },
];

test('opacity separates two distributions and keeps each box tied to its own source rows', async () => {
    const { model, csv } = await drawn(chart({ columns, rows, opacity: [dim('Region')] }, raw), groups);
    expect(csv).toEqual([['Cat,Region,Sales', ...groups.map((r) => [r.Cat, r.Region, r.Sales].join(','))].join('\n')]);
    expect(model.panes[0].marks.map((m) => [m.record.Region, m.box])).toEqual([
        ['East', { count: 6, low: 1, q1: 2.25, median: 3.5, q3: 4.75, high: 6 }],
        ['West', { count: 5, low: 50, q1: 52, median: 55, q3: 57, high: 59 }],
    ]);
    const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const marks = items.filter((item) => item.selection);
    expect(new Set(marks.map((item) => item.selection!.id)).size).toBe(2);
    expect(new Set(marks.map((item) => item.opacity ?? 1)).size).toBe(2);
    for (const item of marks) {
        const { Region, median, count } = item.selection!.values;
        expect(item.selection!.predicates).toEqual([{ field: 'Cat', value: 'A' }, { field: 'Region', value: Region }]);
        expect(item.tooltip).toContain('Region: ' + Region);
        expect(item.tooltip).toContain('Median: ' + median);
        expect(item.tooltip).toContain('Records: ' + count);
    }
});

test.each(['color', 'opacity', 'size'] as const)('%s groups raw measures and keeps aggregated measures under their query aliases', async (channel) => {
    const encodings = { columns, rows, [channel]: [mea('Weight')] };
    const source = await drawn(chart(encodings, raw), sample);
    expect(source.csv).toEqual(['Cat,Sales,Weight\nA,10,5\nA,20,5\nA,6,2']);
    expect(source.model.panes[0].marks.map((m) => [m.record.Weight, m.box])).toEqual([
        [2, { count: 1, low: 6, q1: 6, median: 6, q3: 6, high: 6 }],
        [5, { count: 2, low: 10, q1: 12.5, median: 15, q3: 17.5, high: 20 }],
    ]);
    const { model, csv } = await drawn(chart(encodings, { ...raw, defaultAggregated: true }), sample);
    expect(csv).toEqual(['Cat,sum(Sales),sum(Weight)\nA,36,12']);
    expect(model.panes[0].marks).toMatchObject([{ record: { Cat: 'A', ['__ws_' + channel]: 12 }, box: { count: 1, median: 36 } }]);
    const item = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.find((p) => p.selection)!;
    expect(item.tooltip).toContain('sum(Weight): 12');
    expect(item.selection!.predicates).toEqual([{ field: 'Cat', value: 'A' }]);
});

test('size splits box summaries but text and detail set only the grain of an observation', async () => {
    for (const channel of ['size', 'text', 'details']) {
        const { model, csv } = await drawn(chart({ columns, rows, [channel]: [dim('Region')] }, { ...raw, defaultAggregated: true }), sample);
        expect(csv).toEqual(['Cat,Region,sum(Sales)\nA,East,30\nA,West,6']);
        const marks = model.panes[0].marks;
        if (channel === 'size') {
            expect(marks.map((m) => [m.record.Region, m.box!.median])).toEqual([['East', 30], ['West', 6]]);
        } else {
            expect(marks.map((m) => m.box)).toEqual([{ count: 2, low: 6, q1: 12, median: 18, q3: 24, high: 30 }]);
            const item = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.find((p) => p.selection)!;
            expect(item.tooltip).not.toContain('Region:');
            expect(item.selection!.predicates).toEqual([{ field: 'Cat', value: 'A' }]);
        }
    }
});

test.each(['color', 'size', 'opacity'] as const)('sparse numeric and time dimensions on %s stay aligned across members', async channel => {
    for (const semanticType of ['quantitative', 'temporal'] as const) {
        const year = { ...dim('Year'), semanticType, offset: 0 };
        const [first, second] = [2023, 2024].map(y => semanticType === 'temporal' ? Date.UTC(y, 0, 1) : y);
        const data = [
            { Cat: 'A', Year: first, Sales: 4 }, { Cat: 'A', Year: second, Sales: 6 },
            { Cat: 'B', Year: second, Sales: 5 },
        ];
        for (const horizontal of [false, true]) {
            const axes = horizontal ? { rows: columns, columns: rows } : { rows, columns };
            const { model } = await drawn(chart({ ...axes, [channel]: [year] }, raw), data);
            const boxes = model.panes.flatMap(pane => pane.marks);
            expect(boxes.filter(box => box.record.Year === second).map(box => box.slot)).toEqual([[1, 2], [1, 2]]);
            expect(boxes.find(box => box.record.Year === first)!.slot).toEqual([0, 2]);
            const items = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items;
            const b = items.find(item => item.selection?.values.Cat === 'B')!;
            const axis = horizontal ? model.rows : model.columns;
            const cell = axis.leaves[1];
            const center = horizontal ? b.y + b.height! / 2 - model.frame.top : b.x + b.width! / 2 - model.frame.left;
            expect(center).toBeGreaterThan(cell.offset + cell.size / 2);
        }
    }
});

test.each(['color', 'size', 'opacity'] as const)('sparse boxes and their outliers keep the inferred %s legend slots', async channel => {
    const data = ['group-2', 'group-10', 'group-11'].flatMap(Region =>
        (Region === 'group-10' ? ['A'] : ['A', 'B']).flatMap(Cat => [1, 2, 3, 4, 50].map(Sales => ({ Cat, Region, Sales }))));
    const { model } = await drawn(chart({ columns, rows, [channel]: [dim('Region')] }, raw), data);
    const order = model.legends[0].entries.map(e => e.label);
    expect(order).toEqual(['group-10', 'group-11', 'group-2']);
    const marks = model.panes.flatMap(pane => pane.marks);
    expect(marks.filter(m => m.outlier)).toHaveLength(5);
    for (const m of marks) expect(m.slot).toEqual([order.indexOf(m.record.Region), 3]);
});
