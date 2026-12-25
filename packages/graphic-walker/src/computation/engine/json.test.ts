import { createMemorySink, expectSameTable, readTable } from '../../../tests/ingestHelpers';
import { Random } from '../../../tests/random';
import { transData } from '../../dataSource/utils';
import { ingestJson } from './ingest';

/** What `JSON.parse` and `transData` make of the text: `null` if it is not taken. */
function expectedTable(text: string) {
    try {
        const data = JSON.parse(text);
        const table = Array.isArray(data) ? transData(data) : null;
        return table && table.fields.length > 0 ? table : null;
    } catch {
        return null;
    }
}

async function ingest(content: BlobPart, size?: number) {
    const { sink, chunks, progress } = createMemorySink();
    const table = await ingestJson(new Blob([content]), sink, size ? { first: size, rest: size } : undefined);
    return { table, chunks, progress };
}

async function expectParity(text: string, sizes = [1, 2, 3, 7, 64, 1e6]) {
    const expected = expectedTable(text);
    for (const size of sizes) {
        if (!expected) {
            await expect(ingest(text, size)).rejects.toThrow();
        } else {
            const { table, chunks } = await ingest(text, size);
            expectSameTable(table, chunks, expected);
        }
    }
    return expected;
}

test.each<[string, any[]]>([
    [
        'flat records',
        [
            { a: 1, b: 'x' },
            { a: 2, b: 'y' },
        ],
    ],
    [
        'nested records',
        [
            { a: { b: 1, c: { d: 'x' } }, e: 2 },
            { a: { b: 3, c: { d: 'y' } }, e: 4 },
        ],
    ],
    ['the same last key twice', [{ a: { v: 1 }, b: { v: 2 } }]],
    ['integer-like keys', [{ b: 1, 2: 2, 1: 3 }]],
    ['keys the first record does not have', [{ a: 1 }, { a: 2, z: 9 }]],
    ['keys only the first record has', [{ a: 1, b: 2 }, { a: 2 }]],
    ['an empty object in the first record', [{ a: {}, b: 1 }]],
    ['an object where the first record has a number', [{ a: 1 }, { a: { b: 2 } }]],
    [
        'records that are arrays',
        [
            ['n', 1],
            ['m', 2],
        ],
    ],
    ['numbers as records', [1, 2]],
    ['texts as records', ['ab', 'cd']],
    ['numbers, texts, null and arrays in a numeric column', [{ v: 1 }, { v: '5' }, { v: null }, { v: '' }, { v: [7] }, { v: true }]],
    ['numbers and a text', [{ v: 1 }, { v: 'N/A' }]],
    ['number texts and a text', [{ v: '1' }, { v: '2' }, { v: 'N/A' }]],
    ['dates', [{ v: '2020-01-02' }, { v: '2020-01-03' }]],
    [
        'brackets, quotes and commas in texts',
        [
            { 'a,"]}': '],[{"', b: '\\', c: '\\"' },
            { 'a,"]}': '"', b: ':', c: '\n\u2028' },
        ],
    ],
    ['multi-byte characters', [{ 漢: '😀', é: 'ü' }]],
    ['a parent that is null in a later record', [{ a: { b: 1 } }, { a: null }]],
    ['a parent that is missing in a later record', [{ a: { b: 1 } }, {}]],
    ['null as the first record', [null, { a: 1 }]],
    ['null as a later record', [{ a: 1 }, null]],
    ['no records', []],
    ['keys that look like user ids, one per record', Array.from({ length: 150 }, (_, i) => ({ v: i, by: { [`user ${i}`]: i } }))],
])('%s', async (_name, data) => {
    await expectParity(JSON.stringify(data));
    await expectParity(` \n${JSON.stringify(data, null, '\t')}\r\n `);
});

test.each([
    '',
    ' ',
    '[',
    ']',
    '{}',
    '{"a":[{"a":1}]}',
    '1',
    'null',
    '"[1]"',
    '[,]',
    '[1,]',
    '[,1]',
    '[1,,2]',
    '[1 2]',
    '[1]]',
    '[1],',
    '[1] x',
    '[1][2]',
    '[1}',
    '{1]',
    '[{"a":1]',
    '[{"a":1}',
    '[{"a":1},',
    '[{"a":1}}]',
    '[{"a":1,}]',
    '[{"a"}]',
    '["a":1]',
    '[1:2]',
    '[{"a":"x]',
    "[{'a':1}]",
    '[{a:1}]',
    '[NaN]',
    '[01]',
    '[1.]',
    '["\\x"]',
    '["\\"]',
    '["\t"]',
    '["a\\u12"]',
    '[tru]',
    '[[1]',
    '[1/**/]',
    '\u00a0[1]',
    '[\u00a01]',
    '[1]\ufeff',
])('%j is an error', async (text) => {
    expect(await expectParity(text)).toBeNull();
});

test('a byte order mark is skipped, and that of UTF-16 decides on the encoding', async () => {
    const text = '\ufeff[{"a":"漢"}]';
    const utf16 = new DataView(new ArrayBuffer(text.length * 2));
    for (let i = 0; i < text.length; i++) utf16.setUint16(i * 2, text.charCodeAt(i), true);
    for (const content of [text, utf16]) {
        const { table, chunks } = await ingest(content, 3);
        expect(readTable(table, chunks)).toEqual([{ gwc_0: '漢' }]);
    }
});

test('random records, and what is left of them after random damage', async () => {
    const random = new Random(99);
    const scalars = [
        1,
        -2.5,
        1e30,
        0,
        null,
        true,
        '',
        '7',
        '007',
        'x',
        '2020-01-02',
        '"',
        '\\',
        '],',
        '{',
        '漢😀',
        'a long text with more than a few characters',
    ];
    const value = (depth: number): any => {
        const kind = random.int(12);
        if (depth < 3 && kind === 0) return record(depth + 1, ['p', 'q', 'r', '1']);
        if (depth < 3 && kind === 1) return Array.from({ length: random.int(3) }, () => value(depth + 1));
        return random.pick(scalars);
    };
    const record = (depth: number, keys: string[]) => Object.fromEntries(keys.filter(() => random.chance(0.9)).map((key) => [key, value(depth)]));
    const outcomes = { taken: 0, refused: 0 };
    for (let round = 0; round < 1500; round++) {
        const isNested = random.chance(0.3);
        const data = Array.from({ length: 1 + random.int(8) }, () =>
            isNested ? { o: record(1, ['a', 'b']), c: random.pick(scalars) } : record(0, ['a', 'b', 'c d']),
        );
        let text = JSON.stringify(data, null, random.pick([0, 0, 1]));
        if (random.chance(0.6)) {
            const at = random.int(text.length);
            // Half a surrogate pair cannot be written to a file.
            text = text.slice(0, at) + random.pick(['', ',', '"', '[', ']', '}', ' ', '1', '\\', ':']) + text.slice(at + random.int(2));
            text = new TextDecoder().decode(new TextEncoder().encode(text));
        }
        const expected = await expectParity(text, [1 + random.int(4), 1 + random.int(text.length)]);
        outcomes[expected ? 'taken' : 'refused']++;
    }
    expect(outcomes.taken).toBeGreaterThan(400);
    expect(outcomes.refused).toBeGreaterThan(400);
});

test('a file is read again when a late record has another shape', async () => {
    const data: any[] = Array.from({ length: 5000 }, (_, i) => ({ id: i, at: { x: `${i}` } }));
    data[4000] = { id: 4000, at: { x: '1', y: 'late' }, note: 'also late' };
    const { table, chunks, progress } = await ingest(JSON.stringify(data), 5000);
    expect(table.meta.map(({ name }) => name)).toEqual(['id', 'at.x', 'at.y', 'note']);
    expectSameTable(table, chunks, transData(data));
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
});

test('many records', async () => {
    const data = Array.from({ length: 150_000 }, (_, i) => ({ id: `record-${i}-with-a-long-id`, n: i / 4, s: { t: `t${i % 9}`, u: String(i) } }));
    data[149_999].s.u = 'n/a';
    const { table, chunks, progress } = await ingest(JSON.stringify(data), 1_000_000);
    expectSameTable(table, chunks, transData(data));
    expect(progress.length).toBeGreaterThan(5);
    expect(progress[progress.length - 1]).toBe(1);
});

test('the length of the text is known', async () => {
    const text = JSON.stringify(Array.from({ length: 20_000 }, (_, i) => ({ id: i, name: `漢字${i}` })));
    const { table } = await ingest(text, 100_000);
    expect(table.textLength).toBeGreaterThan(text.length * 0.99);
    expect(table.textLength).toBeLessThanOrEqual(text.length);
});

test('a quote that is never closed in a large file is an error a user can act on', async () => {
    const filler = '{ one more record without quotes }, '.repeat(50_000);
    const file = new Blob(['[{"a":"open}, ', ...Array(45).fill(filler), '{}]']);
    await expect(ingestJson(file, createMemorySink().sink)).rejects.toThrow('a record is too long, most likely because a quote or bracket is never closed');
});
