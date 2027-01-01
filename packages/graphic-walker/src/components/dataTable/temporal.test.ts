import { formatTableDate } from './temporal';

describe('temporal table cells and column profiles', () => {
    test.each([undefined, null, '', '   '])('leaves missing and blank dates empty for the caller: %p', value => {
        expect(formatTableDate(value, 480, 0)).toBe('');
    });

    test.each(['not-a-date', '  original input  ', '2024-02-31', '2023-02-29T12:00:00Z', '9007199254740993', BigInt('9007199254740993')])(
        'preserves the original invalid date %p', value => {
            expect(formatTableDate(value, 480, 0)).toBe(String(value));
        }
    );

    test('a display offset cannot turn a boundary timestamp into a broken date', () => {
        expect(formatTableDate(-8640000000000000, 60, 0)).toBe('-8640000000000000');
    });

    test.each([0, BigInt(0), '000000000'])('keeps epoch zero %p and crosses the previous day', value => {
        expect(formatTableDate(value, 480, 0)).toBe('1969-12-31 16:00:00');
    });

    test.each([BigInt('1704067200000'), '1704067200000', new Date('2024-01-01T00:00:00Z')])('absolute times ignore the field offset: %p', value => {
        expect(formatTableDate(value, -345, 120)).toBe('2024-01-01 05:45:00');
    });

    test('calendar dates respect both offsets and explicit UTC dates keep their instant', () => {
        expect(formatTableDate('2024-02-29', -345, 120)).toBe('2024-02-29 07:45:00');
        expect(formatTableDate('2024-02-29T12:34:56', 480, 60)).toBe('2024-02-29 05:34:56');
        expect(formatTableDate('2024-02-29T12:34:56Z', 480, 60)).toBe('2024-02-29 04:34:56');
    });
});
