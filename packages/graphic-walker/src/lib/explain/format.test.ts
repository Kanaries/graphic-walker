import { categoryLabel, formatBinRange, formatCell, formatMeasureValue, formatSelectedMember } from './format';

describe('formatMeasureValue', () => {
    it('never leaks float noise', () => {
        expect(formatMeasureValue(11.399379999999999)).toBe('11.4');
        expect(formatMeasureValue(0.30000000000000004)).toBe('0.3');
    });
    it('scales precision with magnitude', () => {
        expect(formatMeasureValue(285014.6)).toBe('285015');
        expect(formatMeasureValue(302.44)).toBe('302.4');
        expect(formatMeasureValue(59.5)).toBe('59.5');
        expect(formatMeasureValue(0.0123456)).toBe('0.0123');
        expect(formatMeasureValue(0)).toBe('0');
        expect(formatMeasureValue(-1234.9)).toBe('-1235');
    });
    it('stays Number()-parseable (description params get re-parsed in tests)', () => {
        for (const v of [285014.6, 302.44, 59.5, -0.5, 1e-4]) {
            expect(Number.isFinite(Number(formatMeasureValue(v)))).toBe(true);
        }
    });
});

describe('formatBinRange', () => {
    it('fixes the reported bin-label regression', () => {
        expect(formatBinRange(11.399379999999999, 17.099069999999998)).toBe('11.4–17.1');
        expect(formatBinRange(15.970000000000002, 20.576)).toBe('16–20.6');
    });
    it('adapts decimals to bin width', () => {
        expect(formatBinRange(0, 1000)).toBe('0–1000');
        expect(formatBinRange(0.02, 0.08)).toBe('0.02–0.08');
    });
});

it('keeps the bin display and distinguishes nested integers from plain numbers and text in evidence cells', () => {
    const ids = [BigInt(1), BigInt(2)];
    expect(formatCell([1, 2])).toBe('1 - 2');
    expect(formatCell(ids)).not.toBe(formatCell([1, 2]));
    expect(formatCell(ids)).not.toBe(formatCell(['1', '2']));
    expect(formatCell({ ids })).toContain('BigInt(2)');
    expect(formatCell(new Date(1))).toBe('1970-01-01T00:00:00.001Z');
    expect(formatCell(null)).toBe('');
});

describe('formatSelectedMember', () => {
    const show = (value: unknown) => formatSelectedMember(value, '(Empty)');

    it('keeps structured members distinct from matching text, including text that already contains quotes', () => {
        const id = BigInt('9007199254740993');
        for (const member of [[], [null], ['x'], [['x']], ['a', 'b'], [1, 2], { id: 1 }, { id }, { id: `BigInt(${id})` }]) {
            const label = show(member);
            expect(show(label)).toBe(JSON.stringify(label));
            expect(show(JSON.stringify(label))).toBe(JSON.stringify(JSON.stringify(label)));
        }
        for (const literal of [' []', '\t{"id":1}', ' "[]" ', '[] ']) {
            expect(show(literal)).toBe(JSON.stringify(literal));
        }
        expect(show({ id })).toContain(String(id));
        expect(show({ id })).not.toBe(show({ id: `BigInt(${id})` }));
        expect(show(['a', 'b'])).not.toBe(show('a - b'));
        expect(show([['x']])).not.toBe(show(['x']));
    });

    it('keeps empty members visible without changing ordinary labels, dates or bin bounds', () => {
        const blanks = [null, '(Empty)', '', '""', ' ', '  ', [], '[]', '"[]"'];
        expect(new Set(blanks.map(show)).size).toBe(blanks.length);
        for (const name of ['East', '[VIP]', '{name}', '"Japan"', 'null', '1 - 2']) expect(show(name)).toBe(name);
        expect(show(new Date(1))).toBe('1970-01-01T00:00:00.001Z');
        expect(show(0.30000000000000004)).toBe('0.3');
        expect(show([1, 2])).toBe('[1,2]');
        expect(formatSelectedMember([1, 2], '(Empty)', true)).toBe('1 - 2');
    });
});

describe('categoryLabel', () => {
    it('renders nested integer IDs without losing digits or confusing them with strings', () => {
        const id = BigInt('9007199254740993');
        const label = categoryLabel({ id });
        expect(label).toContain('9007199254740993');
        for (const value of [String(id), `${id}n`, `BigInt(${id})`]) {
            expect(categoryLabel({ id: value })).not.toBe(label);
        }
        expect(categoryLabel([id, id])).not.toBe(categoryLabel([String(id), String(id)]));
        expect(categoryLabel({ name: 'Alice', x: [1, 2], created: new Date(1) })).toBe('{"name":"Alice","x":[1,2],"created":"1970-01-01T00:00:00.001Z"}');
    });

    it('formats bin tuples and passes strings through', () => {
        expect(categoryLabel([11.399379999999999, 17.099069999999998])).toBe('11.4–17.1');
        expect(categoryLabel('online')).toBe('online');
        expect(categoryLabel(42.00000000001)).toBe('42');
    });
});
