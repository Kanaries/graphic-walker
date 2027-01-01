import { selectedMark, selectionField } from './selection';

test('Vega selection fields address literal join paths and still escape field syntax', () => {
    expect(selectionField('joined.order.name')).toBe('joined.order.name');
    expect(selectionField('a[b]')).toBe('a\\[b\\]');
    expect(selectionField("customer's")).toBe("customer\\'s");
});

test('a multi-selection keeps its first tuple intact, including null, a whole bin and falsey keys', () => {
    const tuple = { 'joined\\.name': null, bin: [1, 5], code: 0, active: false, label: '', amount: undefined };
    const signal = {
        'joined\\.name': ['Limes'], bin: [1, 5, 9], code: [0, 1], active: [false], label: [''], amount: [],
        vlPoint: { or: [tuple, { 'joined\\.name': 'Limes', bin: [5, 9], code: 1 }] },
    };
    const selected = selectedMark(signal);
    expect(selected).toStrictEqual({ 'joined.name': null, bin: [1, 5], code: 0, active: false, label: '', amount: undefined });
    selected.code = 4;
    expect(tuple.code).toBe(0);
});

test('callbacks without a Vega tuple keep their array-based field values', () => {
    expect(selectedMark({ 'orders.name': ['Figs'], bin: [[0, 2]], code: [null], amount: [] })).toStrictEqual({
        'orders.name': 'Figs', bin: [0, 2], code: null, amount: undefined,
    });
});
