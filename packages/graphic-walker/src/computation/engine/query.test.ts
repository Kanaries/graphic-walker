import { deflateRawSync } from 'node:zlib';
import type {
    IAggQuery,
    IDataQueryPayload,
    IDataQueryWorkflowStep,
    IExpression,
    IFilterRule,
    IPaintMap,
    IPaintMapV2,
    IRow,
    IViewQuery,
} from '../../interfaces';
import { isSame, project, rowsOf, sourceOf } from '../../../tests/queryHelpers';
import { Random } from '../../../tests/random';
import * as oracle from '../executeWorkflow';
import { runQuery, type IQueryOptions } from './query';

const DATES = ['2024-01-01', '2024-02-29 13:45:10', '2023-12-31T23:59:59Z', '2021', 'not a date', ''];
const TEXTS = ['a', 'b', 'B', 'ä', 'null', '', '10', '9', 'a___b'];

/** One kind of column each, by name. */
const COLUMNS: Record<string, (random: Random) => any> = {
    float: (r) => (r.next() - 0.3) * 1000,
    int: (r) => r.int(5) - 1,
    gaps: (r) => (r.chance(0.3) ? null : r.int(7) - 3),
    holes: (r) => r.pick([1, 2.5, null, undefined, NaN, -4]),
    text: (r) => r.pick(TEXTS),
    id: (r) => `id ${r.int(1000)}`,
    date: (r) => r.pick(DATES),
    time: (r) => Date.UTC(2024, r.int(12), r.int(28), r.int(24), r.int(60)),
    flag: (r) => r.pick([true, false, null]),
    mixed: (r) => r.pick([1, '1', 'x', null, 0, '2.5', true]),
    zeros: (r) => r.pick([0, -0, 1, Infinity, -Infinity]),
    7: (r) => r.int(3),
    'two words': (r) => r.pick([1, 2, 3, undefined]),
};
const SOURCE_COLUMNS = Object.keys(COLUMNS);
const NUMERIC = ['float', 'int', 'gaps', 'holes', 'zeros', '7', 'two words'];
const SHARED_DATES = [new Date(0), new Date(86400000)];

/** Leaves out keys at random, but not all of a row. The columns are in the order their keys are first seen. */
function thinOut(random: Random, rows: IRow[]): { rows: IRow[]; columns: string[] } {
    const sparse = rows.map((row) => {
        const names = Object.keys(row);
        const kept = names.filter(() => random.chance(0.6));
        return Object.fromEntries((kept.length > 0 ? kept : [random.pick(names)]).map((name) => [name, row[name]]));
    });
    return { rows: sparse, columns: Array.from(new Set(sparse.flatMap((row) => Object.keys(row)))) };
}

function randomTable(random: Random): { rows: IRow[]; columns: string[]; isSparse: boolean } {
    const columns = SOURCE_COLUMNS.filter(() => random.chance(0.8)).sort(() => random.next() - 0.5);
    if (columns.length === 0) columns.push('int');
    const rowCount = random.pick([0, 1, 2, 5, 7, 8, 20, 30, 50, 60]);
    const withObjects = random.chance(0.1);
    if (withObjects) columns.push('object');
    const rows = Array.from({ length: rowCount }, () =>
        Object.fromEntries(columns.map((name) => [name, name === 'object' ? random.pick(SHARED_DATES) : COLUMNS[name](random)])),
    );
    const isSparse = rowCount > 0 && random.chance(0.25);
    return { ...(isSparse ? thinOut(random, rows) : { rows, columns }), isSparse };
}

function randomRule(random: Random): IFilterRule | null {
    if (random.chance(0.3)) return { type: 'not in', value: random.some([-1, 1, null, 'a', 'b', false], 2) };
    const bound = (scale: number) => (random.chance(0.2) ? null : (random.next() - 0.4) * scale);
    switch (random.int(6)) {
        case 0:
            return { type: 'range', value: [bound(3), bound(500)] };
        case 1:
            return {
                type: 'temporal range',
                value: [Date.UTC(2023, 5, 1), random.chance(0.3) ? null : Date.UTC(2024, 5, 1)],
                offset: random.pick([undefined, 0, -480]),
            };
        case 2:
            return { type: 'one of', value: random.some([1, 0, '1', null, 'a', 'null', 'x', true, NaN, undefined], 6) };
        case 3:
            return { type: 'not in', value: random.some([1, 0, '1', null, 'a', 'B', false, 2, '2024-01-01'], 3) };
        case 4:
            return { type: 'regexp', value: random.pick(['a', '^1', 'NULL', '.', '[', '\\d{2}']), caseSensitive: random.chance(0.5) };
        default:
            return random.chance(0.2) ? null : { type: 'range', value: [null, null] };
    }
}

/** Mostly a column with numbers, if there is one. */
function pickNumeric(random: Random, columns: string[]): string {
    const numeric = columns.filter((name) => NUMERIC.includes(name));
    return random.pick(numeric.length > 0 && random.chance(0.7) ? numeric : columns);
}

const quote = (name: string) => `"${name}"`;

function randomRowExpr(random: Random, columns: string[]): string {
    const ref = () => quote(random.pick(columns));
    switch (random.int(10)) {
        case 7:
            return `coalesce(${ref()}, ${random.pick([ref(), '0', "'none'"])})`;
        case 8:
            return `${ref()} is ${random.pick(['null', 'not null'])}`;
        case 0:
            return `${ref()} + ${ref()} * 2`;
        case 1:
            return `case when ${ref()} > 1 then ${ref()} when ${ref()} = 'a' then 'A' else 0 end`;
        case 2:
            return random.pick(['1', '1 + 2', `'x'`, 'case when 1 > 0 then 5 end']);
        case 3:
            return `-${ref()} / 3`;
        case 4:
            return `${ref()} ~ 'a'`;
        case 5:
            return ref();
        case 6:
            return `not (${ref()} >= 1 and ${ref()} != 2)`;
        default:
            if (random.chance(0.5)) return `${ref()} + 1`;
            return random.pick([`"missing" + 1`, 'upper(a)', '1 +', `${ref()}::int`, `${ref()} - median(${ref()})`, `${ref()} / count(*)`]);
    }
}

function randomAggregateExpr(random: Random, columns: string[]): string {
    const call = () =>
        `${random.pick(['sum', 'mean', 'median', 'stdev', 'variance', 'max', 'min', 'count', '"distinctCount"'])}(${random.pick([
            quote(random.pick(columns)),
            `${quote(random.pick(columns))} + ${quote(random.pick(columns))}`,
            `${quote(random.pick(columns))} * 2`,
            `case when ${quote(random.pick(columns))} ${random.pick(['> 1', "= 'a'"])} then ${quote(random.pick(columns))} else 0 end`,
            `${quote(random.pick(columns))} * case when ${quote(random.pick(columns))} > 1 then 1 end`,
            '*',
        ])})`;
    if (random.chance(0.85)) return random.pick([call(), `${call()} / ${call()}`, `-${call()} + 1`, `${call()} > ${call()} - 1`, `coalesce(${call()}, 0) / 2`, `${call()} is null`]);
    return random.pick([
        quote(random.pick(columns)),
        `${quote(random.pick(columns))} + ${call()}`,
        `case when ${call()} > 1 then 1 else 0 end`,
        `sum(case when ${quote(random.pick(columns))} > 1 then 1 else 0 end)`,
        'sum(sum("int"))',
        'sum(1)',
        'upper(a)',
        'sum(',
        '3',
    ]);
}

const bitmap = (bytes: number[]) => deflateRawSync(Uint8Array.from(bytes)).toString('base64');
const PAINT_DICT = { 0: { name: 'none', color: '' }, 1: { name: 'first', color: '' }, 2: { name: 'second', color: '' } };
const PAINT_MAP = (x: string, y: string): IPaintMap =>
    ({ dict: PAINT_DICT, usedColor: [1, 2], x, y, domainX: [0, 4], domainY: [-2, 3], map: bitmap([0, 1, 2, 1]), mapwidth: 2 }) as unknown as IPaintMap;
const NEW_PAINT_MAP = (x: string, y: string): IPaintMapV2 => ({
    dict: PAINT_DICT,
    usedColor: [1, 2],
    facets: [
        {
            map: bitmap([0, 1, 2, 0, 1, 2]),
            usedColor: [1, 2],
            dimensions: [
                { fid: y, domain: { type: 'nominal', value: ['a', 'b', '1'], width: 3 } },
                { fid: x, domain: { type: 'quantitative', value: [0, 3], width: 2 } },
            ],
        },
    ],
});

const ROW_OPS = ['bin', 'binCount', 'log', 'log2', 'log10', 'one', 'dateTimeDrill', 'dateTimeFeature', 'expr', 'paint'] as const;

function randomExpression(random: Random, columns: string[], as: string): IExpression {
    const field = { type: 'field' as const, value: random.chance(0.02) ? 'missing' : pickNumeric(random, columns) };
    const op = random.pick([...ROW_OPS, 'bin', 'expr', 'expr'] as const);
    switch (op) {
        case 'bin':
        case 'binCount':
        case 'log':
            return { op, as, params: [field], num: random.pick([undefined, 1, 2, 3, 7]) };
        case 'one':
            if (random.chance(0.05)) return { op, as, params: [{ type: 'constant', value: 7 }] };
            if (random.chance(0.05)) return { op, as, params: [{ type: 'expression', value: { op: 'one', as: 'nested', params: [] } }] };
            return { op, as, params: [] };
        case 'dateTimeDrill':
        case 'dateTimeFeature': {
            const levels = ['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second', 'iso_year', 'iso_week', 'weekday', 'iso_weekday', 'bogus'];
            const value = random.pick(columns.filter((c) => ['date', 'time', 'gaps', 'object'].includes(c)).concat(columns[0]));
            return {
                op,
                as,
                params: [
                    { type: 'field', value },
                    { type: 'value', value: random.pick(levels) },
                    { type: 'offset', value: random.pick([0, -480]) },
                    { type: 'displayOffset', value: random.pick([0, 300]) },
                ],
            };
        }
        case 'paint':
            return {
                op,
                as,
                params: [
                    random.chance(0.5)
                        ? { type: 'map', value: PAINT_MAP(field.value, random.pick(columns)) }
                        : { type: 'newmap', value: NEW_PAINT_MAP(field.value, random.pick(columns)) },
                ],
            };
        case 'expr':
            return { op, as, params: [{ type: 'sql', value: randomRowExpr(random, columns) }] };
        default:
            return { op, as, params: [field] };
    }
}

const AGGREGATORS = ['sum', 'count', 'max', 'min', 'mean', 'median', 'variance', 'stdev', 'distinctCount', 'unknown'] as const;

function randomAggregate(random: Random, columns: string[]): IAggQuery {
    const groupBy = random.some(columns, 3);
    // Neither groups nor measures would leave rows without any column.
    const measures = Array.from({ length: random.int(5) || Number(groupBy.length === 0) }).map((_, i) => {
        const agg = random.chance(0.2) ? 'expr' : random.pick(AGGREGATORS);
        const asFieldKey = random.chance(0.1) ? '' : random.chance(0.05) ? random.pick(columns) : `m${i}`;
        if (agg === 'expr') return { field: randomAggregateExpr(random, columns), agg, asFieldKey: asFieldKey || `m${i}` };
        const field = random.chance(0.1) ? '*' : pickNumeric(random, columns);
        return { field, agg, asFieldKey, ...(random.chance(0.02) ? { format: '%Y', offset: 0 } : {}) };
    });
    return { op: 'aggregate', groupBy, measures: measures as IAggQuery['measures'] };
}

/** The columns there are after an aggregate, for steps that follow it. */
const outputsOf = ({ groupBy, measures }: IAggQuery) => [...groupBy, ...measures.map(({ field, agg, asFieldKey }) => asFieldKey || `${field}_${agg}`)];

function randomWorkflow(random: Random, sourceColumns: string[]): IDataQueryWorkflowStep[] {
    let columns = sourceColumns;
    let made = 0;
    const steps = {
        filter: (): IDataQueryWorkflowStep => ({
            type: 'filter',
            filters: random.some([1], 2).map(() => ({ fid: random.chance(0.03) ? 'missing' : random.pick(columns), rule: randomRule(random)! })),
        }),
        transform: (): IDataQueryWorkflowStep => ({
            type: 'transform',
            transform: Array.from({ length: 1 + random.int(3) }, () => {
                const as = random.chance(0.15) ? random.pick(columns) : random.chance(0.05) ? '3' : `t${made++}`;
                const expression = randomExpression(random, columns, as);
                columns = columns.includes(as) ? columns : [...columns, as];
                return { key: as, expression };
            }),
        }),
        view: (): IDataQueryWorkflowStep => {
            const query: IViewQuery[] = [];
            for (let i = 0; i < 1 + random.int(2); i++) {
                const kind = random.next();
                if (kind < 0.65) {
                    const aggregate = randomAggregate(random, columns);
                    query.push(aggregate);
                    columns = outputsOf(aggregate);
                } else if (kind < 0.9) query.push({ op: 'raw', fields: random.chance(0.4) ? ['*'] : random.some(columns, 4) });
                else if (kind < 0.95) query.push({ op: 'bin', binBy: random.pick(columns), newBinCol: 'viewBin', binSize: 3 });
                else query.push({ op: 'fold', foldBy: random.some(columns, 2), newFoldKeyCol: 'key', newFoldValueCol: 'value' });
            }
            return { type: 'view', query };
        },
        sort: (): IDataQueryWorkflowStep => ({ type: 'sort', by: random.some(columns, 3), sort: random.pick(['ascending', 'descending'] as const) }),
    };
    const shape = random.pick([
        ['filter', 'transform', 'filter', 'view', 'filter', 'sort'],
        ['transform', 'filter', 'view', 'sort'],
        ['filter', 'view', 'view'],
        ['view', 'sort'],
        ['view'],
        ['transform', 'view', 'transform', 'view', 'sort'],
        ['filter', 'sort'],
        ['transform', 'filter', 'transform'],
        random.some(['filter', 'transform', 'view', 'sort'], 5),
    ] as (keyof typeof steps)[][]);
    return shape.map((kind) => steps[kind]());
}

/** The largest or smallest groups by a measure that has no value, or NaN, for some of them. */
function randomTopGroups(random: Random, columns: string[]): IDataQueryPayload {
    const groupBy = [random.pick(columns), ...random.some(columns, 1)];
    const measure = { field: pickNumeric(random, columns), agg: random.pick(['sum', 'mean', 'max', 'min', 'median'] as const), asFieldKey: 'top' };
    const by = ['top', ...random.some(groupBy, 1)];
    return {
        workflow: [
            { type: 'view', query: [{ op: 'aggregate', groupBy, measures: [measure] }] },
            { type: 'sort', by, sort: random.chance(0.7) ? 'descending' : 'ascending' },
        ],
        limit: 1 + random.int(6),
        offset: random.pick([undefined, 1]),
    };
}

function randomPayload(random: Random, columns: string[]): IDataQueryPayload {
    if (random.chance(0.15)) return randomTopGroups(random, columns);
    return {
        workflow: randomWorkflow(random, columns),
        limit: random.pick([undefined, undefined, 0, -1, 1, 3, 10]),
        offset: random.pick([undefined, undefined, 0, 1, 2, random.chance(0.2) ? -2 : 5]),
    };
}

/** Without a sort the query only looks at the rows of its page, and so does not find out that others would have made it fail. */
function mayStopEarly({ workflow, limit = 0, offset = 0 }: IDataQueryPayload): boolean {
    return (limit > 0 || offset > 0) && workflow[workflow.length - 1]?.type !== 'sort';
}

/** Rows with different keys have different first columns, so there `*` has no meaning in common, other than in `count(*)`. */
const readsFirstColumn = (payload: IDataQueryPayload) => /(?<!\bcount)\(\*\)/.test(JSON.stringify(payload));

const settle = async (run: Promise<IRow[]>): Promise<{ rows: IRow[] } | { error: unknown }> => {
    try {
        return { rows: await run };
    } catch (error) {
        return { error };
    }
};

async function expectSame(rows: IRow[], columns: string[], payload: IDataQueryPayload, chunkRows: number, options?: IQueryOptions, mayMissColumns = false) {
    const expected = await settle(oracle.executeWorkflow(rows, payload));
    const actual = await settle(runQuery(sourceOf(rows, columns, chunkRows), payload, options).then(rowsOf));
    if ('error' in expected) {
        if ('error' in actual || mayStopEarly(payload) || mayMissColumns) return;
        throw new Error(`Only the row operators failed, with ${expected.error}`);
    }
    if ('error' in actual) throw actual.error;
    const projected = project(expected.rows, payload.workflow);
    if (!isSame(actual.rows, projected)) {
        expect(actual.rows).toEqual(projected);
        throw new Error('The results differ only in the sign of a zero.');
    }
}

beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const FUZZ_CASES = Number(process.env.FUZZ_CASES ?? 1500);
const FUZZ_SEED = Number(process.env.FUZZ_SEED ?? 1);

test('random queries give the results of the row operators', async () => {
    for (let i = 0; i < FUZZ_CASES; i++) {
        const seed = FUZZ_SEED * 1_000_003 + i;
        const random = new Random(seed);
        const { rows, columns, isSparse } = randomTable(random);
        const payload = randomPayload(random, columns);
        if (isSparse && readsFirstColumn(payload)) continue;
        // The row operators do not know a column when a filter has left no row with its key.
        const mayMissColumns = isSparse && payload.workflow.some(({ type }) => type === 'filter');
        const chunkRows = random.pick([1, 3, 7, 64]);
        try {
            await expectSame(rows, columns, payload, chunkRows, random.chance(0.3) ? { maxGroupsInMemory: 2 } : undefined, mayMissColumns);
        } catch (error) {
            throw new Error(`Seed ${seed}, ${rows.length} rows in chunks of ${chunkRows}, ${JSON.stringify(payload)}\n${error}`);
        }
    }
}, 600_000);

const view = (...query: IViewQuery[]): IDataQueryWorkflowStep => ({ type: 'view', query });
const raw = (...fields: string[]) => view({ op: 'raw', fields });
const sort = (by: string[], direction: 'ascending' | 'descending' = 'ascending'): IDataQueryWorkflowStep => ({ type: 'sort', by, sort: direction });
const keep = (fid: string, rule: IFilterRule): IDataQueryWorkflowStep => ({ type: 'filter', filters: [{ fid, rule }] });
const compute = (as: string, op: IExpression['op'], ...params: IExpression['params']): IDataQueryWorkflowStep => ({
    type: 'transform',
    transform: [{ key: as, expression: { op, as, params } }],
});
const aggregate = (groupBy: string[], ...measures: [agg: IAggQuery['measures'][number]['agg'], field: string, asFieldKey: string][]) =>
    view({ op: 'aggregate', groupBy, measures: measures.map(([agg, field, asFieldKey]) => ({ agg, field, asFieldKey })) });
const countThenTotal = [aggregate(['id'], ['count', '*', 'n']), aggregate([], ['count', '*', 'distinct'], ['sum', 'n', 'total'])];

/** 5000 rows with many ties, large enough for every way of grouping and sorting. */
const bigTable = () => {
    const random = new Random(7);
    const columns = ['a', 'b', 'c', 'id', 'x', 'gaps', 'text', 'mixed', 'holes', 'label'];
    const rows = Array.from({ length: 5000 }, () => ({
        a: random.int(100),
        b: random.int(100) / 4,
        c: random.int(100),
        id: `id ${random.int(3000)}`,
        x: random.next() * 100,
        gaps: COLUMNS.gaps(random),
        text: random.pick(TEXTS),
        mixed: COLUMNS.mixed(random),
        holes: COLUMNS.holes(random),
        label: random.chance(0.7) ? random.pick([null, undefined, NaN]) : random.pick(TEXTS),
    }));
    return { rows, columns };
};

test.each<[string, IDataQueryPayload, IQueryOptions?]>([
    ['groups over columns with many combinations', { workflow: [aggregate(['a', 'b', 'c'], ['sum', 'x', 's'])] }],
    ['the first groups only', { workflow: [aggregate(['id'], ['mean', 'x', 'm'], ['median', 'gaps', 'd'])], offset: 5, limit: 10 }],
    ['number of groups, all in memory', { workflow: countThenTotal }],
    ['number of groups, in batches', { workflow: countThenTotal }, { maxGroupsInMemory: 100 }],
    [
        'top groups in batches',
        { workflow: [aggregate(['id'], ['count', '*', 'n'], ['stdev', 'x', 's']), sort(['n'], 'descending')], limit: 7, offset: 3 },
        { maxGroupsInMemory: 100 },
    ],
    ['top groups in batches by text', { workflow: [aggregate(['id'], ['count', '*', 'n']), sort(['id'])], limit: 7 }, { maxGroupsInMemory: 100 }],
    [
        'top groups in batches by numbers and text',
        { workflow: [aggregate(['mixed', 'a'], ['count', '*', 'n']), sort(['mixed', 'n'])], limit: 7 },
        { maxGroupsInMemory: 100 },
    ],
    [
        'top groups in batches, some of them without a value',
        { workflow: [aggregate(['id'], ['mean', 'holes', 'm'], ['max', 'gaps', 'g']), sort(['m', 'g'], 'descending')], limit: 1500 },
        { maxGroupsInMemory: 100 },
    ],
    ['largest rows by numbers, some of them missing', { workflow: [raw('*'), sort(['holes', 'label'], 'descending')], limit: 20 }],
    ['largest rows by text, most of it missing', { workflow: [raw('*'), sort(['label', 'holes'], 'descending')], limit: 20 }],
    [
        'rows with equal numbers by text, most of it missing',
        {
            workflow: [keep('x', { type: 'range', value: [0, 50] }), compute('one', 'one'), raw('*'), sort(['one', 'label'], 'descending')],
            limit: 100,
            offset: 600,
        },
    ],
    ['all rows by numbers, some of them missing', { workflow: [raw('*'), sort(['holes'], 'descending')] }],
    ['all rows by text, most of it missing', { workflow: [raw('*'), sort(['label', 'a'], 'descending')] }],
    ['first rows by a column with ties', { workflow: [raw('*'), sort(['a'], 'descending')], limit: 20, offset: 30 }],
    ['first rows by several columns', { workflow: [raw('*'), sort(['gaps', 'text', 'b'])], limit: 20 }],
    ['first rows by numbers and text', { workflow: [raw('*'), sort(['mixed'])], limit: 20 }],
    ['rows far down the order', { workflow: [raw('a', 'x'), sort(['text', 'gaps'], 'descending')], limit: 20, offset: 4000 }],
    ['all rows by text', { workflow: [raw('text', 'id'), sort(['text'])] }],
    ['all rows by numbers and text', { workflow: [sort(['mixed', 'a'])] }],
])('%s', async (...[, payload, options]) => {
    const { rows, columns } = bigTable();
    await expectSame(rows, columns, payload, 700, options);
});

test.each<[string, any[]]>([
    ['numbers', [2, null, NaN, 1, undefined, 3]],
    ['text', ['b', null, NaN, 'a', undefined, 'c']],
    ['numbers and text', [2, null, NaN, '1', undefined, 'x']],
])('missing %s come last in both directions', async (_name, values) => {
    const rows = values.map((v, id) => ({ v, id }));
    const ids = async (direction: 'ascending' | 'descending', limit?: number) => {
        const payload = { workflow: [raw('*'), sort(['v'], direction)], limit };
        return rowsOf(await runQuery(sourceOf(rows, ['v', 'id'], 4), payload)).map(({ id }) => id);
    };
    expect(await ids('ascending')).toEqual([3, 0, 5, 1, 2, 4]);
    expect(await ids('descending')).toEqual([5, 0, 3, 1, 2, 4]);
    expect(await ids('descending', 4)).toEqual([5, 0, 3, 1]);
});

test.each([Infinity, 5])('the largest groups come before those without a number, with %s groups in memory', async (maxGroupsInMemory) => {
    const rows = Array.from({ length: 80 }, (_, i) => (i % 4 === 1 && i < 40 ? { g: `g${i % 40}` } : { g: `g${i % 40}`, v: i % 40 }));
    const payload: IDataQueryPayload = { workflow: [aggregate(['g'], ['sum', 'v', 's']), sort(['s'], 'descending')], limit: 3 };
    const expected = ['g39', 'g38', 'g36'].map((g) => ({ g, s: 2 * Number(g.slice(1)) }));
    expect(await oracle.executeWorkflow(rows, payload)).toEqual(expected);
    expect(rowsOf(await runQuery(sourceOf(rows, ['g', 'v'], 16), payload, { maxGroupsInMemory }))).toEqual(expected);
});

test('count(*) in an expression counts rows, whichever keys they have', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => (i % 3 ? { v: 10, g: i % 2 } : { note: 'x', v: 10, g: i % 2 }));
    const workflow = [aggregate(['g'], ['expr', 'sum(v) / count(*)', 'mean'], ['expr', 'count(*)', 'n'])];
    const expected = [0, 1].map((g) => ({ g, mean: 10, n: 15 }));
    expect(await oracle.executeWorkflow(rows, { workflow })).toEqual(expected);
    expect(rowsOf(await runQuery(sourceOf(rows, ['note', 'v', 'g'], 7), { workflow }))).toEqual(expected);
});

test('count(*) in an expression counts the rows of a table without columns', async () => {
    const workflow = [aggregate([], ['expr', 'count(*) + 1', 'n'])];
    expect(await oracle.executeWorkflow([{}, {}, {}], { workflow })).toEqual([{ n: 4 }]);
    expect(rowsOf(await runQuery(sourceOf([{}, {}, {}], [], 2), { workflow }))).toEqual([{ n: 4 }]);
});

test('pages of a sorted table come from one sort until the query changes', async () => {
    const { rows, columns } = bigTable();
    const source = sourceOf(rows, columns, 700);
    const page = async (offset: number, min: number, by = 'x') => {
        const payload: IDataQueryPayload = { workflow: [keep('gaps', { type: 'range', value: [min, null] }), raw('id', by), sort([by])], limit: 20, offset };
        source.reads.length = 0;
        const result = rowsOf(await runQuery(source, payload));
        expect(result).toEqual(project(await oracle.executeWorkflow(rows, payload), payload.workflow));
        return source.reads.filter((read) => read.startsWith('gaps')).length;
    };
    const chunks = Math.ceil(rows.length / 700);
    expect(await page(0, -1)).toBe(chunks);
    expect(await page(20, -1)).toBe(0);
    expect(await page(1500, -1)).toBe(chunks);
    expect(await page(1520, -1)).toBe(0);
    expect(await page(0, 0)).toBe(chunks);
    expect(await page(0, 0, 'a')).toBe(chunks);
});

const field = (value: string) => ({ type: 'field' as const, value });

test.each<[string, IDataQueryPayload, string[]]>([
    ['the number of rows', { workflow: [aggregate([], ['count', '*', 'n'])] }, []],
    ['a row count field', { workflow: [compute('one', 'one'), aggregate(['g'], ['sum', 'one', 'n'])] }, ['g']],
    ['a filtered chart', { workflow: [keep('f', { type: 'one of', value: [1] }), aggregate(['g'], ['mean', 'x', 'm'])] }, ['f', 'g', 'x']],
    ['a transform nobody reads', { workflow: [compute('b', 'bin', field('y')), aggregate(['g'], ['max', 'x', 'm'])] }, ['g', 'x']],
    ['a transform that replaces a column', { workflow: [compute('x', 'log2', field('y')), aggregate(['g'], ['sum', 'x', 's'])] }, ['g', 'y']],
    ['the first column behind a star', { workflow: [aggregate(['g'], ['expr', 'sum(x) / max(*)', 'e'])] }, ['first', 'g', 'x']],
    ['the number of rows in an expression', { workflow: [aggregate(['g'], ['expr', 'sum(x) / count(*)', 'e'])] }, ['g', 'x']],
    ['the share of a row', { workflow: [compute('d', 'expr', { type: 'sql', value: 'x / count(*)' }), aggregate(['g'], ['sum', 'd', 's'])] }, ['g', 'x']],
    ['a raw view', { workflow: [raw('x', 'g')] }, ['g', 'x']],
    ['an operation on rows', { workflow: [compute('d', 'expr', { type: 'sql', value: 'x - median(x)' }), aggregate(['g'], ['sum', 'd', 's'])] }, ['g', 'x']],
])('%s reads only the columns it needs', async (_name, payload, expected) => {
    const columns = ['first', 'g', 'f', 'x', 'y'];
    const rows = Array.from({ length: 10 }, (_, i) => ({ first: i, g: i % 2, f: 1, x: i, y: i + 1 }));
    const source = sourceOf(rows, columns, 4);
    const result = rowsOf(await runQuery(source, payload));
    expect(result).toEqual(project(await oracle.executeWorkflow(rows, payload), payload.workflow));
    expect(Array.from(new Set(source.reads.map((read) => read.split('#')[0]))).sort()).toEqual(expected);
});

test('a page of rows reads only the chunks it lies in', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ x: i }));
    const source = sourceOf(rows, ['x'], 10);
    expect(rowsOf(await runQuery(source, { workflow: [raw('*')], offset: 35, limit: 10 }))).toEqual(rows.slice(35, 45));
    expect(source.reads).toEqual(['x#3', 'x#4']);
    source.reads.length = 0;
    await runQuery(source, { workflow: [keep('x', { type: 'range', value: [12, null] }), raw('*')], limit: 5 });
    expect(source.reads).toEqual(['x#0', 'x#1']);
});

test('chunks without a matching row are read for the filter only', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ f: i < 10 ? 'yes' : 'no', x: i }));
    const source = sourceOf(rows, ['f', 'x'], 10);
    await runQuery(source, { workflow: [keep('f', { type: 'one of', value: ['yes'] }), aggregate([], ['sum', 'x', 's'])] });
    expect(source.reads).toEqual(['f#0', 'x#0', 'f#1', 'f#2']);
});

test.each<[string, IDataQueryWorkflowStep[]]>([
    [
        'charts',
        [keep('a', { type: 'range', value: [1, 50] }), compute('t', 'bin', field('x')), aggregate(['t', 'text'], ['stdev', 'x', 's'], ['median', 'x', 'm'])],
    ],
    ['expressions over groups', [aggregate(['a'], ['expr', 'sum(x) / count(gaps) + 1', 'e']), keep('e', { type: 'range', value: [0, null] }), sort(['e'])]],
    [
        'conditional sums',
        [aggregate(['a'], ['expr', `sum(case when text = 'a' then x else 0 end) / sum(x)`, 'e'], ['expr', 'count(case when x > 1 then 1 end)', 'n'])],
    ],
    ['rank buckets', [compute('t', 'binCount', field('gaps')), aggregate(['t'], ['distinctCount', 'id', 'd'])]],
    ['counting groups', countThenTotal],
    ['sorted rows', [compute('t', 'expr', { type: 'sql', value: 'x * 2' }), raw('t'), sort(['t'])]],
    ['an aggregate of an aggregate', [aggregate(['a', 'b'], ['sum', 'x', 's']), aggregate(['a'], ['mean', 's', 'm'])]],
])('%s never become rows', async (_name, workflow) => {
    const { rows, columns } = bigTable();
    const expected = project(await oracle.executeWorkflow(rows, { workflow }), workflow);
    const onRows = jest.spyOn(oracle, 'executeWorkflow');
    const actual = rowsOf(await runQuery(sourceOf(rows, columns, 700), { workflow }));
    expect(onRows).not.toHaveBeenCalled();
    expect(isSame(actual, expected)).toBe(true);
});

test('a result that is too large is refused while scanning', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ x: i, y: i }));
    const source = sourceOf(rows, ['x', 'y'], 10);
    const run = (payload: IDataQueryPayload) => {
        source.reads.length = 0;
        return runQuery(source, payload, { maxResultCells: 30 });
    };
    await expect(run({ workflow: [raw('*')] })).rejects.toThrow('The result has more than 30 values');
    expect(source.reads.length).toBeLessThan(6);
    await expect(run({ workflow: [aggregate(['x'], ['count', '*', 'n'])] })).rejects.toThrow('The result has more than 30 values');
    expect(source.reads).toHaveLength(2);
    await expect(run({ workflow: [raw('*'), sort(['x'])] })).rejects.toThrow('The result has more than 30 values');
    expect(source.reads).toEqual(['x#0']);
    await expect(run({ workflow: [raw('*')], limit: 15 })).resolves.toMatchObject({ rowCount: 15 });
    await expect(run({ workflow: [aggregate(['x'], ['count', '*', 'n']), aggregate([], ['max', 'n', 'm'])] })).resolves.toMatchObject({ rowCount: 1 });
});

test('operations on rows are refused before too many rows are made', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ x: i, y: i }));
    const fold = view({ op: 'fold', foldBy: ['x', 'y'], newFoldKeyCol: 'key', newFoldValueCol: 'value' });
    const onRows = jest.spyOn(oracle, 'executeWorkflow');
    const run = (workflow: IDataQueryWorkflowStep[]) => runQuery(sourceOf(rows, ['x', 'y'], 10), { workflow }, { maxFallbackCells: 50 });
    await expect(run([fold])).rejects.toThrow('too many rows in memory');
    expect(onRows).not.toHaveBeenCalled();
    await expect(run([keep('x', { type: 'range', value: [0, 20] }), fold])).resolves.toMatchObject({ rowCount: 42 });
});

test('a view without fields has rows but no columns', async () => {
    const source = sourceOf([{ x: 1 }, { x: 2 }], ['x'], 10);
    expect(await runQuery(source, { workflow: [raw()] })).toEqual({ rowCount: 2, columns: [] });
    expect(source.reads).toEqual([]);
});

test('each row has its own bin interval, so counting distinct ones counts rows', async () => {
    const rows = [1, 2, 3, 4].map((x) => ({ x }));
    const workflow = [compute('b', 'bin', field('x')), aggregate([], ['distinctCount', 'b', 'd'])];
    expect(rowsOf(await runQuery(sourceOf(rows, ['x'], 10), { workflow }))).toEqual([{ d: 4 }]);
});

test('groups that share a bin interval still have one each', async () => {
    const rows = [1, 1, 9, 9].map((x, i) => ({ x, g: i % 2 }));
    const workflow = [compute('b', 'bin', field('x')), aggregate(['b', 'g'], ['count', '*', 'n']), aggregate([], ['distinctCount', 'b', 'd'])];
    expect(await oracle.executeWorkflow(rows, { workflow })).toEqual([{ d: 4 }]);
    expect(rowsOf(await runQuery(sourceOf(rows, ['x', 'g'], 10), { workflow }))).toEqual([{ d: 4 }]);
});

test('results do not share memory with the source, which may move them to another thread', async () => {
    const chunk = { kind: 'number' as const, values: Float64Array.of(1, 2, 3) };
    const source = { columns: ['x'], rowCount: 3, chunkRows: 10, read: async () => chunk };
    const { columns } = await runQuery(source, { workflow: [raw('*')] });
    const { data } = columns[0];
    expect(data).toEqual(chunk);
    expect(data.kind === 'number' && data.values.buffer).not.toBe(chunk.values.buffer);
});

test('progress is reported for every chunk', async () => {
    const onProgress = jest.fn();
    await runQuery(sourceOf(bigTable().rows, ['x'], 1000), { workflow: [aggregate([], ['sum', 'x', 's'])] }, { onProgress });
    expect(onProgress.mock.calls.length).toBeGreaterThanOrEqual(5);
});
