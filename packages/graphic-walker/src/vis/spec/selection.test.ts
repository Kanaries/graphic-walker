import type { IViewField } from '../../interfaces';
import { toVegaSpec } from '../../lib/vega';
import { emptyVisualConfig, initEncoding } from '../../utils/save';
import { imputedPathMember, indexPathRows, pathSelection, restoreSelection, scopeMark, selectedMark, selectionProjection } from './selection';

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
        return specs.map(spec => spec.params?.[0]?.select.fields.map((fid: string) => spec.usermeta?.gwSelection?.[fid] ?? fid) as string[]);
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

describe('Vega path selections', () => {
    const dim = (fid: string): IViewField => ({ fid, name: fid, analyticType: 'dimension', semanticType: 'nominal' });
    const measure: IViewField = { ...dim('value'), analyticType: 'measure', semanticType: 'quantitative', aggName: 'sum' };
    const encodings = {
        ...initEncoding(), rows: [dim('outer'), dim('region'), measure], columns: [dim('year'), dim('date')],
        color: [dim('orders.name')], opacity: [dim('level')], size: [dim('width')], details: [dim('id')], text: [dim('label')],
    };
    const series = { region: 'East', year: 2024, 'orders.name': 'A', level: 0 };
    const point = { ...series, outer: 'North', date: '2024-01-05', value: 42, width: 3, id: 7, label: 'First' };

    test.each(['line', 'area', 'trail'])('%s keeps the drawn facets and grouping channels only', markType => {
        const expected = markType === 'line' ? { ...series, width: 3 } : series;
        expect(scopeMark(point, markType, encodings, true)).toEqual(expected);
        expect(scopeMark(point, markType, encodings, false)).toEqual(expected);
    });

    test('a leading imputed zero can lack the alias of a joined series', () => {
        const items = [{ datum: { _impute: true } }, { datum: { ...point, alias: 'A', shifted: 2024, year: 2025 } }];
        const member = imputedPathMember(items, ['alias', 'shifted', 'level'], { alias: 'orders.name', shifted: 'year' });
        expect(member).toEqual({ 'orders.name': 'A', year: 2024, level: 0 });
        const selected = { ...point, 'orders.name': undefined, year: undefined, level: null };
        expect(scopeMark(selected, 'area', encodings, true, member)).toEqual({ ...series, level: null });
        expect(imputedPathMember(items.slice(1), ['alias'])).toBeUndefined();
    });

    test('only raw measures may become series predicates', () => {
        const color = { ...encodings, color: [measure] };
        expect(scopeMark(point, 'area', color, false)).toEqual({ region: 'East', year: 2024, value: 42, level: 0 });
        expect(scopeMark(point, 'area', color, true)).toEqual({ region: 'East', year: 2024, level: 0 });
    });

    test('a separate vertex mark keeps its individual observation', () => {
        expect(scopeMark(point, 'symbol', encodings, true)).toEqual(point);
    });

    test('only real path members point back to pre-transform rows in their actual drawn order', () => {
        const config = { ...emptyVisualConfig, geoms: ['area'], limit: 3 };
        const rows = [point, { ...point, date: '2024-01-06', __gw_path_row: 999 }, { ...point, date: '2024-01-07' }];
        expect(indexPathRows(rows, encodings, { ...config, limit: -1 })).toBeUndefined();
        expect(indexPathRows(rows, encodings, { ...config, geoms: ['point'] })).toBeUndefined();
        const indexed = indexPathRows(rows, encodings, config)!;
        const [a, b, c] = indexed.data;
        expect(b.__gw_path_row).toBe(999);
        expect(indexed.members([
            { datum: { _impute: true } }, { datum: { ...b, date: Date.UTC(2024, 0, 6) } },
            { datum: c, defined: false }, { datum: a },
        ])).toEqual([rows[1], rows[0]]);
        expect(indexed.members([{ datum: a }, { datum: {} }])).toEqual([]);
        expect(point).not.toHaveProperty('__gw_path_row_');
    });

    test.each([false, true])('Shift toggles keep the first remaining path when the second path is imputed: %s', imputed => {
        const select = pathSelection(['id'], { id: 'orders.name' });
        const a = { unit: 'left', values: [undefined] };
        const b = { unit: 'right', values: [imputed ? undefined : 'B'] };
        const first = [{ datum: { _impute: true } }, { datum: { id: 'A' } }];
        const second = [...(imputed ? [{ datum: { _impute: true } }] : []), { datum: { id: 'B' } }];
        const initial = select([a], first[0].datum, first);
        expect(initial?.member).toEqual({ 'orders.name': 'A' });
        expect(select([a, b], second[0].datum, second)).toBe(initial);
        expect(select([a], second[0].datum, second)).toBe(initial);
        const remaining = select([b], first[0].datum, first);
        expect(remaining?.items).toBe(second);
        expect(remaining?.member).toEqual(imputed ? { 'orders.name': 'B' } : undefined);
        expect(select([{ values: ['C'] }], first[0].datum, first)).toBeUndefined();
    });
});
