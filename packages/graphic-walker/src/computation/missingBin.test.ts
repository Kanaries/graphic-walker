import type { IComputationFunction, IDataQueryPayload, IRow } from '../interfaces';
import { rowsOf, sourceOf } from '../../tests/queryHelpers';
import { profileQuantitativeField } from './index';
import { executeWorkflow } from './executeWorkflow';
import { runQuery } from './engine/query';

jest.mock('lodash-es', () => jest.requireActual('lodash'));

const bin: IDataQueryPayload = {
    workflow: [
        {
            type: 'transform',
            transform: [{ key: 'bucket', expression: { op: 'bin', as: 'bucket', num: 2, params: [{ type: 'field', value: 'x' }] } }],
        },
    ],
};
const rows = (input: IRow[]): IComputationFunction => (query) => executeWorkflow(input, query);
const columns = (input: IRow[]): IComputationFunction => {
    const names = [...new Set(input.flatMap((row) => Object.keys(row)))];
    const source = sourceOf(input, names, 2);
    return async (query) => rowsOf(await runQuery(source, query));
};

describe.each([['row', rows], ['column', columns]] as const)('%s engine', (_name, service) => {
    test('an absent field gives one null bin per record without adding the input field', async () => {
        const input = [{ id: 1 }, { id: 2 }, { id: 3 }];
        expect(await service(input)(bin)).toStrictEqual(input.map((row) => ({ ...row, bucket: null })));
        expect(await service([{}, {}])(bin)).toStrictEqual([{ bucket: null }, { bucket: null }]);
        expect(await service([])(bin)).toEqual([]);
    });

    test('a later row can supply the column even if the entire first chunk is missing it', async () => {
        const input = [{ id: 0 }, { id: 1 }, { id: 2, x: 0 }, { id: 3, x: 5 }, { id: 4 }, { id: 5, x: 10 }];
        const result = await service(input)(bin);
        expect(result.map((row) => row.bucket)).toEqual([null, null, [0, 5], [5, 10], null, [5, 10]]);
        expect(input[0]).toStrictEqual({ id: 0 });
        const profile = await profileQuantitativeField(service(input), 'x');
        expect(profile).toEqual(await profileQuantitativeField(service([{ x: 0 }, { x: 5 }, { x: 10 }]), 'x'));
        expect(profile).toMatchObject({ total: 3, min: 0, max: 10, mean: 5 });
    });

    test('profiles for missing columns, all-null columns and empty selections have no values', async () => {
        for (const input of [[{ id: 1 }, { id: 2 }], [{}, {}], [{ x: null }, { x: undefined }], []]) {
            const run = jest.fn(service(input));
            expect(await profileQuantitativeField(run, 'x')).toEqual({ total: 0, min: 0, max: 0, mean: 0, binValues: [] });
            expect(run).toHaveBeenCalledTimes(1);
        }
        const source = service([{ group: 'A' }, { group: 'B', x: 7 }]);
        const profile = await profileQuantitativeField(
            (query) => source({
                ...query,
                workflow: [{ type: 'filter', filters: [{ fid: 'group', rule: { type: 'one of', value: ['A'] } }] }, ...query.workflow],
            }),
            'x'
        );
        expect(profile.total).toBe(0);
    });

    test('a later expression on the same missing field still fails', async () => {
        const run = service([{ id: 1 }]);
        await expect(
            run({
                workflow: [
                    ...bin.workflow,
                    { type: 'transform', transform: [{ key: 'y', expression: { op: 'log', as: 'y', params: [{ type: 'field', value: 'x' }] } }] },
                ],
            })
        ).rejects.toThrow();
    });
});
