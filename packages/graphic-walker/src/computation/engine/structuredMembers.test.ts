import type { IDataQueryPayload, IRow } from '../../interfaces';
import { rowsOf, sourceOf } from '../../../tests/queryHelpers';
import { executeWorkflow } from '../executeWorkflow';
import { runQuery } from './query';

const lo = BigInt('9007199254740992'), hi = BigInt('9007199254740993');
const members = () => [
    { id: hi }, { id: lo }, { id: String(hi) }, { id: `${hi}n` }, { id: `BigInt(${hi})` }, { id: `String(BigInt(${hi}))` },
    [hi, lo], [lo, hi], [String(hi), String(lo)], [`${hi}n`, `${lo}n`], [`BigInt(${hi})`, `BigInt(${lo})`],
    { nested: [{ id: hi }, null] }, { nested: [{ id: `${hi}n` }, null] },
    [1, 2], [BigInt(1), BigInt(2)], ['1', '2'], '[1,2]', '@[1,2]',
    new Date(1), new Date(2), null, 'null', hi, String(hi), BigInt(1), 1,
];
const data = [...members(), ...members()].map((member, i) => ({ member, amount: i + 1 }));
const aggregate: IDataQueryPayload = { workflow: [{ type: 'view', query: [{ op: 'aggregate', groupBy: ['member'],
    measures: [{ field: 'amount', agg: 'sum', asFieldKey: 'total' }] }] }] };
const run = (engine: string, rows: IRow[], query: IDataQueryPayload) => engine === 'rows'
    ? executeWorkflow(rows, query)
    : runQuery(sourceOf(rows, ['member', 'amount'], 3), query).then(rowsOf);

it('keeps member types when a host supplies BigInt.prototype.toJSON', async () => {
    const prototype = BigInt.prototype;
    const original = Object.getOwnPropertyDescriptor(prototype, 'toJSON');
    Object.defineProperty(prototype, 'toJSON', { configurable: true, value() { return String(this); } });
    try {
        const rows = [hi, String(hi)].map(id => ({ member: { id }, amount: 1 }));
        expect(await run('rows', rows, aggregate)).toStrictEqual(rows.map(({ member }) => ({ member, total: 1 })));
    } finally {
        if (original) Object.defineProperty(prototype, 'toJSON', original);
        else Reflect.deleteProperty(prototype, 'toJSON');
    }
});

describe.each(['rows', 'columnar'])('%s member identity', engine => {
    it('groups equal copies without merging BigInts with adjacent integers, strings or strings containing a type tag', async () => {
        const values = members();
        expect(await run(engine, data, aggregate)).toStrictEqual(values.map((member, i) => ({ member, total: 2 * (i + 1) + values.length })));
    });

    it('filters cloned members equally on inclusion and exclusion before aggregating', async () => {
        const values = members();
        for (const [i, value] of values.entries()) {
            for (const type of ['one of', 'not in'] as const) {
                const workflow: IDataQueryPayload['workflow'] = [
                    { type: 'filter', filters: [{ fid: 'member', rule: { type, value: [value] } }] }, ...aggregate.workflow,
                ];
                const kept = values.map((member, j) => ({ member, total: 2 * (j + 1) + values.length }))
                    .filter((_, j) => type === 'one of' ? i === j : i !== j);
                expect(await run(engine, data, { workflow })).toStrictEqual(kept);
            }
        }
    });
});
