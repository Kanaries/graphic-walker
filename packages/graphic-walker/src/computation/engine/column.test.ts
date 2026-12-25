import { chunkBytes, chunkLength, decodeColumn, encodeColumn, valueAt } from './column';

const roundTrip = (values: any[]) => decodeColumn(encodeColumn(values));

test.each([
    ['numbers with NaN, infinities and -0', [1, NaN, Infinity, -Infinity, -0, 0], 'number'],
    ['numbers with null and undefined', [1, null, undefined, 2], 'number'],
    ['repeated strings', ['a', 'b', 'a', '', null, undefined], 'dict'],
    ['1 next to "1" and true', [1, '1', true, 'true', 1], 'dict'],
    ['only empty values', [null, undefined, null], 'dict'],
    ['-0 among strings', ['a', -0, 0], 'raw'],
    ['many distinct strings', Array.from({ length: 100 }, (_, i) => `id${i}`), 'raw'],
    ['nothing', [], 'dict'],
])('%s come back unchanged', (_name, values, kind) => {
    const chunk = encodeColumn(values);
    expect(chunk.kind).toBe(kind);
    expect(chunkLength(chunk)).toBe(values.length);
    const decoded = roundTrip(values);
    expect(decoded.length).toBe(values.length);
    values.forEach((v, i) => expect(Object.is(decoded[i], v)).toBe(true));
});

test('dates and objects keep their identity', () => {
    const date = new Date(0);
    const tuple = [1, 2];
    expect(roundTrip([date, tuple, date])).toEqual([date, tuple, date]);
    expect(valueAt(encodeColumn([date, tuple]), 1)).toBe(tuple);
});

test('a selection picks rows in its own order', () => {
    expect(decodeColumn(encodeColumn(['a', 'b', 'a', 'c']), Uint32Array.of(3, 0))).toEqual(['c', 'a']);
});

test('more than 256 distinct values need two-byte codes', () => {
    const values = Array.from({ length: 2000 }, (_, i) => `v${i % 300}`);
    const chunk = encodeColumn(values);
    expect(chunk.kind === 'dict' && chunk.codes).toBeInstanceOf(Uint16Array);
    expect(decodeColumn(chunk)).toEqual(values);
});

test('a long column never outgrows its two-byte codes', () => {
    const values = Array.from({ length: 200000 }, (_, i) => `v${i % 70000}`);
    expect(encodeColumn(values).kind).toBe('raw');
});

test('the size of nested values includes their text', () => {
    const text = 'x'.repeat(1000);
    const messages = [
        { role: 'user', content: text },
        { role: 'assistant', content: [{ type: 'text', text }] },
    ];
    const size = chunkBytes(encodeColumn([messages, messages, messages]));
    expect(size).toBeGreaterThan(3 * 2000);
    expect(size).toBeLessThan(3 * 3000);
});

test('the size of a long list is near the sum of its parts', () => {
    const list = Array.from({ length: 50_000 }, (_, i) => `${i}`.padStart(100));
    const size = chunkBytes(encodeColumn([list]));
    expect(size).toBeGreaterThan(50_000 * 100);
    expect(size).toBeLessThan(50_000 * 150);
});

describe('the size of a cell is near the length of its JSON', () => {
    const text = 'x'.repeat(5_000_000);
    const points = Array.from({ length: 100_000 }, (_, i) => i * 7);
    const messages = Array.from({ length: 5000 }, (_, i) => ({ role: 'user', content: [{ type: 'text', text: `${i}`.padEnd(1000) }] }));

    const authorFirst = Array.from({ length: 1500 }, (_, i) => ({ author: { name: 'Ann' }, content: { text: `${i}`.padEnd(5000) } }));

    test.each<[string, object]>([
        ['objects of which the first holds little text', authorFirst],
        ['objects of which the first holds the text', authorFirst.map(({ author, content }) => ({ content, author }))],
        ['short and long objects in turn', messages.flatMap((message) => [{ role: 'user', content: 'hi' }, message])],
        ['a text and many numbers', { text, points }],
        ['many numbers and a text', { points, text }],
        ['pages with a text and many numbers', { pages: [{ text, points }] }],
        ['many short records and a text further down', { points: points.map((x) => ({ note: `${x}`.padEnd(60) })), pages: [{ text }] }],
        ['a text further down and many short records', { pages: [{ text }], points: points.map((x) => ({ note: `${x}`.padEnd(60) })) }],
        ['a long text in a list of many short records', [{ text }, ...points.map((x) => ({ note: `${x}`.padEnd(60) }))]],
        ['many messages of several parts', messages],
    ])('%s', (_name, value) => {
        const { length } = JSON.stringify(value);
        const size = chunkBytes({ kind: 'raw', values: [value] });
        expect(size).toBeGreaterThan(length / 2);
        expect(size).toBeLessThan(length * 2);
    });
});

test('a value that contains itself has a size', () => {
    const node: any = { name: 'x' };
    node.children = [node, node];
    expect(chunkBytes(encodeColumn([node]))).toBeLessThan(1e6);
});
