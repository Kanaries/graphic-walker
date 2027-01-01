import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { resultTables, tableToCSV } from '../src/export';
import { concat, field, nest, type Row, type WorksheetSpec } from '../src/types';
import { buildModel } from '../src/model';
import { fields, fullScene, reference } from './helpers';

const instances = { ...fields(['region', 'product', 'segment'], { sum: ['value', 'sum'], count: ['value', 'count'] }),
    value: { id: 'value', field: 'value', label: 'Value', display: 'continuous' as const } };
const base = { kind: 'worksheet' as const, specVersion: 2 as const, instances };
const rows: Row[] = [
    { region: 'East', product: 'a, "large"', segment: 's', value: 3 }, { region: 'East', product: 'a, "large"', segment: 't', value: 4 },
    { region: 'West', product: 'b', segment: 's', value: 5 }, { region: 'West', product: 'c', segment: 's', value: null },
];
const tables = async (spec: WorksheetSpec) => { const plan = compileWorksheet(spec); return resultTables(plan, await executePlan(plan, reference(rows))); };

test('the exported table holds the records behind the marks, columns in shelf order', async () => {
    const [table, ...rest] = await tables({ ...base, rows: nest(field('region'), field('product')), columns: concat(field('sum'), field('count')), mark: 'bar', color: 'segment' });
    assert.equal(rest.length, 0);
    // Rows first, then the color dimension, then the measures; not the alphabetical order of the query.
    assert.deepEqual(table.columns, [{ key: 'region', label: 'region' }, { key: 'product', label: 'product' }, { key: 'segment', label: 'segment' }, { key: '__ws_sum', label: 'SUM' }, { key: '__ws_count', label: 'COUNT' }]);
    assert.equal(table.rows.length, 4);
    assert.equal(tableToCSV(table), ['region,product,segment,SUM,COUNT', 'East,"a, ""large""",s,3,1', 'East,"a, ""large""",t,4,1', 'West,b,s,5,1', 'West,c,s,,0'].join('\n'));
});
test('queries that only order members are not exported, and a limit shows in the table', async () => {
    const spec: WorksheetSpec = { ...base, rows: nest(field('region'), field('product')), columns: field('sum'), mark: 'bar', color: 'segment',
        order: { product: { by: 'sum', direction: 'descending' } }, limit: { rows: 2, by: 'sum', direction: 'descending' } };
    assert.equal(compileWorksheet(spec).tasks.length, 2);
    const [table, ...rest] = await tables(spec);
    assert.equal(rest.length, 0);
    assert.deepEqual(table.rows.map(r => r.__ws_sum), [5, 4]);
});
test('a box plot exports its source rows, duplicates included, and bins are written as their bounds', async () => {
    const [table] = await tables({ ...base, rows: field('value'), columns: field('region'), mark: 'boxplot' });
    // The dimension leads although the values are on rows.
    assert.deepEqual(table.columns.map(c => c.label), ['region', 'Value']);
    assert.equal(table.rows.length, 4);
    assert.equal(tableToCSV({ columns: [{ key: 'bin', label: 'bin' }, { key: 'when', label: 'when' }], rows: [{ bin: [0, 23.5], when: new Date(Date.UTC(2024, 0, 2)) }] }), 'bin,when\n0 – 23.5,2024-01-02T00:00:00.000Z');
});

test('shared raw branches export one projection with repeated and missing values intact', async () => {
    const cost = { ...instances.value, id: 'cost', field: 'cost', label: 'Cost' };
    const spec: WorksheetSpec = { ...base, instances: { ...instances, cost }, shareRawRows: true,
        rows: concat(field('value'), field('cost')), columns: field('region'), mark: 'bar', color: 'segment', text: 'cost' };
    const plan = compileWorksheet(spec);
    const data = [{ ...rows[0], cost: 0 }, { ...rows[3], cost: 2 }, { ...rows[0], cost: 0 }];
    const result = resultTables(plan, await executePlan(plan, reference(data)));
    assert.equal(plan.tasks.length, 1);
    assert.equal(plan.bindings.length, 2);
    assert.deepEqual(plan.tasks[0].payload.workflow, [{ type: 'view', query: [{ op: 'raw', fields: ['region', 'segment', 'value', 'cost'] }] }]);
    assert.deepEqual(result.map(tableToCSV), ['region,segment,Value,Cost\nEast,s,3,0\nWest,s,,2\nEast,s,3,0']);
    assert.deepEqual(resultTables(plan, new Map()).map(tableToCSV), ['region,segment,Value,Cost']);
});

test('sharing source rows still checks the mark and rejects aggregated mark fields', () => {
    const spec: WorksheetSpec = { ...base, rows: field('value'), columns: field('region'), mark: 'bar', shareRawRows: true };
    assert.throws(() => compileWorksheet({ ...spec, rows: concat(field('value'), field('sum')) }), /unaggregated/);
    assert.throws(() => compileWorksheet({ ...spec, text: 'sum' }), /unaggregated/);
    const mixed = { ...spec, rows: concat(field('value'), field('product')) };
    // A repeated bar may now combine a value axis and a categorical cell.
    assert.doesNotThrow(() => compileWorksheet(mixed));
    assert.throws(() => compileWorksheet({ ...mixed, mark: 'area' }), /need one measure axis/);
});

for (const mark of ['bar', 'area'] as const) {
    test(`direct ${mark} queries preserve duplicate raw values on a continuous position axis`, async () => {
        const spec: WorksheetSpec = { ...base, mark, rows: field('value'), columns: field('date'), instances: {
            ...instances, date: { id: 'date', field: 'date', label: 'Date', display: 'continuous', scale: 'time' },
            x: { id: 'x', field: 'x', label: 'X', display: 'continuous' },
        } };
        for (const [x, y] of [['date', 'value'], ['value', 'date'], ['x', 'value']]) {
            const plan = compileWorksheet({ ...spec, columns: field(x), rows: field(y) });
            const fields = [x, y].sort();
            assert.deepEqual(plan.tasks[0].payload.workflow, [{ type: 'view', query: [{ op: 'raw', fields }] }]);
            const row = { date: '2024-01-01', x: 1, value: 10 };
            const results = await executePlan(plan, reference([row, row]));
            assert.deepEqual(buildModel(plan, results).panes[0].marks.map(m => [m.start, m.end]), [[0, 10], [10, 20]]);
            const [, first, second] = tableToCSV(resultTables(plan, results)[0]).split('\n');
            assert.ok(first && second === first);
        }
        assert.ok(!compileWorksheet({ ...spec, color: 'sum' }).tasks[0].raw);
        assert.ok(!compileWorksheet({ ...spec, instances: { ...spec.instances, value: { ...instances.value, dimension: true } } }).tasks[0].raw);
    });
}

test('raw bars and categorical cells share one exported table and preserve their own geometry', async () => {
    const spec: WorksheetSpec = { ...base, mark: 'bar', shareRawRows: true,
        rows: concat(field('value'), field('product')), columns: field('region') };
    const plan = compileWorksheet(spec);
    const results = await executePlan(plan, reference(rows));
    assert.equal(plan.tasks.length, 1);
    assert.deepEqual(plan.tasks[0].payload.workflow, [{ type: 'view', query: [{ op: 'raw', fields: ['region', 'product', 'value'] }] }]);
    assert.deepEqual(resultTables(plan, results).map(tableToCSV), ['region,product,Value\nEast,"a, ""large""",3\nEast,"a, ""large""",4\nWest,b,5\nWest,c,']);
    const m = buildModel(plan, results);
    const [values, products] = m.panes;
    assert.equal(m.panes.length, 2);
    assert.deepEqual(values.records, products.records);
    assert.equal(values.records.length, rows.length);
    const marks = fullScene(m).items.filter(p => p.selection);
    const bars = marks.filter(p => p.selection!.paneId === values.id);
    const cells = marks.filter(p => p.selection!.paneId === products.id);
    assert.deepEqual(bars.map(p => p.selection!.values.value), [3, 4, 5]);
    assert.equal(bars[0].x, bars[1].x);
    assert.equal(bars[1].y + bars[1].height!, bars[0].y);
    assert.deepEqual(cells.map(p => p.selection!.values.value), [3, 4, 5, null]);
    assert.deepEqual(cells.map(p => p.selection!.values.product), rows.map(r => r.product));
    assert.equal(cells[0].x, cells[1].x);
    assert.equal(cells[0].y, cells[1].y);
    assert.equal(cells[2].x, cells[3].x);
    assert.notEqual(cells[2].y, cells[3].y);
    assert.ok(cells.every(p => p.kind === 'rect' && p.height! > 0 && p.width! > 0));
});
