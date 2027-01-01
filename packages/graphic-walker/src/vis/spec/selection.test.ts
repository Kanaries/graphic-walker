import type { IViewField } from '../../interfaces';
import { toVegaSpec } from '../../lib/vega';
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

describe('selection fields', () => {
    const dimension = (fid: string): IViewField => ({ fid, name: fid, analyticType: 'dimension', semanticType: 'nominal' });
    const total: IViewField = { ...dimension('total'), analyticType: 'measure', semanticType: 'quantitative', aggName: 'sum' };
    const name = dimension('orders.name');
    const other = { shape: name, text: dimension('label'), theta: dimension('angle'), radius: dimension('distance') };

    function selections(geomType: string, overrides: Partial<Parameters<typeof toVegaSpec>[0]> = {}) {
        const specs = toVegaSpec({
            geomType, ...other, rows: [], columns: [], defaultAggregated: true, dataSource: [], interactiveScale: false,
            layoutMode: 'auto', width: 300, height: 200, stack: 'stack', mediaTheme: 'light', vegaConfig: {}, ...overrides,
        });
        return specs.map(spec => spec.params?.[0]?.select.fields);
    }

    test('only active grouping fields participate, including joined names', () => {
        expect(selections('point')).toEqual([['orders.name']]);
        expect(selections('text')).toEqual([['label']]);
        expect(selections('arc')[0].sort()).toEqual(['angle', 'distance', 'label']);
        expect(selections('boxplot')).toEqual([undefined]);
    });

    test('raw measures can select source rows, and aggregate values never become row predicates', () => {
        expect(selections('arc', { text: undefined, theta: total })).toEqual([['distance']]);
        expect(selections('arc', { text: undefined, theta: total, defaultAggregated: false })[0].sort()).toEqual(['distance', 'total']);
        expect(selections('text', { text: { ...total, aggName: 'expr' }, defaultAggregated: false })).toEqual([[]]);
    });

    test('repeated panes project the grouping field once even when it also drives color', () => {
        const fields = selections('point', { color: name, rows: [total, { ...total, fid: 'cost' }] });
        expect(fields).toHaveLength(2);
        for (const pane of fields) expect(pane.filter(fid => fid === name.fid)).toEqual([name.fid]);
    });
});
