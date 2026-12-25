import { isLossyInteger, isMissingCell, orderDate, parseDateCell, parseNumberCell } from './parseCell';

describe('parseNumberCell', () => {
    test.each([
        ['12', 12],
        [' -3.5 ', -3.5],
        ['.5', 0.5],
        ['1e3', 1000],
        ['1.2E-5', 0.000012],
        ['1,234', 1234],
        ['-1,234,567.89', -1234567.89],
        ['$12.5', 12.5],
        ['-$12.5', -12.5],
        ['$-12.5', -12.5],
        ['US$ 1,000', 1000],
        ['€3', 3],
        ['¥1,200', 1200],
        ['1200円', 1200],
        ['12%', 12],
        ['(1,234)', -1234],
        ['\u22125', -5],
    ])('%s is %d', (cell, value) => {
        expect(parseNumberCell(cell)?.value).toBe(value);
    });

    test.each(['', 'x', '1 2', '0x1F', '1,23', '1,2345', '0,250', '12,34,567', '1.2.3', '12 apples', 'Infinity', '(-5)', '$', '%', '--5', '2024-01-01'])('%s is no number', (cell) => {
        expect(parseNumberCell(cell)).toBeNull();
    });

    test('only finite numbers count, and booleans are none', () => {
        expect(parseNumberCell(3)?.value).toBe(3);
        expect(parseNumberCell(Infinity)).toBeNull();
        expect(parseNumberCell(true)).toBeNull();
        expect(parseNumberCell([1])).toBeNull();
    });
});

test('digits that a number cannot hold are recognised', () => {
    expect(['02139', '007', '12345678901234567890', '00'].every(isLossyInteger)).toBe(true);
    expect(['0', '10', '0.5', '9007199254740991', 'x', 7].some(isLossyInteger)).toBe(false);
});

test('marks for a missing value', () => {
    expect(['', '  ', null, undefined, NaN, 'NA', 'n/a', 'NULL', 'None', '-', '--'].every(isMissingCell)).toBe(true);
    expect([0, '0', false, 'no', 'x'].some(isMissingCell)).toBe(false);
});

describe('parseDateCell', () => {
    const day = (year: number, month: number, d: number) => expect.objectContaining({ year, month, day: d });

    test.each([
        ['2024-01-05', 2024, 1, 5],
        ['2024/1/5', 2024, 1, 5],
        ['2024.01.05', 2024, 1, 5],
        ['20240105', 2024, 1, 5],
        ['2024年1月5日', 2024, 1, 5],
        ['2024年1月', 2024, 1, 1],
        ['2024년 1월 5일', 2024, 1, 5],
        ['2024-02', 2024, 2, 1],
        ['2024/2', 2024, 2, 1],
        ['Jan 5, 2024', 2024, 1, 5],
        ['January 5th 2024', 2024, 1, 5],
        ['5 Sept 2024', 2024, 9, 5],
        ['05-Jan-2024', 2024, 1, 5],
        ['May 2024', 2024, 5, 1],
    ])('%s', (cell, year, month, d) => {
        expect(parseDateCell(cell)).toEqual(day(year, month, d));
    });

    test('times and zones', () => {
        const at = (h: number, m = 0, s = 0, ms = 0) => ((h * 60 + m) * 60 + s) * 1000 + ms;
        expect(parseDateCell('2024-01-05 10:30')).toMatchObject({ time: at(10, 30) });
        expect(parseDateCell('2024-01-05 10:30')?.zone).toBeUndefined();
        expect(parseDateCell('2024-01-05T10:30:15.1234567Z')).toMatchObject({ time: at(10, 30, 15, 123), zone: 0 });
        expect(parseDateCell('2024-01-05T10:30:15+08:00')).toMatchObject({ zone: -480 });
        expect(parseDateCell('2024-01-05 10:30:15 -0530')).toMatchObject({ zone: 330 });
        expect(parseDateCell('1/5/2024 12:05 AM')).toMatchObject({ time: at(0, 5) });
        expect(parseDateCell('1/5/2024 1:05 pm')).toMatchObject({ time: at(13, 5) });
    });

    test.each([
        '2024-02-30',
        '2023-02-29',
        '2024-13-01',
        '2024-01-01 25:00',
        '2024-01-01 10:61',
        '32/13/2024',
        '1/5/24',
        '1001-02',
        '2024-1-5-6',
        'Foo 5, 2024',
        'Room 2024',
        '2024',
        'version 2024-01-05',
        '2024-01/05',
    ])('%s is no date', (cell) => {
        expect(parseDateCell(cell)).toBeNull();
    });

    test('the order of day and month is left open, unless only one is possible', () => {
        const both = parseDateCell('01/02/2024')!;
        expect(orderDate(both, 'mdy')).toEqual(day(2024, 1, 2));
        expect(orderDate(both, 'dmy')).toEqual(day(2024, 2, 1));
        const one = parseDateCell('13/02/2024')!;
        expect(orderDate(one, 'mdy')).toBeNull();
        expect(orderDate(one, 'dmy')).toEqual(day(2024, 2, 13));
    });
});
