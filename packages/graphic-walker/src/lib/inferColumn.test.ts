import { readColumn } from './inferColumn';

const read = (cells: unknown[], name = 'value', options = {}) => readColumn(cells, name, options);
const role = (cells: unknown[], name = 'value') => {
    const { semanticType, analyticType } = read(cells, name);
    return `${semanticType} ${analyticType}`;
};

describe('missing values', () => {
    test('stay missing in a number column', () => {
        expect(read(['10', '', '20', ' ', 'N/A', '-', null, undefined])).toMatchObject({
            semanticType: 'quantitative',
            values: [10, null, 20, null, null, null, null, null],
        });
    });
    test('do not turn a date column into text', () => {
        expect(read(['2024-01-01', '', null, '0000-00-00', '2024-02-01'])).toMatchObject({
            semanticType: 'temporal',
            values: ['2024-01-01', null, null, null, '2024-02-01'],
        });
    });
    test('are kept as written in a text column, where NA can be a real value', () => {
        expect(read(['NA', 'US', '', undefined])).toMatchObject({ semanticType: 'nominal', values: ['NA', 'US', '', null] });
    });
    test('a column without any value is text, not a column of zeros', () => {
        expect(read(['', '', ''])).toMatchObject({ semanticType: 'nominal', analyticType: 'dimension', values: ['', '', ''] });
        expect(role([null, null])).toBe('nominal dimension');
    });
    test('do not hide the values of a sparse column', () => {
        const cells: unknown[] = new Array(20000).fill('');
        cells[13] = '5';
        expect(read(cells)).toMatchObject({ semanticType: 'quantitative' });
    });
});

describe('numbers', () => {
    test('separators, currencies and percent signs are read', () => {
        expect(read(['1,234', '56']).values).toEqual([1234, 56]);
        expect(read(['$1,234.5', '$3']).values).toEqual([1234.5, 3]);
        expect(read(['12%', '3.5%']).values).toEqual([12, 3.5]);
    });
    test('amounts on different scales stay text', () => {
        expect(role(['$5', '€5'])).toBe('nominal dimension');
        expect(role(['5%', '5'])).toBe('nominal dimension');
    });
    test('digits that would change as a number stay text', () => {
        expect(read(['02139', '10001'])).toMatchObject({ semanticType: 'nominal', values: ['02139', '10001'] });
        const ids = ['12345678901234567890', '12345678901234567891'];
        expect(read(ids)).toMatchObject({ semanticType: 'nominal', values: ids });
    });
    test('a few other words keep the column as text, and are reported', () => {
        const cells = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'unknown'];
        expect(read(cells)).toMatchObject({
            semanticType: 'nominal',
            values: cells,
            notice: { type: 'mostly_number', invalid: 1, total: 10, sample: 'unknown' },
        });
        expect(read(['1', 'a', 'b', 'c', 'd', 'e']).notice).toBeUndefined();
    });
    test('a wrong cell that the sample misses is still found', () => {
        const cells = Array.from({ length: 5001 }, (_, i) => String(i * 1.5));
        cells[3] = 'x';
        expect(read(cells)).toMatchObject({ semanticType: 'nominal', notice: { invalid: 1, total: 5001 } });
    });
});

describe('dates', () => {
    const offset = -480;
    test('days are stored one way, however they are written', () => {
        for (const cells of [
            ['2024/1/5', '2024/10/15'],
            ['1/5/2024', '10/15/2024'],
            ['5/1/2024', '15/10/2024'],
            ['2024年1月5日', '2024年10月15日'],
            ['Jan 5, 2024', 'Oct 15, 2024'],
            ['20240105', '20241015'],
            [20240105, 20241015],
        ]) {
            expect(read(cells)).toMatchObject({ semanticType: 'temporal', analyticType: 'dimension', values: ['2024-01-05', '2024-10-15'] });
        }
    });
    test('times are stored as timestamps, in the zone they are written in or else in the given one', () => {
        const utc = Date.UTC(2024, 0, 5, 2);
        expect(read(['2024-01-05 10:00', ''], 'value', { offset }).values).toEqual([utc, null]);
        expect(read(['2024-01-05T10:00:00+08:00', '2024-01-05T02:00:00Z'], 'value', { offset: 0 }).values).toEqual([utc, utc]);
        expect(read(['2024-01-05', '2024-01-05 10:00'], 'value', { offset }).values).toEqual([utc - 10 * 3600000, utc]);
    });
    test('one day above 12 settles the order for the whole column', () => {
        const { values, notice } = read(['01/02/2024', '13/02/2024']);
        expect(values).toEqual(['2024-02-01', '2024-02-13']);
        expect(notice).toBeUndefined();
    });
    test('an open order is month first, reported, and can be switched', () => {
        const cells = ['01/02/2024', '03/04/2024'];
        expect(read(cells)).toMatchObject({ values: ['2024-01-02', '2024-03-04'], notice: { type: 'ambiguous_date', order: 'mdy', sample: '01/02/2024' } });
        expect(read(cells, 'value', { semanticType: 'temporal', dateOrder: 'dmy' })).toMatchObject({
            values: ['2024-02-01', '2024-04-03'],
            notice: { order: 'dmy' },
        });
    });
    test('dots are day first; the same day and month need no question', () => {
        expect(read(['01.02.2024'])).toMatchObject({ values: ['2024-02-01'], notice: undefined });
        expect(read(['01/01/2024', '02/02/2024']).notice).toBeUndefined();
    });
    test('orders that contradict each other stay text', () => {
        const cells = ['13/01/2024', '01/13/2024'];
        expect(read(cells)).toMatchObject({ semanticType: 'nominal', values: cells });
    });
    test('days that do not exist stay text', () => {
        expect(role(['2024-02-31', '2024-01-01'])).toBe('nominal dimension');
    });
});

describe('what a number is for', () => {
    test.each([
        ['Year', ['2019', '2020'], 'ordinal dimension'],
        ['birthYear', [1990, 1985], 'ordinal dimension'],
        ['年份', ['2019', '2020'], 'ordinal dimension'],
        ['month', ['1', '12'], 'ordinal dimension'],
        ['survived', ['0', '1', '1'], 'nominal dimension'],
        ['user_id', ['1', '2', '3'], 'nominal dimension'],
        ['userId', [11, 12], 'nominal dimension'],
        ['订单号', ['1001', '1002'], 'nominal dimension'],
        ['phone', ['13800138000', '13900139000'], 'nominal dimension'],
        ['latitude', ['19.2', '-45.6'], 'quantitative dimension'],
        ['lng', [120.1, 121.5], 'quantitative dimension'],
        ['created_at', [1704067200, 1704153600], 'temporal dimension'],
        ['yearMonth', ['202401', '202412'], 'temporal dimension'],
        ['active', [true, false], 'nominal dimension'],
    ])('%s', (name, cells, expected) => {
        expect(role(cells, name)).toBe(expected);
    });

    test.each([
        ['price', ['1999', '2020']],
        ['year_sales', ['120000', '99000']],
        ['yearly income', ['2000', '2100']],
        ['sales per year', ['1900', '2100']],
        ['children', ['0', '1', '2', '3']],
        ['mobile', ['120', '340']],
        ['paid', ['10', '20']],
        ['cost per hour', ['10', '20']],
        ['days', ['3', '20']],
        ['flat', ['12.5', '80.1']],
        ['latitude', ['190', '20']],
        ['amount', ['202401', '202402']],
        ['all_ones', ['1', '1']],
        ['ratio', ['0.0', '1.0']],
    ])('%s is a measure', (name, cells) => {
        expect(role(cells, name)).toBe('quantitative measure');
    });

    test('dimensions made of numbers are stored as numbers, so they can still be averaged', () => {
        expect(read(['0', '1', ''], 'survived').values).toEqual([0, 1, null]);
        expect(read(['2019', ''], 'year').values).toEqual([2019, null]);
    });
    test('coordinates carry their role', () => {
        expect(read(['19.2'], 'lat').geoRole).toBe('latitude');
        expect(read(['19.2'], 'Longitude').geoRole).toBe('longitude');
        expect(read(['19.2'], 'price').geoRole).toBeUndefined();
    });
});

describe('a type chosen by the user', () => {
    test('text to numbers: what cannot be read becomes empty and is reported', () => {
        expect(read(['1', '2', 'x', ''], 'value', { semanticType: 'quantitative' })).toEqual({
            semanticType: 'quantitative',
            analyticType: 'measure',
            values: [1, 2, null, null],
            notice: { type: 'unreadable', invalid: 1, total: 3, sample: 'x' },
        });
    });
    test('codes to numbers', () => {
        expect(read(['02139', '10001'], 'value', { semanticType: 'quantitative' }).values).toEqual([2139, 10001]);
        expect(read([true, false, null], 'value', { semanticType: 'quantitative' }).values).toEqual([1, 0, null]);
    });
    test('numbers to categories become a dimension', () => {
        expect(read(['3', '1'], 'value', { semanticType: 'nominal' })).toMatchObject({ analyticType: 'dimension', values: [3, 1] });
        expect(read(['$3', '$1'], 'value', { semanticType: 'nominal' }).values).toEqual(['$3', '$1']);
        expect(read(['1/5/2024', '2/6/2024'], 'value', { semanticType: 'nominal' }).values).toEqual(['1/5/2024', '2/6/2024']);
    });
    test('years and unix times to dates', () => {
        expect(read(['2019', '2020'], 'year', { semanticType: 'temporal' }).values).toEqual(['2019-01-01', '2020-01-01']);
        expect(read([1704067200], 'value', { semanticType: 'temporal' }).values).toEqual([1704067200000]);
    });
    test('compact dates next to a wrong cell', () => {
        expect(read(['20240105', 'x'], 'value', { semanticType: 'temporal' }).values).toEqual(['2024-01-05', null]);
    });
});
