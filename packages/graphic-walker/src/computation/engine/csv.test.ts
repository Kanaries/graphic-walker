import Papa from 'papaparse';
import { createMemorySink, expectSameTable, readTable } from '../../../tests/ingestHelpers';
import { Random } from '../../../tests/random';
import { dropBlankTail, importColumn, transData } from '../../dataSource/utils';
import type { IRow } from '../../interfaces';
import { ingestCsv } from './ingest';

/** What a file gives when it is decoded and parsed whole and then goes through `transData`. The first `firstSlice` bytes decide on the format. */
function expectedTable(bytes: Uint8Array, encoding: string, firstSlice: number) {
    const text = new TextDecoder(encoding).decode(bytes);
    const start = new TextDecoder(encoding).decode(bytes.subarray(0, firstSlice), { stream: true });
    const { delimiter, linebreak } = Papa.parse(start).meta;
    let fields: string[] | undefined;
    const rows: IRow[] = [];
    for (const cells of Papa.parse<string[]>(text, { delimiter, newline: linebreak as '\n' }).data) {
        if (!fields) {
            fields = cells;
        } else if (cells.length === fields.length) {
            const row: IRow = {};
            fields.forEach((field, i) => (row[field] = cells[i]));
            rows.push(row);
        }
    }
    return transData(dropBlankTail(rows));
}

const utf8 = (text: string) => new TextEncoder().encode(text);

async function ingest(bytes: Uint8Array, options: Parameters<typeof ingestCsv>[1] = {}) {
    const { sink, chunks, progress } = createMemorySink();
    const table = await ingestCsv(new Blob([bytes]), options, sink);
    return { table, chunks, progress, rows: readTable(table, chunks) };
}

/** Reads the file in slices of several sizes and compares with the reference. `encoding` is the true one, `chosen` the one picked by the user. */
async function expectParity(content: string | Uint8Array, { encoding = 'utf-8', chosen = encoding, firstSlice = Infinity, rest = [1, 2, 3, 7, 64] } = {}) {
    const bytes = typeof content === 'string' ? utf8(content) : content;
    const expected = expectedTable(bytes, encoding, firstSlice);
    for (const size of rest) {
        const { sink, chunks } = createMemorySink();
        const ingested = ingestCsv(new Blob([bytes]), { encoding: chosen, slices: { first: firstSlice, rest: size } }, sink);
        if (expected.dataSource.length === 0) {
            await expect(ingested).rejects.toThrow('The file has no data.');
        } else {
            expectSameTable(await ingested, chunks, expected);
        }
    }
    return expected;
}

/** Bytes of the first `count` lines. The delimiter is guessed from the first ten rows, so that many belong in the first slice. */
const afterRows = (text: string, count: number) =>
    utf8(
        text
            .split(/(?<=\n|\r(?!\n))/)
            .slice(0, count)
            .join(''),
    ).length;

const lines = (count: number, line: (i: number) => string, newline = '\n') => Array.from({ length: count }, (_, i) => line(i) + newline).join('');

describe('a small file read at once gives what the row reader gives', () => {
    test.each<[string, string]>([
        ['quotes, delimiters and line breaks in cells', 'a,b\n"x,1","line\nbreak"\n"say ""hi""",2\n'],
        ['text behind a closing quote', 'a,b\n"x"y,1\n"z" ,2\n'],
        ['a quote that is never closed', 'a,b\n1,2\n3,"open\n4,5\n'],
        ['no line break at the end', 'a,b\n1,2\n3,4'],
        ['CRLF', 'a,b\r\n1,2\r\n3,4\r\n'],
        ['CR', 'a,b\r1,2\r3,4\r'],
        ['semicolons', 'a;b\n1,5;2\n2,5;3\n'],
        ['tabs', 'a\tb\n1\t2\n'],
        ['semicolons with a blank line, which stay one column', 'a;b\n\n1;2\n'],
        ['duplicate and integer-like headers', 'b,2,a,1,b\n1,2,3,4,5\nx,y,z,u,v\n'],
        ['a header named __proto__', '__proto__,a\n1,2\n3,4\n'],
        ['only a header named __proto__', '__proto__\n1\n2\n'],
        ['headers named like object members', 'constructor,toString,hasOwnProperty\n1,2,3\n'],
        ['an empty header next to others', 'a,,b\n1,2,3\n'],
        ['a header with dots', 'a.b,c d\n1,2\n'],
        ['a blank first line', '\na,b\n1,2\n\n'],
        ['a blank first line and nothing else', '\na,b\n1,2'],
        ['blank lines in a file of one column', 'v\n1\n\n3\n'],
        ['several blank lines at the end of a file of one column', 'v\n1\n\n\n\n'],
        ['one column and nothing but a blank line', 'v\n\n'],
        ['zip codes and long ids', 'zip,id\n02139,12345678901234567890\n10001,12345678901234567891\n'],
        ['amounts', 'a,b\n"1,200",$5\n"3,400",$6.50\n(5),\n'],
        ['days in an order nothing tells', 'd\n01/02/2024\n03/04/2024\n'],
        ['days in an order one cell tells', 'd\n01/02/2024\n13/04/2024\n'],
        ['mostly numbers', 'v\n1\n2\n3\n4\n5\n6\nunknown\n'],
        ['years, flags and places', 'year,is_new,lat\n2019,0,1.5\n2020,1,-3\n'],
        ['rows that are too short or too long', 'a,b\n1\n1,2\n1,2,3\n\n4,5\n'],
        ['no rows', 'a,b\n'],
        ['no fitting rows', 'a,b\n1\n1,2,3\n'],
        ['nothing', ''],
        ['a byte order mark', '\ufeffa,b\n1,2\n'],
        ['a byte order mark and nothing else', '\ufeff'],
        ['an empty column, which is numeric', 'a,b\n1,\n2,\n'],
        ['numbers in unusual forms', 'v\n007\n1.50\n 12 \n0x10\n1e3\n-0\n+5\n.5\n5.\n1e400\n'],
        ['numbers in unusual forms that are finite', 'v,w\n007,-0\n1.50,0\n 12 ,-0.0\n0x10,0.0000001\n1e3,1e21\n,123456789012345678\n'],
        ['the text NaN', 'v\n1\nNaN\n'],
        ['the text Infinity', 'v\n1\nInfinity\n'],
        ['numbers and a text', 'v\n1\n2.5\n-3\nN/A\n'],
        ['dates', 'd,e,f\n2020-01-02,1/2/2020,2020-01-02 03:04:05\n2020-12-31,12/31/2020,2020-01-02 03:04:06\n'],
        ['dates with a gap', 'd,x\n2020-01-02,1\n,2\n'],
        ['dates in two formats', 'd\n2020-01-02\n2020.01.02\n'],
        ['dates and numbers', 'd\n2020-01-02\n2020\n'],
        ['numbers and dates', 'd\n2020\n2020-01-02\n'],
        ['true and null as text', 'v,w\ntrue,null\nfalse,null\n'],
        ['spaces around delimiters', ' a , b \n 1 , 2 \n x , y \n'],
    ])('%s', async (_name, text) => {
        await expectParity(text, { rest: [1] });
    });
});

describe('slice borders do not show', () => {
    const newlines = { LF: '\n', CRLF: '\r\n', CR: '\r' };
    test.each(Object.entries(newlines))('quotes, multi-byte characters and %s', async (_name, newline) => {
        const text =
            lines(12, (i) => `id${i},n,t`, newline) + lines(6, (i) => `"é漢""${newline}😀${i}",${i / 4},""${newline}z,"1",a b`, newline) + 'last,1,"open';
        await expectParity(text, { firstSlice: afterRows(text, 11) });
    });

    test('a file of one column that ends in blank lines', async () => {
        const text = `v\n${lines(12, String)}\n3\n\n`;
        for (const firstSlice of [afterRows(text, 11), utf8(text).length - 1, utf8(text).length]) {
            await expectParity(text, { firstSlice });
        }
    });

    test('a byte order mark in slices of one byte', async () => {
        await expectParity('\ufeffname\né\n漢\n', { firstSlice: 1 });
    });
});

describe('encodings', () => {
    // Written as bytes because TextEncoder knows only UTF-8.
    const gbk = { encoding: 'gbk', word: [0xd6, 0xd0, 0xce, 0xc4], text: '中文' };
    // The second byte of 表 is a backslash and that of ソ too.
    const shiftJis = { encoding: 'shift-jis', word: [0x95, 0x5c, 0x83, 0x5c], text: '表ソ' };
    const eucKr = { encoding: 'euc-kr', word: [0xc7, 0xd1, 0xb1, 0xdb], text: '한글' };
    const big5 = { encoding: 'big5', word: [0xa4, 0xa4, 0xa4, 0xe5], text: '中文' };
    // Four bytes for a character outside the basic plane.
    const gb18030 = { encoding: 'gb18030', word: [0x94, 0x39, 0xda, 0x33], text: '💩' };
    // Has a shift state that lasts until the next escape sequence.
    const iso2022 = { encoding: 'iso-2022-jp', word: [0x1b, 0x24, 0x42, 0x34, 0x41, 0x3b, 0x7a, 0x1b, 0x28, 0x42], text: '漢字' };

    test.each([gbk, shiftJis, eucKr, big5, gb18030, iso2022])('$encoding', async ({ encoding, word, text }) => {
        const bytes = Uint8Array.from([
            ...utf8('k,'),
            ...word,
            ...utf8('\n'),
            ...Array.from({ length: 15 }, (_, i) => [...word, ...utf8(`${i % 3},`), ...word, 10]).flat(),
        ]);
        const expected = await expectParity(bytes, { encoding, firstSlice: word.length + 40 });
        expect(expected.fields[1].name).toBe(text);
        expect(expected.dataSource[1]).toEqual({ gwc_0: `${text}1`, gwc_1: text });
    });

    const utf16 = (text: string, isLittleEndian: boolean) => {
        const view = new DataView(new ArrayBuffer(text.length * 2));
        for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i), isLittleEndian);
        return new Uint8Array(view.buffer);
    };

    test.each([
        ['UTF-8', 'gbk', utf8('\ufeff中,a\n文,😀\n')],
        ['UTF-16 LE', 'utf-8', utf16('\ufeff中,a\n文,😀\n', true)],
        ['UTF-16 BE', 'utf-8', utf16('\ufeff中,a\n文,😀\n', false)],
        ['UTF-16 LE', 'utf-16be', utf16('\ufeff中,a\n文,😀\n', true)],
    ])('the byte order mark of %s wins over %s', async (_name, encoding, bytes) => {
        for (const first of [bytes.length, 14]) {
            const { table, rows } = await ingest(bytes, { encoding, slices: { first, rest: 1 } });
            expect(table.meta.map((field) => field.name)).toEqual(['中', 'a']);
            expect(rows).toEqual([{ gwc_0: '文', gwc_1: '😀' }]);
        }
    });

    test('UTF-16 without a mark', async () => {
        await expectParity(utf16('中,a\n文,😀\n漢,b\n', true), { encoding: 'utf-16', firstSlice: 20 });
        await expectParity(utf16('中,a\n文,😀\n漢,b\n', false), { encoding: 'utf-16be', firstSlice: 20 });
    });
});

test('columns whose type the user has chosen', async () => {
    const random = new Random(77);
    const pool = ['1', '2.5', '1,200', 'NA', '', 'x', '01/02/2024', '13/02/2024', '2024-01-02 10:00', '20240131', '02139', 'true'];
    for (let round = 0; round < 300; round++) {
        const cells = Array.from({ length: 1 + random.int(20) }, () => random.pick(pool));
        const choice = {
            semanticType: random.pick(['quantitative', 'temporal', 'nominal', 'ordinal'] as const),
            dateOrder: random.pick([undefined, 'mdy', 'dmy'] as const),
        };
        const rows = cells.map((v) => ({ v, w: 'x' }));
        const { sink, chunks } = createMemorySink();
        const text = `v,w\n${cells.map((v) => `"${v}",x\n`).join('')}`;
        const table = await ingestCsv(new Blob([text]), { choices: { gwc_0: choice } }, sink);
        const { values, notices, ...role } = importColumn(rows, ['v'], choice);
        expect(readTable(table, chunks).map((row) => row.gwc_0)).toEqual(values);
        expect(table.meta[0]).toMatchObject(role);
        expect(table.notices!.gwc_0 ?? []).toEqual(notices);
        expect(table.meta[1].semanticType).toBe('nominal');
    }
});

test('random files', async () => {
    const random = new Random(20240607);
    const numbers = ['0', '1', '-1', '12.5', '-0', '007', '1.50', '', ' 3 ', '1e3', '0x1f', '123456789.123', '99999999999999999999', '0.1'];
    const dates = ['2020-01-02', '2021-11-30', '1/2/2020', '2020-01-02 03:04:05'];
    const texts = [
        'a',
        'long enough to be a slice of its parent',
        'é',
        '漢字',
        '😀',
        '"q"',
        '"a ""b"" c"',
        '"x,y;z"',
        '"two\nlines"',
        '"cr\r\nlf"',
        'N/A',
        'a"b',
        ' "s" ',
    ];
    const broken = ['"open', '"x"y', '""z"'];
    let withRows = 0;
    for (let round = 0; round < 400; round++) {
        const delimiter = random.pick([',', ',', ';', '\t', '|']);
        const newline = random.pick(['\n', '\n', '\r\n', '\r']);
        const pools = Array.from({ length: 1 + random.int(5) }, () =>
            random.pick([numbers, numbers, dates, texts, [...numbers, 'x'], [...texts, ...dates, ...numbers]]),
        );
        const header = pools.map((_, i) => random.pick([`c${i}`, `c${i}`, `c${i}`, '1', 'c0', '"h, é"', '']));
        const row = () => {
            const cells = pools.map((pool) => (random.chance(0.002) ? random.pick(broken) : random.pick(pool)));
            if (random.chance(0.03)) cells.pop();
            if (random.chance(0.03)) cells.push('extra');
            return cells.join(delimiter);
        };
        const text = [header.join(delimiter), ...Array.from({ length: random.int(40) }, row)].join(newline) + (random.chance(0.7) ? newline : '');
        const size = utf8(text).length;
        const { dataSource } = await expectParity(text, {
            firstSlice: random.pick([size, 1 + random.int(size)]),
            rest: [1 + random.int(5), 1 + random.int(size)],
        });
        if (dataSource.length > 0) withRows++;
    }
    expect(withRows).toBeGreaterThan(300);
});

test('a single text in the last of many rows brings back the text of all numbers', async () => {
    const special: Record<number, string> = { 5: '1.50', 70001: '"1,250"', 70002: ' 12 ', 70003: '', 140001: 'N/A', 140002: '1e3' };
    const text = (last: string) => `i,v\n${lines(200_000, (i) => `${i},${i === 199_999 ? last : (special[i] ?? i / 8)}`)}`;
    for (const last of ['a word', '1']) {
        const bytes = utf8(text(last));
        const { sink, chunks } = createMemorySink();
        const table = await ingestCsv(new Blob([bytes]), { slices: { first: 1000, rest: 1_000_000 } }, sink);
        expect(table.chunkRows).toBe(65536);
        expect(table.meta[1].semanticType).toBe(last === '1' ? 'quantitative' : 'nominal');
        expectSameTable(table, chunks, expectedTable(bytes, 'utf-8', 1000));
        if (last === '1') expect([...chunks.values()].every((chunk) => chunk.kind === 'number')).toBe(true);
    }
});

test('a piece that the parser gets in many parts', async () => {
    const random = new Random(31);
    const cells = ['"x,1"', '"two\r\nlines"', '"say ""hi"""', '"é漢😀"', 'a"b', '12', '', `"${'long '.repeat(50)}"`];
    const rows = (count: number) => lines(count, () => `${random.pick(cells)},${random.pick(cells)}`, '\r\n');
    const veryLong = `"${'very long\r\n'.repeat(60_000)}",end\r\n`;
    await expectParity(`a,b\r\n${rows(20_000)}${veryLong}${rows(20_000)}1,"open`, { rest: [1] });
});

test('a quoted column without any delimiter is read quickly', async () => {
    const bytes = utf8(`"name"${lines(300_000, (i) => `\n"some text ${i}"`, '')}`);
    const start = Date.now();
    const { table } = await ingest(bytes);
    expect(Date.now() - start).toBeLessThan(5000);
    expect(table.rowCount).toBe(300_000);
});

test('a cancel arrives while a single piece of a file is worked on', async () => {
    const { sink, progress } = createMemorySink();
    let isCancelled = false;
    const checkAborted = () => {
        if (isCancelled) throw new Error('cancelled');
    };
    const file = new Blob([`a,b\n${lines(100_000, (i) => `"some text ${i}",${i}`)}`]);
    // Every look at the clock takes a second.
    let now = 0;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
    const sendCancel = (done: number) => {
        progress.push(done);
        setTimeout(() => (isCancelled = true), 0);
    };
    try {
        await expect(ingestCsv(file, {}, { ...sink, progress: sendCancel, checkAborted })).rejects.toThrow('cancelled');
    } finally {
        clock.mockRestore();
    }
    expect(progress[progress.length - 1]).toBeLessThan(0.5);
});

test('the length of the text is known', async () => {
    const text = `a,b\n${lines(20_000, (i) => `${i},漢字${i}`)}1,2,3`;
    const { table } = await ingest(utf8(text), { slices: { first: 100, rest: 5000 } });
    expect(Math.abs(table.textLength - text.length)).toBeLessThan(10);
});

test('progress rises to 1', async () => {
    const { progress } = await ingest(utf8(`a,b\n${lines(50, (i) => `${i},x`)}`), { slices: { first: 100, rest: 50 } });
    expect(progress.length).toBeGreaterThan(3);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress[progress.length - 1]).toBe(1);
});

test('a quote that is never closed in a large file is an error that names the row', async () => {
    const filler = new Blob([lines(100_000, () => 'one more row')]);
    const file = new Blob(['a,b\n1,2\n3,"open\n', ...Array(60).fill(filler)]);
    await expect(ingestCsv(file, {}, createMemorySink().sink)).rejects.toThrow('row 3 is too long, most likely because a quote in it is never closed');
});

test('an aborted caller stops the reading', async () => {
    const { sink } = createMemorySink();
    let checks = 0;
    const checkAborted = () => {
        if (++checks === 3) throw new Error('cancelled');
    };
    const file = new Blob([`a\n${lines(1000, String)}`]);
    await expect(ingestCsv(file, { slices: { first: 100, rest: 100 } }, { ...sink, checkAborted })).rejects.toThrow('cancelled');
    expect(checks).toBe(3);
});
