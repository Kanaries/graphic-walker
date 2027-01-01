import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { resultTables, tableToCSV } from '../src/export';
import { displayValue, isBin, planQueryKey, typed, valueKey } from '../src/keys';
import { buildModel } from '../src/model';
import { field, nest, type Value, type WorksheetSpec } from '../src/types';
import { exportVegaSpec, sceneToSVG } from '../src/vegaBackend';
import { fields, fullScene, model, reference } from './helpers';

const base: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, instances: fields(['group', 'id'], { sales: ['value', 'sum'] }),
    rows: field('id'), columns: field('sales'), mark: 'bar',
};
const high = 9007199254740993n;
const members: Value[] = [
    { id: high }, { id: high - 1n }, { id: String(high) }, { id: `${high}n` }, { id: 1 }, '{"id":1}',
    [1n, 2n], ['1n', '2n'], [1, 2], '[1,2]', [], '[]', [true, null], { nested: [false, { id: high }] },
    { when: new Date(1) }, { when: new Date(2) }, new Date(1), new Date(2), null,
];

test('discrete members keep their types, including copies, bins and object-like strings', () => {
    assert.deepEqual(typed([1, 2]), ['range', '1|2']);
    assert.deepEqual(typed(new Date(1)), ['time', 1]);
    assert.deepEqual(typed(high), ['bigint', String(high)]);
    assert.equal(isBin([1n, 2n]), false);
    assert.equal(isBin([]), false);
    assert.equal(new Set(members.map(valueKey)).size, members.length);
    assert.equal(new Set(members.map(displayValue)).size, members.length);
    assert.deepEqual(structuredClone(members).map(valueKey), members.map(valueKey));
    assert.notEqual(valueKey({ x: [null] }), valueKey({ x: [undefined] }));
    assert.notEqual(valueKey({ x: new Date(1) }), valueKey({ x: new Date(1).toISOString() }));
    assert.notEqual(valueKey({ x: NaN }), valueKey({ x: null }));
});

test('standalone filters refresh on a change of member type without rewriting the request', () => {
    const keys = members.map(member => {
        const plan = compileWorksheet({ ...base, filters: [{ field: 'id', values: [member] }] });
        const key = planQueryKey(plan);
        const step = plan.tasks[0].payload.workflow[0];
        assert.ok(step.type === 'filter');
        assert.deepEqual(step.filters[0].rule.value, [member]);
        return key;
    });
    assert.equal(new Set(keys).size, members.length);
});

test('axes, marks and selection predicates refer to the original members', async () => {
    const rows = members.map((id, i) => ({ id, value: i + 1 }));
    const sheet = await model(base, rows.concat(structuredClone(rows)));
    assert.equal(sheet.rows.leaves.length, members.length);
    const marks = fullScene(sheet).items.filter(item => item.selection);
    assert.equal(new Set(marks.map(m => m.selection!.id)).size, members.length);
    for (const [i, id] of members.entries()) {
        const mark = marks.find(m => m.selection!.values.__ws_sales === 2 * (i + 1))!;
        assert.deepEqual(mark.selection!.predicates, [{ field: 'id', value: id }]);
        assert.deepEqual(mark.selection!.values.id, id);
        if (id !== null) assert.ok(mark.tooltip!.includes(displayValue(id)), mark.tooltip);
    }
});

test('structured members split facets and color legends without multiplying equal copies', async () => {
    const ids = [{ id: 1n }, { id: '1n' }, []];
    const rows = ids.flatMap(group => ids.map(id => ({ group, id, value: 3 })));
    const sheet = await model({ ...base, rows: nest(field('group'), field('id')), color: 'id' }, rows.concat(structuredClone(rows)));
    assert.equal(sheet.rows.groups.length, 3);
    assert.equal(sheet.rows.leaves.length, 9);
    assert.equal(sheet.colors.length, 3);
    assert.equal(new Set(fullScene(sheet).items.filter(m => m.selection).map(m => m.selection!.id)).size, 9);
});

test('exports retain structured labels, raw records and CSV quoting without exposing interaction data', async () => {
    const rows = [{ id: { id: 1n }, value: 3 }, { id: { id: '1n' }, value: 5 }, { id: [], value: 2 }, { id: [1n, 2n], value: 4 }];
    const plan = compileWorksheet(base);
    const results = await executePlan(plan, reference(rows));
    const [table] = resultTables(plan, results);
    assert.deepEqual(table.rows.map(r => r.id), rows.map(r => r.id));
    assert.equal(tableToCSV(table), 'id,SALES\n"{""id"":1n}",3\n"{""id"":""1n""}",5\n[],2\n"[1n,2n]",4');
    const scene = fullScene(buildModel(plan, results));
    assert.doesNotThrow(() => JSON.stringify(exportVegaSpec(scene)));
    const svg = await sceneToSVG(scene);
    assert.match(svg, /\[1n,2n\]/);
    assert.doesNotMatch(svg, /\[object Object\]/);
});

test('long row and column headers keep the distinct ends of nested identifiers', async () => {
    const rows = [high, high - 1n].map(id => ({ id: { group: { members: [id] } }, value: 2 }));
    for (const spec of [base, { ...base, rows: field('sales'), columns: field('id') }]) {
        const headers = fullScene(await model(spec, rows)).items.filter(p => p.layer !== 'body' && p.tooltip?.startsWith('id: '));
        assert.equal(headers.length, 2);
        assert.equal(new Set(headers.map(p => p.text)).size, 2);
        assert.ok(headers.every(p => p.tooltip!.includes('900719925474099')));
    }
});

test('a literal JSON-like string keeps its own CSV value without hiding an array or object in the same column', () => {
    const columns = [{ key: 'id', label: 'id' }];
    const rows = ['[]', [], '{"id":1}', { id: 1 }].map(id => ({ id }));
    assert.equal(new Set(tableToCSV({ columns, rows }).split('\n')).size, 5);
    assert.equal(tableToCSV({ columns, rows: [{ id: '[]' }] }), 'id\n[]');
});

test('unsupported classes and cycles cannot silently group as empty records', () => {
    const cycle: Record<string, Value> = {};
    cycle.self = cycle;
    assert.throws(() => valueKey(cycle), /cyclic|circular/i);
    assert.throws(() => valueKey(new Map() as unknown as Value), /plain object/i);
});
