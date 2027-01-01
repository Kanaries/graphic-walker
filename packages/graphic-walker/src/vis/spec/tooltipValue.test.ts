import { escapeHTML, formatValue } from 'vega-tooltip';
import { formatVegaTooltip } from './tooltipValue';
import { stringifyMember } from '../../utils';

const high = BigInt('9007199254740993');
const low = high - BigInt(1);
const render = (value: unknown, depth = 2) => formatVegaTooltip(value, escapeHTML, depth);

test('tooltip cells retain exact BigInts and distinguish literal type tags without changing their source', () => {
    const ids = Object.freeze([high, low, String(high), `${high}n`, `BigInt(${high})`, `String(BigInt(${high}))`]);
    const data = Object.freeze({ Region: Object.freeze({ ids }), Sales: '13.50' });
    const html = render(data);
    expect(html).toContain(JSON.stringify({
        ids: [`BigInt(${high})`, `BigInt(${low})`, String(high), `${high}n`, `String(BigInt(${high}))`, `String(String(BigInt(${high})))`],
    }));
    expect(html).toContain('<td class="value">13.50</td>');
    expect(data.Region.ids[0]).toBe(high);
});

test('a host BigInt.toJSON cannot round tooltip values', () => {
    const previous = Object.getOwnPropertyDescriptor(BigInt.prototype, 'toJSON');
    Object.defineProperty(BigInt.prototype, 'toJSON', { configurable: true, value() { return Number(this); } });
    try {
        expect(render({ Region: { id: high } })).toContain('{"id":"BigInt(9007199254740993)"}');
        expect(JSON.stringify({ id: high })).toEqual('{"id":9007199254740992}');
    } finally {
        if (previous) Object.defineProperty(BigInt.prototype, 'toJSON', previous);
        else Reflect.deleteProperty(BigInt.prototype, 'toJSON');
    }
});

test('a custom object can serialize to a BigInt even if the host also serializes BigInts', () => {
    const previous = Object.getOwnPropertyDescriptor(BigInt.prototype, 'toJSON');
    const host = jest.fn(() => 'rounded');
    const custom = jest.fn(() => high);
    Object.defineProperty(BigInt.prototype, 'toJSON', { configurable: true, value: host });
    try {
        const value = { raw: low, custom: { toJSON: custom } };
        const expected = `{"raw":"BigInt(${low})","custom":"BigInt(${high})"}`;
        expect(render({ Region: value })).toContain(expected);
        expect(host).toHaveBeenCalledTimes(1);
        expect(custom).toHaveBeenCalledTimes(1);
        expect(stringifyMember(value)).toBe(expected);
        expect(host).toHaveBeenCalledTimes(2);
        expect(custom).toHaveBeenCalledTimes(2);
    } finally {
        if (previous) Object.defineProperty(BigInt.prototype, 'toJSON', previous);
        else Reflect.deleteProperty(BigInt.prototype, 'toJSON');
    }
});

test('a cell serializing to undefined keeps its row and is read once', () => {
    const toJSON = jest.fn(() => undefined);
    const html = render({ skip: undefined, keep: { toJSON } });
    expect(html).toBe('<table><tr><td class="key">keep</td><td class="value">undefined</td></tr></table>');
    expect(toJSON).toHaveBeenCalledTimes(1);
});

test('structured entries and BigInts in a tooltip list use the supplied sanitizer', () => {
    const sanitize = jest.fn(escapeHTML);
    const html = formatVegaTooltip([{ name: '<em>&', id: high }, high], sanitize, 2);
    expect(html).toContain('{"name":"&lt;em>&amp;","id":"BigInt(9007199254740993)"}');
    expect(html).not.toContain('<em>');
    expect(html).toContain(', BigInt(9007199254740993)]');
    expect(sanitize).toHaveBeenCalledTimes(2);
    expect(render([high, `BigInt(${high})`])).toBe(`[BigInt(${high}), String(BigInt(${high}))]`);
});

test('Vega depth and cycle handling still apply to structured members with BigInts', () => {
    const node: Record<string, unknown> = { id: high, child: { name: 'East', refs: [{ id: low }] } };
    node.self = node;
    const html = render({ Region: node }, 1);
    expect(html).toContain('{"id":"BigInt(9007199254740993)","child":{"name":"East","refs":"[Object]"},"self":"[Circular]"}');
});

test('ordinary Vega formatting, missing values and reserved title/image cells are unchanged', () => {
    const now = new Date(123);
    for (const value of [
        'East', null, false, 0, high, { title: 'Region <X>', image: 'plot.png', v: null, missing: undefined, n: 3, bin: [1, 2], now },
        ['<item>', true, 3, { a: ['x', 'y'] }, now], { a: { b: { c: { d: 1 } } }, date: '2024-01-01' },
    ]) expect(render(value)).toBe(formatValue(value, escapeHTML, 2));
});
