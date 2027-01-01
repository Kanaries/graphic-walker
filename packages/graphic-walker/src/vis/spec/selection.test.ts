import { restoreSelection, selectedMark, selectionProjection } from './selection';

test('selection aliases never replace existing fields or normalize similar ids', () => {
    const projection = selectionProjection(['a.b', 'a..b', '__gw_selected_1', 'a.b'], [{ __gw_selected_0: 'reserved' }]);
    expect(projection.fields).toEqual(['__gw_selected_2', '__gw_selected_3', '__gw_selected_1']);
    expect(restoreSelection({ __gw_selected_2: [1], __gw_selected_3: [2] }, projection.aliases)).toEqual({ 'a.b': [1], 'a..b': [2] });
});

test('a multi-selection keeps its first tuple intact, including null, a whole bin and falsey keys', () => {
    const tuple = { '__gw_selected_0': null, bin: [1, 5], code: 0, active: false, label: '', amount: undefined };
    const signal = {
        '__gw_selected_0': ['Limes'], bin: [1, 5, 9], code: [0, 1], active: [false], label: [''], amount: [],
        vlPoint: { or: [tuple, { '__gw_selected_0': 'Limes', bin: [5, 9], code: 1 }] },
    };
    const values = restoreSelection(signal, { __gw_selected_0: 'joined.name' });
    expect(values.vlPoint.or[1]['joined.name']).toBe('Limes');
    const selected = selectedMark(values);
    expect(selected).toStrictEqual({ 'joined.name': null, bin: [1, 5], code: 0, active: false, label: '', amount: undefined });
    selected.code = 4;
    expect(tuple.code).toBe(0);
});

test('callbacks without a Vega tuple keep their array-based field values', () => {
    expect(selectedMark({ 'orders.name': ['Figs'], bin: [[0, 2]], code: [null], amount: [] })).toStrictEqual({
        'orders.name': 'Figs', bin: [0, 2], code: null, amount: undefined,
    });
});
