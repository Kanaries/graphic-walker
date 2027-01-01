import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { darkTheme, lightTheme } from '../src/color';
import { worksheetImage, worksheetImageGrid } from '../src/imageExport';
import { buildModel } from '../src/model';
import { concat, field, nest, type WorksheetSpec } from '../src/types';
import { fields, reference } from './helpers';

const matrix: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'point', color: 'category', stretch: 'both',
    rows: concat(field('profit'), field('weight')), columns: concat(field('sales'), field('cost')),
    instances: fields(['category', 'region'], {
        profit: ['profit', 'sum'], weight: ['weight', 'sum'], sales: ['sales', 'sum'], cost: ['cost', 'sum'],
    }),
};
const rows = [
    { region: 'East', category: 'A', profit: 1, weight: 10, sales: 4, cost: 3 },
    { region: 'West', category: 'B', profit: 2, weight: 4, sales: 10, cost: 8 },
];
const labels = (svg: string) => Array.from(svg.matchAll(/<text [^>]*>([^<]+)<\/text>/g), m => m[1]);
const symbols = (svg: string) => (svg.match(/<g class="mark-symbol [^>]*>(.*?)<\/g>/)?.[1].match(/<path /g) ?? []).length;

test('each exported aggregate view has its own axes and legend, and the complete SVG is unchanged', async () => {
    const plan = compileWorksheet(matrix);
    const result = await executePlan(plan, reference(rows));
    const model = buildModel(plan, result, { width: 560, height: 400 });
    const grid = await worksheetImageGrid(model, result, darkTheme, 'svg');
    assert.deepEqual([grid.nRows, grid.nCols], [2, 2]);
    assert.deepEqual(grid.charts.map(c => [c.rowIndex, c.colIndex]), [[0, 0], [0, 1], [1, 0], [1, 1]]);
    const axes = (svg: string) => labels(svg).filter(label => ['PROFIT', 'WEIGHT', 'SALES', 'COST'].includes(label));
    assert.deepEqual(grid.charts.map(c => axes(c.data)), [['PROFIT', 'SALES'], ['PROFIT', 'COST'], ['WEIGHT', 'SALES'], ['WEIGHT', 'COST']]);
    for (const cell of grid.charts) {
        assert.ok(cell.data.includes(`width="${cell.width}" height="${cell.height}"`));
        assert.ok(cell.data.includes(darkTheme.paper));
        assert.ok(['category', 'A', 'B'].every(label => labels(cell.data).includes(label)));
        assert.equal(symbols(cell.data), rows.length);
    }
    assert.equal(symbols(grid.combinedData), rows.length * 4);
    assert.equal(grid.combinedData, (await worksheetImage(model, darkTheme, 'svg')).data);
    assert.equal(model.plan.bindings.length, 4);
});

test('a wholly invalid date branch stays empty when exported beside a valid measure', async () => {
    const instances = Object.fromEntries(Object.entries(matrix.instances).map(([id, f]) => [id, { ...f, aggregate: undefined }]));
    instances.date = { id: 'date', field: 'date', label: 'Date', display: 'continuous', scale: 'time', aggregate: undefined };
    const spec = { ...matrix, instances, columns: field('sales'), rows: concat(field('profit'), field('date')), shareRawRows: true };
    const plan = compileWorksheet(spec);
    const query = reference(rows.map(row => ({ ...row, date: 'invalid' })));
    const result = await executePlan(plan, query);
    const model = buildModel(plan, result);
    assert.equal(model.warnings?.[0].reason, 'invalid-date');
    const grid = await worksheetImageGrid(model, result, lightTheme, 'svg');
    assert.deepEqual(grid.charts.map(c => symbols(c.data)), [rows.length, 0]);
    assert.ok(labels(grid.charts[1].data).includes('Date'));
    const single = compileWorksheet({ ...spec, rows: field('date') });
    const invalid = await executePlan(single, query);
    assert.throws(() => buildModel(single, invalid), /Time field Date returned a value that is not a date/);
});

test('raw records shared by the matrix keep duplicates, their branch zoom and their format', async () => {
    const instances = Object.fromEntries(Object.entries(matrix.instances).map(([id, f]) => [id, { ...f, aggregate: undefined }]));
    const plan = compileWorksheet({ ...matrix, instances, shareRawRows: true });
    const result = await executePlan(plan, reference([...rows, rows[0]]));
    assert.equal(plan.tasks.length, 1);
    const key = buildModel(plan, result).columns.leaves[1].scale!.key!;
    const zoom = { [key]: [1, 5] as [number, number] };
    const formats = { tick: (v: number) => `@${v}` };
    const model = buildModel(plan, result, undefined, formats, zoom);
    const grid = await worksheetImageGrid(model, result, lightTheme, 'svg', formats, zoom);
    assert.deepEqual(grid.charts.map(c => symbols(c.data)), [3, 2, 3, 2]);
    assert.ok(grid.charts.every(c => labels(c.data).some(label => label.startsWith('@'))));
    assert.equal(symbols(grid.combinedData), 10);
});

test('nested dimensions stay inside their repeated view, including members outside the viewport', async () => {
    const plan = compileWorksheet({ ...matrix, mark: 'bar', rows: nest(field('region'), matrix.rows), columns: field('category') });
    const data = Array.from({ length: 12 }, (_, i) => ({ ...rows[i % 2], region: `R${i}` }));
    const result = await executePlan(plan, reference(data));
    const model = buildModel(plan, result, { width: 350, height: 120 });
    const grid = await worksheetImageGrid(model, result, lightTheme, 'svg');
    assert.deepEqual([grid.nRows, grid.nCols, grid.charts.length], [2, 1, 2]);
    for (const c of grid.charts) {
        assert.ok(c.height > 120);
        const text = labels(c.data);
        assert.ok(data.every(row => text.includes(row.region)));
        assert.ok(text.includes(c.rowIndex ? 'WEIGHT' : 'PROFIT'));
    }
});

test('single-image charts return the complete image without splitting facets into separate cells', async () => {
    const plan = compileWorksheet({ ...matrix, rows: nest(field('region'), field('profit')), columns: field('cost') });
    const result = await executePlan(plan, reference(rows));
    const model = buildModel(plan, result);
    assert.equal(model.panes.length, 2);
    const grid = await worksheetImageGrid(model, result, lightTheme, 'svg');
    assert.deepEqual(grid.charts, [{ rowIndex: 0, colIndex: 0, width: model.width, height: model.height, data: grid.combinedData }]);
});

test('empty results keep the grid and use the localized no-data message in place of zero-sized images', async () => {
    const plan = compileWorksheet({ ...matrix, mark: 'bar', columns: field('category'), color: undefined });
    const results = await executePlan(plan, reference([]));
    const formats = { words: { empty: '没有符合条件的数据' } };
    const model = buildModel(plan, results, undefined, formats);
    const grid = await worksheetImageGrid(model, results, lightTheme, 'svg', formats);
    assert.deepEqual([grid.nRows, grid.nCols, grid.charts.length], [2, 1, 2]);
    assert.ok(grid.charts.every(c => c.width > 0 && c.height > 0 && c.data === grid.combinedData));
    assert.deepEqual(labels(grid.combinedData), [formats.words.empty]);
});

test('a fitted cell keeps the capped headers and the plot width of its source column', async () => {
    const dimensions = ['region', 'category', 'subcategory'];
    const plan = compileWorksheet({
        ...matrix, fit: 'both', stretch: undefined, mark: 'bar', color: undefined,
        rows: nest(...dimensions.map(name => field(name))),
        instances: { ...matrix.instances, ...fields(dimensions, {}) },
    });
    const result = await executePlan(plan, reference(rows.map(row => ({ ...row, subcategory: 'Very long product and subcategory name' }))));
    const model = buildModel(plan, result, { width: 300, height: 200, headerWidth: 120 });
    const grid = await worksheetImageGrid(model, result, lightTheme, 'svg');
    assert.equal(grid.charts.length, 2);
    for (const { data } of grid.charts) {
        const paths = Array.from(data.matchAll(/<path [^>]+fill="#4263eb"[^>]*>/g), m => m[0]);
        assert.equal(paths.length, 2);
        const widths = paths.map(p => Number(/h([\d.]+)/.exec(p)?.[1]));
        assert.ok(Math.max(...widths) > 60, paths.join('\n'));
    }
});

// The first rectangle is the plot background. A cell's total image size also
// includes the local axes, headers and legend, which can differ between cells.
function plot(svg: string) {
    const path = /<g class="mark-rect [^>]+><path[^>]*d="M([.\d-]+),([.\d-]+)h([.\d-]+)v([.\d-]+)/.exec(svg)!;
    return { left: Number(path[1]), width: Number(path[3]), height: Number(path[4]) };
}

const five = concat(...['sales', 'cost', 'profit', 'weight', 'tax'].map(field));
const repeated: WorksheetSpec = {
    ...matrix, columns: five, rows: field('profit'), fit: 'both', stretch: undefined,
    instances: { ...matrix.instances, ...fields([], { tax: ['tax', 'sum'] }) },
};
const repeatedRows = rows.map((row, i) => ({ ...row, category: 'category-0' + (i + 1), tax: i + 3 }));

test('a fitted cell reserves its legend once even when each of five measures gets less than 80 px', async () => {
    for (const fit of ['both', 'width'] as const) {
        const plan = compileWorksheet({ ...repeated, fit });
        const results = await executePlan(plan, reference(repeatedRows));
        const { frame } = buildModel(plan, results);
        const model = buildModel(plan, results, { width: frame.left + 330 + frame.right, height: 340 });
        assert.equal(model.columns.size, 330);
        const grid = await worksheetImageGrid(model, results, lightTheme, 'svg');
        assert.equal(plot(grid.combinedData).width, 330);
        assert.equal(grid.charts.length, 5);
        for (const cell of grid.charts) {
            const body = plot(cell.data);
            assert.equal(body.width, 66);
            assert.equal(cell.width, body.left + 66 + model.legendWidth!);
            assert.equal(symbols(cell.data), repeatedRows.length);
            assert.ok(repeatedRows.every(row => labels(cell.data).includes(row.category)));
        }
    }
});

test('a scrolling legend keeps the live viewport unchanged and gives each exported facet its full text', async () => {
    const plan = compileWorksheet({
        ...repeated, columns: nest(field('region'), five), scales: { color: { independent: true } },
    });
    const data = repeatedRows.map(row => ({ ...row, category: row.category + ' Long answer'.repeat(22) }));
    const results = await executePlan(plan, reference(data));
    const { frame } = buildModel(plan, results);
    const width = frame.left + frame.right + 50;
    const model = buildModel(plan, results, { width, height: 340 });
    assert.equal(model.columns.size, width - model.frame.left);
    assert.ok(model.width > width && model.legendWidth! > model.frame.right);
    const grid = await worksheetImageGrid(model, results, lightTheme, 'svg');
    for (const cell of grid.charts) {
        const body = plot(cell.data);
        assert.ok(Math.abs(body.width * 5 - model.columns.size) < 1e-6);
        assert.ok(Math.abs(cell.width - body.left - body.width - model.legendWidth!) < 1e-6);
        assert.ok(data.every(row => labels(cell.data).includes(row.category)));
    }
});

test('a vertical repeat with different Y labels keeps the same width for both plots', async () => {
    const plan = compileWorksheet({ ...repeated, rows: matrix.rows, columns: field('sales') });
    const results = await executePlan(plan, reference(repeatedRows.map(row => ({ ...row, weight: row.weight * 1e6 }))));
    const formats = { tick: String };
    const model = buildModel(plan, results, { width: 420, height: 341 }, formats);
    const grid = await worksheetImageGrid(model, results, lightTheme, 'svg', formats);
    const plots = grid.charts.map(cell => plot(cell.data));
    assert.notEqual(plots[0].left, plots[1].left);
    assert.ok(plots.every(p => Math.abs(p.width - model.columns.size) < 1e-6 && Math.abs(p.height - model.rows.size / 2) < 1e-6));
});

test('the local tick strips between repeated rows and columns stay outside the exported plot', async () => {
    const plan = compileWorksheet({ ...repeated, rows: matrix.rows, scaleScope: 'pane' });
    const results = await executePlan(plan, reference(repeatedRows.map(row => ({ ...row, weight: row.weight * 1e6 }))));
    const model = buildModel(plan, results, { width: 600, height: 340 });
    assert.ok(model.columns.gap && model.rows.gap);
    const grid = await worksheetImageGrid(model, results, lightTheme, 'svg');
    assert.equal(grid.charts.length, 10);
    for (const cell of grid.charts) {
        const body = plot(cell.data);
        assert.ok(Math.abs(body.width - model.columns.groups[cell.colIndex].size) < 1e-6);
        assert.ok(Math.abs(body.height - model.rows.groups[cell.rowIndex].size) < 1e-6);
        assert.equal(symbols(cell.data), repeatedRows.length);
    }
});

test('fitted and stretched mixed columns retain their different plot widths and the original row height', async () => {
    for (const fit of ['both', undefined] as const) {
        const plan = compileWorksheet({ ...matrix, fit, rows: field('profit'), columns: concat(field('region'), matrix.columns) });
        const results = await executePlan(plan, reference(repeatedRows));
        const model = buildModel(plan, results, { width: 650, height: 340 });
        assert.notEqual(model.columns.groups[0].size, model.columns.groups[1].size);
        const grid = await worksheetImageGrid(model, results, lightTheme, 'svg');
        for (const cell of grid.charts) {
            const body = plot(cell.data);
            assert.ok(Math.abs(body.width - model.columns.groups[cell.colIndex].size) < 1e-6);
            assert.ok(Math.abs(body.height - model.rows.size) < 1e-6);
        }
    }
});

test('a repeated box with one missing distribution keeps its color and the other category slots', async () => {
    const spec: WorksheetSpec = {
        ...matrix, mark: 'boxplot', color: 'region', rows: concat(field('sales'), field('cost')), columns: field('category'),
        instances: {
            ...fields(['region', 'category'], {}),
            sales: { id: 'sales', field: 'sales', label: 'Sales', display: 'continuous' },
            cost: { id: 'cost', field: 'cost', label: 'Cost', display: 'continuous' },
        },
    };
    const plan = compileWorksheet(spec);
    const result = await executePlan(plan, reference([
        { category: 'a', region: 'East', sales: 3, cost: 1 },
        { category: 'a', region: 'North', sales: 2, cost: null },
        { category: 'a', region: 'West', sales: 1, cost: 8 },
    ]));
    const m = buildModel(plan, result);
    const grid = await worksheetImageGrid(m, result, lightTheme, 'svg');
    const west = lightTheme.category[2];
    assert.equal(grid.charts.length, 2);
    for (const chart of grid.charts) {
        // One legend swatch and three rectangles for a singleton box (two caps and the body).
        const count = (color: string) => Array.from(chart.data.matchAll(/<path [^>]+fill="([^"]+)"[^>]*>/g))
            .filter(match => match[1] === color).length;
        assert.equal(count(west), 4);
        assert.equal(count(lightTheme.category[1]), chart.rowIndex === 0 ? 4 : 1);
        assert.ok(labels(chart.data).includes('North'));
    }
});

test('an empty repeated measure keeps its title in the sheet and exports an empty cell next to the valid image', async () => {
    for (const scaleScope of ['shared', 'pane'] as const) for (const transpose of [false, true]) {
        const values = concat(field('sales'), field('cost')), categories = field('category');
        const plan = compileWorksheet({
            ...matrix, mark: 'boxplot', color: 'region', scaleScope,
            rows: transpose ? categories : values, columns: transpose ? values : categories,
            instances: {
                ...fields(['region', 'category'], {}),
                sales: { id: 'sales', field: 'sales', label: 'Sales', display: 'continuous' },
                cost: { id: 'cost', field: 'cost', label: 'Cost', display: 'continuous' },
            },
        });
        const result = await executePlan(plan, reference(rows.map(row => ({ ...row, cost: null }))));
        const m = buildModel(plan, result);
        const grid = await worksheetImageGrid(m, result, lightTheme, 'svg');
        assert.deepEqual([grid.nRows, grid.nCols], transpose ? [1, 2] : [2, 1]);
        assert.ok(labels(grid.charts[0].data).includes('Sales'));
        assert.deepEqual(labels(grid.charts[1].data), [m.format.words.empty]);
        assert.ok(labels(grid.combinedData).includes('Sales'));
        assert.ok(labels(grid.combinedData).includes('Cost'));
    }
});

test('an empty repeated numeric grouping field keeps its axis title and empty exported cell', async () => {
    const spec: WorksheetSpec = {
        ...matrix, mark: 'boxplot', rows: field('profit'), color: undefined, shareRawRows: true,
        instances: Object.fromEntries(['profit', 'sales', 'cost'].map(id => [id, { id, field: id, label: id, display: 'continuous' as const }])),
    };
    for (const scaleScope of ['shared', 'pane'] as const) {
        const plan = compileWorksheet({ ...spec, scaleScope });
        const result = await executePlan(plan, reference(rows.map(row => ({ ...row, cost: null }))));
        const m = buildModel(plan, result);
        const grid = await worksheetImageGrid(m, result, lightTheme, 'svg');
        assert.deepEqual([grid.nRows, grid.nCols], [1, 2]);
        assert.equal(m.panes.length, 1);
        assert.deepEqual(labels(grid.charts[1].data), [m.format.words.empty]);
        assert.ok(labels(grid.combinedData).includes('sales'));
        assert.ok(labels(grid.combinedData).includes('cost'));
    }
});

test('a repeated cell export respects local box slots when Size repeats a group axis', async () => {
    const plan = compileWorksheet({
        ...matrix, mark: 'boxplot', rows: field('profit'), color: 'region', size: 'sales', shareRawRows: true,
        instances: {
            ...fields(['region']),
            ...Object.fromEntries(['profit', 'sales', 'cost'].map(id => [id, { id, field: id, label: id, display: 'continuous' as const }])),
        },
    });
    const result = await executePlan(plan, reference(rows));
    const full = buildModel(plan, result);
    const cell = buildModel({ ...plan, columns: [plan.columns[0]], bindings: [plan.bindings[0]] }, result, { width: 0, height: 0, boxSource: full });
    assert.equal(full.boxSlots, undefined);
    assert.deepEqual(cell.panes[0].marks.map(m => m.slot), full.panes[0].marks.map(m => m.slot));
});

test('repeated boxes keep the shared group range and step when a cell has fewer valid groups', async () => {
    const plan = compileWorksheet({
        ...matrix, mark: 'boxplot', columns: field('sales'), color: undefined, shareRawRows: true,
        instances: Object.fromEntries(['profit', 'weight', 'sales'].map(id => [id, { id, field: id, label: id, display: 'continuous' as const }])),
    });
    const result = await executePlan(plan, reference([...rows, { profit: 12, sales: 11, weight: null, cost: 6 }]));
    const full = buildModel(plan, result);
    const cell = buildModel({ ...plan, rows: [plan.rows[1]], bindings: [plan.bindings[1]] }, result, { width: 0, height: 0, boxSource: full });
    assert.deepEqual(cell.columns.leaves[0].scale!.domain, full.columns.leaves[0].scale!.domain);
    assert.equal(cell.columns.leaves[0].scale!.step, full.columns.leaves[0].scale!.step);
});

test('fractional repeated plots keep exact coordinates inside integral SVG cell boundaries', async () => {
    const plan = compileWorksheet({ ...repeated, rows: matrix.rows, size: 'profit', opacity: 'weight', shape: 'region' });
    const results = await executePlan(plan, reference(repeatedRows));
    const { frame } = buildModel(plan, results);
    const model = buildModel(plan, results, { width: frame.left + 501 + frame.right, height: frame.top + 337 + frame.bottom });
    const grid = await worksheetImageGrid(model, results, lightTheme, 'svg');
    assert.equal(grid.charts.length, 10);
    for (const cell of grid.charts) {
        const body = plot(cell.data);
        assert.ok(Math.abs(body.width - model.columns.size / 5) < 1e-6);
        assert.ok(Math.abs(body.height - model.rows.size / 2) < 1e-6);
        assert.ok(Number.isInteger(cell.width) && Number.isInteger(cell.height));
        assert.ok(cell.data.includes(`width="${cell.width}" height="${cell.height}"`));
        assert.equal(symbols(cell.data), repeatedRows.length);
    }
});

test('split text images keep the capped widths of two sparse bin branches', async () => {
    const spec: WorksheetSpec = {
        kind: 'worksheet', specVersion: 2, mark: 'text', text: 'sum',
        columns: concat(field('x'), field('y')), rows: field('category'),
        instances: {
            ...fields(['category'], { sum: ['value', 'sum'] }),
            x: { id: 'x', field: 'x', display: 'continuous', label: 'X', scale: 'bin' },
            y: { id: 'y', field: 'y', display: 'continuous', label: 'Y', scale: 'bin' },
        },
    };
    const plan = compileWorksheet(spec);
    const rows = [0, 1, 600].map(n => ({ x: [n, n + 1], y: [n, n + 1], value: 12345, category: 'A' }));
    const results = await executePlan(plan, reference(rows));
    const m = buildModel(plan, results);
    assert.ok(m.width <= 64_000);
    const grid = await worksheetImageGrid(m, results, lightTheme, 'svg');
    assert.equal(grid.charts.length, 2);
    for (const cell of grid.charts) {
        const body = plot(cell.data);
        assert.ok(Math.abs(body.width - m.columns.groups[cell.colIndex].size) < 1e-6,
            `exported ${body.width}px instead of ${m.columns.groups[cell.colIndex].size}px`);
    }
});

test('a repeated sparse time group keeps its slot when the image contains only one cell', async () => {
    const plan = compileWorksheet({
        ...matrix, mark: 'boxplot', columns: field('category'), color: 'month', shareRawRows: true,
        instances: {
            ...fields(['category']),
            ...Object.fromEntries(['profit', 'weight'].map(id => [id, { id, field: id, label: id, display: 'continuous' as const }])),
            month: { id: 'month', field: 'month', label: 'Month', scale: 'time', display: 'continuous', dimension: true },
        },
    });
    const data = Array.from({ length: 12 }, (_, i) => ({
        category: 'A', month: Date.UTC(2024, i, 1), profit: i === 11 ? null : i, weight: i === 0 ? null : i,
    }));
    const result = await executePlan(plan, reference(data));
    const full = buildModel(plan, result);
    assert.equal(full.boxSlotCount, 12);
    for (const i of [0, 1]) {
        const cell = buildModel({ ...plan, rows: [plan.rows[i]], bindings: [plan.bindings[i]] }, result, { width: 0, height: 0, boxSource: full });
        assert.deepEqual(cell.panes[0].marks.map(m => m.slot), Array.from({ length: 11 }, (_, k) => [k + i, 12]));
    }
    const grid = await worksheetImageGrid(full, result, lightTheme, 'svg');
    assert.deepEqual([grid.nRows, grid.nCols], [2, 1]);
    for (const chart of grid.charts) assert.doesNotMatch(chart.data, /NaN|Infinity/);
});
