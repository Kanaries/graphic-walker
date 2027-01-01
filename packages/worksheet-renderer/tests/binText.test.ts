import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileWorksheet, executePlan } from '../src/compiler';
import { lightTheme } from '../src/color';
import { worksheetImageScene, worksheetImageSize } from '../src/imageExport';
import { resultTables, tableToCSV } from '../src/export';
import { metrics, scaleInsets, textWidth } from '../src/layout';
import { buildModel } from '../src/model';
import { buildScene, type Primitive } from '../src/scene';
import { concat, field, nest, type WorksheetSpec } from '../src/types';
import { position } from '../src/warp';
import { fields, fullScene, near, reference, type Model } from './helpers';

const table: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, mark: 'text', text: 'sum',
    columns: nest(field('region'), field('bin')), rows: field('category'),
    instances: {
        ...fields(['region', 'category'], { sum: ['value', 'sum'] }),
        bin: { id: 'bin', field: 'bin', display: 'continuous', label: 'Bin', scale: 'bin' },
        other: { id: 'other', field: 'other', display: 'continuous', label: 'Other', scale: 'bin' },
    },
};
const bins = Array.from({ length: 10 }, (_, i) => [i * 10, i * 10 + 10]);
const dense = ['East', 'West', 'North'].flatMap(region => ['A', 'B'].flatMap(category =>
    bins.map(bin => ({ region, category, bin, value: 12345 }))));
const marks = (model: Model) => fullScene(model).items.filter(p => p.selection);
const bounds = (p: Primitive) => {
    const width = textWidth(p.text!, p.fontSize);
    const x = p.x - (p.align === 'left' ? 0 : p.align === 'right' ? width : width / 2);
    const center = p.y + (p.dy ?? 0) - .36 * p.fontSize!;
    return { x, right: x + width, top: center - p.fontSize! / 2, bottom: center + p.fontSize! / 2 };
};
function checkTable(m: Model, count: number, expected = '12,345') {
    const items = marks(m);
    assert.equal(items.length, count);
    for (const [i, p] of items.entries()) {
        assert.equal(p.kind, 'text');
        assert.equal(p.text, expected);
        assert.ok(p.tooltip!.includes(expected) && p.selection!.predicates.some(v => v.field === 'bin'));
        const pane = m.paneIndex.get(p.selection!.paneId)!;
        const a = bounds(p);
        assert.ok(a.x >= m.frame.left + pane.column.offset - 1e-6 && a.right <= m.frame.left + pane.column.offset + pane.column.size + 1e-6);
        assert.ok(a.top >= m.frame.top + pane.row.offset - 1e-6 && a.bottom <= m.frame.top + pane.row.offset + pane.row.size + 1e-6);
        for (const other of items.slice(i + 1)) {
            const b = bounds(other);
            assert.ok(a.right + 1 <= b.x || b.right + 1 <= a.x || a.bottom + 1 <= b.top || b.bottom + 1 <= a.top,
                'text bounds overlap: ' + JSON.stringify([a, b]));
        }
    }
}

for (const transpose of [false, true]) {
    const spec = transpose ? { ...table, rows: table.columns, columns: table.rows } : table;
    for (const mode of ['natural', 'stretch', 'fit'] as const) {
        test(`dense binned text keeps full labels in narrow ${mode} facets, transpose=${transpose}`, async () => {
            const plan = compileWorksheet({ ...spec, ...(mode === 'natural' ? {} : { [mode]: 'both' }) });
            const results = await executePlan(plan, reference([...dense].reverse()));
            const csv = resultTables(plan, results).map(tableToCSV);
            const m = buildModel(plan, results, { width: 112, height: 96, scrollbar: 14 });
            checkTable(m, dense.length);
            const axis = transpose ? m.rows : m.columns;
            assert.equal(axis.leaves.length, 3);
            assert.equal(axis.leaves[0].kind, 'continuous');
            assert.deepEqual(axis.leaves[0].scale!.domain, [0, 90]);
            const end = buildScene(m, {
                x: Math.max(0, m.width - 240), y: Math.max(0, m.height - 150), width: 240, height: 150,
            });
            assert.ok(end.items.some(p => p.selection && p.text === '12,345'));
            assert.deepEqual(resultTables(plan, results).map(tableToCSV), csv);
            assert.equal(csv[0].split('\n').length, dense.length + 1);
        });
    }
}

test('a horizontal scrollbar takes space only in an overflowing fitted viewport', async () => {
    const plan = compileWorksheet({ ...table, fit: 'both' });
    const results = await executePlan(plan, reference(dense));
    const target = { width: 350, height: 198 };
    const original = buildModel(plan, results, target);
    assert.ok(original.width > target.width);
    for (const scrollbar of [14, 0, 22]) {
        const live = buildModel(plan, results, { ...target, scrollbar });
        assert.equal(live.width, original.width);
        assert.ok(near(live.height, target.height - scrollbar, 1e-6));
        assert.deepEqual(worksheetImageSize(live, lightTheme), worksheetImageSize(original, lightTheme));
        assert.equal(worksheetImageScene(live, lightTheme).items.filter(p => p.selection).length, dense.length);
        checkTable(live, dense.length);
        const wide = buildModel(plan, results, { ...target, width: original.width + 1, scrollbar });
        assert.ok(near(wide.height, target.height, 1e-6));
    }
});

test('fit height reserves a horizontal scrollbar for a naturally wide sheet', async () => {
    const plan = compileWorksheet({ ...table, fit: 'height' });
    const results = await executePlan(plan, reference(dense));
    const target = { width: 350, height: 198 };
    const overlay = buildModel(plan, results, target);
    const classic = buildModel(plan, results, { ...target, scrollbar: 15 });
    assert.equal(classic.width, overlay.width);
    assert.equal(classic.height, target.height - 15);
    assert.deepEqual(worksheetImageSize(classic, lightTheme), worksheetImageSize(overlay, lightTheme));
    const wide = buildModel(plan, results, { ...target, width: classic.width, scrollbar: 15 });
    assert.equal(wide.height, target.height);
    checkTable(classic, dense.length);
});

test('fitting with classic scrollbars preserves minimum row heights and zoom', async () => {
    const plan = compileWorksheet({ ...table, fit: 'both' });
    const results = await executePlan(plan, reference(dense));
    const target = { width: 350, height: 108, scrollbar: 14 };
    const live = buildModel(plan, results, target);
    assert.ok(live.height > target.height);
    checkTable(live, dense.length);
    const key = live.columns.leaves[0].scale!.key!;
    const zoomed = buildModel(plan, results, { ...target, height: 198 }, undefined, { [key]: [20, 70] });
    assert.ok(near(zoomed.height, 184, 1e-6));
    assert.equal(marks(zoomed).length, 36);
    const image = worksheetImageScene(zoomed, lightTheme);
    assert.equal(image.height, 198);
    assert.equal(image.items.filter(p => p.selection).length, 36);
});

test('fewer Y ticks must not switch off the horizontal scrollbar that shortened the scale', async () => {
    const plan = compileWorksheet({ ...table, columns: field('bin'), rows: field('sum'), fit: 'both' });
    const source = bins.map((bin, i) => ({ bin, value: 1250 * i / 9 }));
    const results = await executePlan(plan, reference(source));
    const height = 180;
    const natural = buildModel(plan, results, { width: 140, height });
    const width = natural.width - 1;
    const overlay = buildModel(plan, results, { width, height });
    const classic = buildModel(plan, results, { width, height, scrollbar: 14 });
    assert.ok(overlay.width > width);
    assert.equal(classic.width, overlay.width);
    assert.equal(classic.height, height - 14);
    assert.deepEqual(worksheetImageSize(classic, lightTheme), worksheetImageSize(overlay, lightTheme));
});

test('two binned text axes use real lower bounds and independent observed gaps on logarithmic and linear scales', async () => {
    const spec: WorksheetSpec = { ...table, rows: field('other'), scaleScope: 'pane', stretch: 'both', scales: { columns: { type: 'log' } } };
    const data = ['East', 'West'].flatMap(region => [1, 2, 5, 7, 8, 10].flatMap(low =>
        [0, 1, 2, 5, 8, 10].map(y => ({ region, bin: [low, low + 1], other: [y, y + 1], value: 12345 }))));
    const plan = compileWorksheet(spec);
    const results = await executePlan(plan, reference(data));
    const m = buildModel(plan, results, { width: 320, height: 128 });
    checkTable(m, data.length);
    for (const p of marks(m)) {
        const pane = m.paneIndex.get(p.selection!.paneId)!;
        for (const [axis, field] of [[pane.xAxis!, 'bin'], [pane.yAxis!, 'other']] as const) {
            const { start, end } = scaleInsets(axis);
            const fraction = position(axis.scale!.domain, p.selection!.values[field][0], axis.scale!.type);
            const at = start + (axis.size - start - end) * fraction;
            assert.ok(near(field === 'bin' ? p.x - m.frame.left - axis.offset : m.frame.top + axis.offset + axis.size - p.y + p.fontSize! * .36, at, 1e-6));
        }
    }
});

test('font size and custom formatting determine the minimum for a narrow vertical text table', async () => {
    const spec: WorksheetSpec = {
        ...table, columns: table.rows, rows: table.columns, fit: 'both',
        size: 'sum', scales: { size: { range: [24, 24] } }, scaleScope: 'pane',
    };
    const plan = compileWorksheet(spec);
    const values = await executePlan(plan, reference(dense));
    const suffix = (n: number) => n + ' 万元';
    const m = buildModel(plan, values, { width: 160, height: 88 }, { number: suffix, tick: String });
    checkTable(m, dense.length, suffix(12345));
    for (const p of marks(m)) {
        assert.equal(p.fontSize, 24);
        const axis = m.paneIndex.get(p.selection!.paneId)!.yAxis!;
        const { start, end } = scaleInsets(axis);
        const anchor = m.frame.top + axis.offset + axis.size - start - (axis.size - start - end) * p.selection!.values.bin[0] / 90;
        assert.ok(near(p.y - .36 * p.fontSize!, anchor, 1e-6));
        // Include the descenders below the shifted baseline, not just the anchor.
        assert.ok(p.y + (p.dy ?? 0) + .2 * p.fontSize! <= m.frame.top + axis.offset + axis.size);
    }
});

test('zooming far out cannot move the bins, stack text, or drop hover targets', async () => {
    const spec: WorksheetSpec = { ...table, columns: field('bin') };
    const plan = compileWorksheet(spec);
    const source = dense.slice(0, 10);
    const result = await executePlan(plan, reference(source));
    const home = buildModel(plan, result);
    const key = home.columns.leaves[0].scale!.key!;
    const far = buildModel(plan, result, undefined, undefined, { [key]: [-450, 540] });
    const items = marks(far);
    assert.equal(far.width, home.width);
    assert.equal(items.length, source.length);
    assert.ok(items.every(p => p.tooltip!.includes('12,345')));
    for (const [i, p] of items.entries()) {
        assert.deepEqual(p.selection!.values.bin, source[i].bin);
        if (p.kind !== 'text') continue;
        for (const q of items.slice(i + 1)) if (q.kind === 'text') assert.ok(bounds(p).right + 1 <= bounds(q).x);
    }
    checkTable(buildModel(plan, result), source.length);
});

test('a near-coincident pair cannot inflate the table or abbreviate distant neighbours', async () => {
    const spec: WorksheetSpec = { ...table, columns: field('bin') };
    const plan = compileWorksheet(spec);
    const source = [0, .0000001, 10, 20].map(n => ({ bin: [n, n + .0000001], category: 'A', value: 12345 }));
    const result = await executePlan(plan, reference(source));
    const m = buildModel(plan, result);
    const items = marks(m);
    assert.ok(m.width < 2000 && items.every(p => Number.isFinite(p.x)));
    assert.equal(items.length, 4);
    assert.ok(items.every(p => p.tooltip!.includes('12,345')));
    assert.ok(items.slice(0, 2).every(p => p.text !== '12,345'));
    assert.ok(items.slice(2).every(p => p.text === '12,345'));
});

test('many horizontal facets stay complete when a scaled PNG and a full SVG both fit', async () => {
    const source = Array.from({ length: 45 }, (_, i) => dense.slice(0, 10).map(row => ({ ...row, region: 'R' + i }))).flat();
    const plan = compileWorksheet(table);
    const m = buildModel(plan, await executePlan(plan, reference(source)));
    assert.ok(m.width < 64_000 && m.width * m.height < 100_000_000);
    assert.equal(marks(m).filter(p => p.text === '12,345').length, source.length);
});

test('automatic width growth leaves a tall sparse sheet exportable and preserves interaction', async () => {
    const source = Array.from({ length: 1000 }, (_, i) => ({
        region: 'R' + i % 10, bin: bins[Math.floor(i / 10) % 10], category: 'C' + i, value: 12345,
    }));
    source.push(...bins.slice(1).map(bin => ({ ...source[0], bin })));
    const plan = compileWorksheet(table);
    const m = buildModel(plan, await executePlan(plan, reference(source)));
    assert.ok(m.width * m.height <= 100_000_000);
    assert.ok(m.width < 64_000 && m.height < 64_000);
    assert.equal(marks(m).filter(p => p.tooltip!.includes('12,345')).length, source.length);
});

test('nearly coincident starts in separate rows do not compete for label width', async () => {
    const plan = compileWorksheet(table);
    const source = [0, .0000001, 10, 20].map((n, i) => ({
        region: 'East', category: 'C' + i, bin: [n, n + .0000001], value: 12345,
    }));
    const m = buildModel(plan, await executePlan(plan, reference(source)));
    assert.equal(m.columns.size, 200);
    checkTable(m, source.length);
});

test('a blank cell beside a populated bin does not shorten that value', async () => {
    const plan = compileWorksheet(table);
    const source = [0, .0001, 10, 20].map((n, i) => ({
        region: 'East', category: 'A', bin: [n, n + .0001], value: i === 1 ? null : 12345,
    }));
    const m = buildModel(plan, await executePlan(plan, reference(source)));
    checkTable(m, 3);
});

for (const transpose of [false, true]) {
    const spec = transpose ? { ...table, rows: table.columns, columns: table.rows } : table;
    test(`sparse pairs share a dense bin axis without losing leading, interior or trailing digits, transpose=${transpose}`, async () => {
        const source = [bins, bins.slice(4, 6), bins.slice(0, 2), bins.slice(-2)]
            .flatMap((row, index) => row.map(bin => ({ region: 'East', category: 'C' + index, bin, value: 12345 })));
        const plan = compileWorksheet({ ...spec, stretch: 'both' });
        const result = await executePlan(plan, reference(source));
        const full = buildModel(plan, await executePlan(plan, reference(source.slice(0, 10))), { width: 550, height: 195 });
        const m = buildModel(plan, result, { width: 550, height: 195 });
        const axis = transpose ? 'rows' : 'columns';
        assert.equal(m[axis].size, full[axis].size);
        checkTable(m, source.length);
    });

    test(`a long gap after adjacent bins still reserves full text at ordinary bin steps, transpose=${transpose}`, async () => {
        for (const last of [9, 39]) {
            const source = [0, 1, last].map(n => ({ region: 'East', category: 'A', bin: [n * 10, n * 10 + 10], value: 12345 }));
            const plan = compileWorksheet({ ...spec, fit: 'both' });
            const m = buildModel(plan, await executePlan(plan, reference(source)), { width: 250, height: 145 });
            checkTable(m, source.length);
            const [first, next, end] = marks(m);
            const key = transpose ? 'y' : 'x';
            assert.ok(near((end[key] - first[key]) / (next[key] - first[key]), last, 1e-6));
        }
    });

    test(`only the binned branch gets a larger slot in a concatenated text chart, transpose=${transpose}`, async () => {
        const axis = transpose ? 'rows' : 'columns';
        const step = transpose ? metrics.bandHeight : metrics.textCellWidth;
        for (const mode of ['natural', 'stretch', 'fit'] as const) {
            const plan = compileWorksheet({
                ...spec, [axis]: concat(field('bin'), field('region')),
                ...(mode === 'natural' ? {} : { [mode]: 'both' }),
            });
            const m = buildModel(plan, await executePlan(plan, reference(dense)), { width: 320, height: 160 });
            const leaves = m[axis].leaves;
            const regions = leaves.filter(l => l.branch.position?.id === 'region');
            assert.equal(regions.length, 3);
            assert.ok(regions.every(l => mode === 'fit' ? l.size <= step : l.size === step), mode + ': ' + regions.map(l => l.size));
            const bin = leaves.find(l => l.branch.position?.id === 'bin')!;
            assert.ok(bin.size > (transpose ? 120 : 400));
            const all = marks(m);
            const items = all.filter(p => p.selection!.predicates.some(v => v.field === 'bin'));
            assert.equal(items.length, 20);
            assert.ok(items.every(p => p.text === '37,035'));
            const cells = all.filter(p => p.selection!.predicates.some(v => v.field === 'region'));
            assert.equal(cells.length, 6);
            assert.ok(cells.every(p => p.text === '123,450'), 'the neighbouring table lost its label');
            assert.ok(regions.every(l => l.size >= (transpose ? metrics.fontSize * 1.2 : textWidth('123,450'))));
            assert.ok(near(m[axis].size, bin.size + regions.reduce((v, l) => v + l.size, 0)));
        }
    });
}

for (const mode of ['fit', 'stretch'] as const) {
    test(`two continuous branches can share spare space without forcing a scrollbar in ${mode}`, async () => {
        const spec: WorksheetSpec = { ...table, [mode]: 'both', columns: concat(field('bin'), field('other')) };
        const source = dense.slice(0, 10).map((d, i) => ({ ...d, other: i < 5 ? [0, 1] : [1, 2] }));
        const plan = compileWorksheet(spec);
        const result = await executePlan(plan, reference(source));
        const target = { width: 790, height: 180 };
        const m = buildModel(plan, result, target);
        const [first, second] = m.columns.leaves;
        assert.ok(first.size > 2 * second.size && second.size >= metrics.slotMinWidth);
        assert.ok(near(m.width, target.width, 1e-6), `unexpected scroll for ${m.width}px in ${target.width}px`);
        assert.equal(marks(m).filter(p => p.text === '12,345').length, 10);
        assert.equal(marks(m).filter(p => p.text === '61,725').length, 2);
    });
}
