import type { IDataQueryPayload } from '../interfaces';
import { filterCacheKey } from '../utils';
import { rowsOf, sourceOf } from '../../tests/queryHelpers';
import { executeWorkflow } from './executeWorkflow';
import { runQuery } from './engine/query';

jest.mock('lodash-es', () => jest.requireActual('lodash'));

test('the cache keeps typed filter members distinct from JSON lookalikes and tag strings', () => {
    const members = [null, undefined, NaN, Infinity, -Infinity, 1, '1', BigInt(1), new Date(1), new Date(NaN), new Date(1).toISOString(),
        '@number:NaN', '@date:1', '@undefined', '@bigint:1', '@@date:1'];
    const keys = members.map(member => filterCacheKey({ rule: { type: 'one of', value: [member] } }));
    expect(new Set(keys).size).toBe(members.length);
    expect(filterCacheKey([new Date(1)])).toBe(filterCacheKey([new Date(1)]));
    expect(filterCacheKey([{ key: undefined }])).not.toBe(filterCacheKey([{}]));
    expect(filterCacheKey([{ key: null }])).not.toBe(filterCacheKey([{ key: NaN }]));
});

// A member chosen in a legend, a filter or the detail view has the type
// of the value in the record. Its printed form can itself be a member.
const rows = [null, 'null', '[1,2]', [1, 2], { key: 'A' }, '{"key":"A"}', [1, 2], 1, '1', false, 'false', '@[1,2]', '@@[1,2]']
    .map((value, id) => ({ id, value }));

describe.each(['one of', 'not in'] as const)('%s preserves the selected member types', type => {
    test.each([
        { selected: null, ids: [0] },
        { selected: 'null', ids: [1] },
        { selected: [1, 2], ids: [3, 6] },
        { selected: '[1,2]', ids: [2] },
        { selected: { key: 'A' }, ids: [4] },
        { selected: '{"key":"A"}', ids: [5] },
        { selected: 1, ids: [7] },
        { selected: false, ids: [9] },
        { selected: '@[1,2]', ids: [11] },
    ])('row and column queries agree for $selected', async ({ selected, ids }) => {
        const payload: IDataQueryPayload = {
            workflow: [{ type: 'filter', filters: [{ fid: 'value', rule: { type, value: [selected] } }] }],
        };
        const expected = rows.filter(row => ids.includes(row.id) === (type === 'one of')).map(row => row.id);
        const columnar = rowsOf(await runQuery(sourceOf(rows, ['id', 'value'], 3), payload));
        expect(columnar.map(row => row.id)).toEqual(expected);
        expect((await executeWorkflow(rows, payload)).map(row => row.id)).toEqual(expected);
    });
});
