import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resultTables, tableToCSV } from '../src/export';
import { compileWorksheet, executePlan } from '../src/compiler';
import { field, type WorksheetSpec } from '../src/types';
import { fields, fullScene, model, reference } from './helpers';

const pie: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, instances: fields(['category', 'region'], { sum: ['value', 'sum'] }),
    mark: 'arc', color: 'category', angle: 'sum', rows: { kind: 'empty' }, columns: { kind: 'empty' },
};
const rows = (values: (number | null)[]) => values.map((value, i) => ({ category: String.fromCharCode(65 + i), value }));
const turns = async (values: (number | null)[], stack?: WorksheetSpec['stack']) =>
    (await model({ ...pie, stack }, rows(values))).panes[0].marks.map(m => [m.start, m.end]);

test('negative and positive angles meet at zero on the signed scale and preserve their original values', async () => {
    const data = rows([5, -2, 1]);
    const m = await model(pie, data);
    // Vega-Lite theta domain [-2, 6], so the shared origin is 1/4 of a turn.
    assert.deepEqual(await turns([5, -2, 1]), [[2 / 8, 7 / 8], [0, 2 / 8], [7 / 8, 1]]);
    const slices = fullScene(m).items.filter(p => p.selection);
    assert.equal(slices.length, 3);
    assert.equal(new Set(slices.map(p => p.path)).size, 3);
    assert.equal(slices[1].selection!.values.__ws_sum, -2);
    assert.match(slices[1].tooltip!, /SUM: -2/);
    for (const [i, share] of ['62.5%', '25%', '12.5%'].entries()) {
        assert.ok(slices[i].tooltip!.includes('Share of absolute total (8): ' + share));
    }
    const plan = compileWorksheet(pie);
    assert.equal(tableToCSV(resultTables(plan, await executePlan(plan, reference(data)))[0]), 'category,SUM\nA,5\nB,-2\nC,1');
});

test('sign, normalized magnitudes and separate facet totals preserve every sector', async () => {
    assert.deepEqual(await turns([-5, -2, -1]), [[3 / 8, 1], [1 / 8, 3 / 8], [0, 1 / 8]]);
    assert.deepEqual(await turns([5, -2, 1], 'normalize'), [[0, 5 / 8], [5 / 8, 7 / 8], [7 / 8, 1]]);
    assert.deepEqual(await turns([5, -2, 1], 'center'), await turns([5, -2, 1], 'normalize'));
    const m = await model({ ...pie, rows: field('region') }, [
        ...rows([5, -2, 1]).map(row => ({ ...row, region: 'East' })),
        ...rows([-100]).map(row => ({ ...row, region: 'West' })),
    ]);
    const byRegion = (region: string) => m.panes.flatMap(p => p.marks).filter(k => k.record.region === region);
    assert.deepEqual(byRegion('East').map(k => k.magnitudeTotal), [8, 8, 8]);
    assert.deepEqual(byRegion('West').map(k => [k.start, k.end]), [[0, 1]]);
});

test('zero has no angular width, and a missing value has no angle or fraction', async () => {
    const m = await model(pie, rows([0, -2, null]));
    const slices = fullScene(m).items.filter(p => p.selection);
    assert.equal(slices.length, 2);
    assert.equal(slices[0].path, 'M0,0Z');
    assert.match(slices[0].tooltip!, /0%$/);
    assert.equal(slices[1].selection!.values.__ws_sum, -2);
    assert.equal(m.colors.length, 3);
    const zero = fullScene(await model(pie, rows([0, 0]))).items.filter(p => p.selection);
    assert.equal(zero.length, 2);
    assert.ok(zero.every(p => p.path === 'M0,0Z' && !/NaN|Infinity|%/.test(p.tooltip!)));
});
