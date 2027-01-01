import { lightTheme } from '../../../../worksheet-renderer/src/color';
import { worksheetImageGrid } from '../../../../worksheet-renderer/src/imageExport';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { MEA_KEY_ID, MEA_VAL_ID } from '../../constants';
import { chartToWorksheet, markFields } from './adapter';
import { chart, dim, drawn, mea } from './testing';

const region = dim('Region'), sales = mea('Sales'), cost = mea('Cost');
const customer = { ...mea('Customer', 'distinctCount'), semanticType: 'nominal' as const };
const rating = { ...mea('Rating', 'mean'), semanticType: 'ordinal' as const };
const date = { ...dim('Date'), semanticType: 'temporal' as const, offset: 0 };
const auto = { geoms: ['auto'], timezoneDisplayOffset: 0 };
const data = [2, 7, 4, 3, 2, 5].map((Cost, i) => ({
    Cost, Cat: 'ABCABC'[i], Region: i < 3 ? 'East' : 'West', ID: 'Obs' + i, Sales: [1, 2, 4, 8, 5, 6][i], Weight: i + 1,
    Date: '2024-0' + (1 + i % 3) + '-01', Rating: [4, 3, 5, 2, 1, 3][i], Customer: i % 3,
}));
const scene = (model: Awaited<ReturnType<typeof drawn>>['model'], selected?: Set<string>) =>
    buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }, { selected }).items;

test.each([true, false])('a Shape on a mixed point and bar view identifies each stacked segment, reversed = %s', async reverse => {
    const rows = reverse ? [customer, sales] : [sales, customer];
    const stored = chart({ columns: [region], rows, shape: [dim('Cat')], color: [region], size: [cost] }, auto, {
        resolve: { color: true, shape: true, size: true }, scale: { size: { rangeMin: 3 } },
    });
    expect(chartToWorksheet(stored).notes.filter(note => note.startsWith('Shape'))).toEqual(['Shape is not drawn on bar marks.']);
    const { model, results, sent, csv } = await drawn(stored, data);
    const items = scene(model);
    const bars = items.filter(i => i.selection && i.kind === 'rect');
    const points = items.filter(i => i.selection && i.kind === 'symbol');
    expect(new Set(bars.map(b => b.selection!.id)).size).toBe(6);
    for (const bar of bars) {
        const { Region, Cat } = bar.selection!.values;
        expect(markFields(bar.selection!.predicates)).toEqual({ Region, Cat });
        expect(bar.tooltip).toContain('Cat: ' + Cat);
    }
    const id = bars[0].selection!.id;
    const dimmed = scene(model, new Set([id])).filter(i => i.kind === 'rect' && i.selection && i.selection.id !== id);
    expect(dimmed.map(i => i.opacity)).toEqual(Array(5).fill(.25));
    expect(points.map(i => i.symbol)).toEqual(['circle', 'square', 'triangle-up', 'circle', 'square', 'triangle-up']);
    expect(sent).toHaveLength(1);
    expect(csv[0].split('\n')[0]).toContain('Region,Cat,');
    expect(model.legends.filter(l => l.channel === 'color')).toHaveLength(2);
    expect(model.legends.filter(l => l.channel === 'shape').map(l => l.facets)).toEqual([['distinctCount(Customer)']]);
    // Independent size legends use their own mark's sizing convention, regardless of shelf order.
    const sizes = items.filter(i => i.layer === 'legend' && i.kind === 'symbol' && !i.symbol).map(i => i.size);
    expect(sizes[3 * rows.indexOf(sales) + 2]).toBeCloseTo(81 * Math.PI);
    expect(sizes[3 * rows.indexOf(customer) + 2]).toBeCloseTo(256);
    const { charts, combinedData } = await worksheetImageGrid(model, results, lightTheme, 'svg');
    expect(charts[rows.indexOf(sales)].data).not.toContain('>Cat<');
    expect(charts[rows.indexOf(customer)].data).toContain('>Cat<');
    expect(combinedData.match(/>Cat</g)).toHaveLength(1);
});

test.each([true, false])('measure shapes and observation IDs keep both paths intact next to bars, aggregated = %s', async defaultAggregated => {
    const rows = defaultAggregated ? [sales, rating] : [rating, sales];
    const stored = chart({ columns: [date], rows, details: [dim('ID'), cost], shape: [mea('Weight')], color: [region] },
        { ...auto, defaultAggregated }, { resolve: { color: true, shape: true } });
    const { model, results, csv, sent } = await drawn(stored, data);
    const items = scene(model);
    const paths = items.filter(i => i.kind === 'path' && !i.under);
    expect(paths.map(i => i.path!.split('L').length)).toEqual([3, 3]);
    const marks = items.filter(i => i.selection);
    const vertices = marks.filter(i => i.kind === 'symbol');
    expect(vertices.map(i => i.symbol)).toEqual(['circle', 'square', 'triangle-up', 'cross', 'diamond', 'triangle-right']);
    const weight = defaultAggregated ? 'sum(Weight)' : 'Weight';
    const expense = defaultAggregated ? 'sum(Cost)' : 'Cost';
    for (const row of data) {
        const pair = marks.filter(i => i.selection!.values.ID === row.ID);
        expect(pair).toHaveLength(2);
        for (const mark of pair) {
            expect(mark.tooltip).toContain(weight + ': ' + row.Weight);
            expect(mark.tooltip).toContain(expense + ': ' + row.Cost);
            expect(mark.selection!.predicates).toContainEqual({ field: 'ID', value: row.ID });
            expect(mark.selection!.predicates.some(f => f.field === 'Weight')).toBe(!defaultAggregated);
        }
    }
    expect(sent).toHaveLength(1);
    expect(csv[0].split('\n')).toHaveLength(7);
    expect(csv[0].split('\n')[0]).toContain(expense + ',' + weight);
    const shapes = model.legends.filter(l => l.channel === 'shape');
    expect(shapes).toHaveLength(1);
    expect(shapes[0].entries.map(entry => entry.label)).toEqual(['1', '2', '3', '4', '5', '6']);
    const { charts, combinedData } = await worksheetImageGrid(model, results, lightTheme, 'svg');
    expect(charts[rows.indexOf(rating)].data).not.toContain('>' + weight + '<');
    expect(charts[rows.indexOf(sales)].data).toContain('>' + weight + '<');
    for (const path of paths) expect(combinedData).toContain(path.path);
});

test.each([false, true])('mixed Auto views honor splitPathsByDetails = %s', async splitPathsByDetails => {
    const { model, csv } = await drawn(chart({ columns: [date], rows: [sales, rating], details: [region] }, auto, { splitPathsByDetails }), data);
    const items = scene(model);
    expect(items.filter(i => i.kind === 'path' && !i.under)).toHaveLength(splitPathsByDetails ? 2 : 1);
    expect(items.filter(i => i.selection && i.kind === 'rect')).toHaveLength(6);
    expect(csv[0].split('\n')).toHaveLength(7);
});

test('a folded line in a mixed sheet splits by Measure Names but not by observation IDs', async () => {
    const key = { ...dim(MEA_KEY_ID), name: 'Measure Names' }, value = { ...mea(MEA_VAL_ID), name: 'Measure Values' };
    const id = dim('ID');
    const stored = chart({ columns: [date], rows: [value, rating], details: [key, id],
        measures: [value, sales, cost, rating], dimensions: [key, id, date] }, { ...auto, folds: ['Sales', 'Cost'] });
    const { model, csv } = await drawn(stored, data);
    const items = scene(model);
    expect(items.filter(i => i.kind === 'path' && !i.under).map(i => i.path!.split('L').length)).toEqual([6, 6]);
    expect(csv[0].split('\n')).toHaveLength(13);
});
