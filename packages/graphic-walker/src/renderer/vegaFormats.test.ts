import { vegaFormats } from './vegaFormats';

test.each([
    [',.2f', '.0%', '%Y-%m-%d'],
    ['$,.2f', '+.1%', '%a, %b %-d (%H:%M:%S.%L)'],
    ['.3~s', '08.2f', '%Y年%m月%d日 %_H:%M %%'],
    ['*>10d', '.2p', '%Y-%m-%dT%H:%M:%S%Z'],
])('preserves %s, %s and %s', (numberFormat, normalizedNumberFormat, timeFormat) => {
    const format = { numberFormat, normalizedNumberFormat, timeFormat };
    expect(vegaFormats(format)).toEqual(format);
});

test.each(['', 'a"b', "a'b", 'a\\b', 'a\nb', 'a'.repeat(129), ['.2f'], 42].map((value) => ({ value })))('omits invalid formats without overriding defaults ($value)', ({ value }) => {
    const format = { numberFormat: value, normalizedNumberFormat: value, timeFormat: value };
    expect(vegaFormats(format as any)).toStrictEqual({});
});

test('validates each format independently', () => {
    expect(vegaFormats({ numberFormat: '%Y', normalizedNumberFormat: '.0%', timeFormat: '%?' })).toEqual({ normalizedNumberFormat: '.0%' });
});
