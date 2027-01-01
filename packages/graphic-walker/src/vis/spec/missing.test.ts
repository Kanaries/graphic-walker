import * as vega from 'vega';
import { compile } from 'vega-lite';
import type { IRow, ISemanticType, IViewField } from '../../interfaces';
import { toVegaSpec } from '../../lib/vega';
import { restoreSelection, selectedMark } from './selection';
import { NO_DATA_COLOR } from './missing';
import { addMissingTooltipFormat, formatNumberOrNull, formatTimeOrNull } from './tooltip';

vega.expressionFunction('formatNumberOrNull', function (this: any, value: any, specifier?: string) {
    return formatNumberOrNull(value, specifier, this.context.dataflow.locale());
});
vega.expressionFunction('formatTimeOrNull', function (this: any, value: any, format: any) {
    return formatTimeOrNull(value, format, this.context.dataflow.locale());
});
vega.expressionFunction('formatBin', (value: any) => `${value}`);

const localOffset = new Date().getTimezoneOffset();
const dimension = (fid: string, semanticType: ISemanticType, extra: Partial<IViewField> = {}): IViewField => ({
    fid,
    name: fid,
    semanticType,
    analyticType: 'dimension',
    ...(semanticType === 'temporal' ? { offset: localOffset } : {}),
    ...extra,
});
const measure = (fid: string): IViewField => ({ fid, name: fid, semanticType: 'quantitative', analyticType: 'measure', aggName: 'sum' });

const category = dimension('c', 'nominal');
const date = dimension('d', 'temporal');
const value = measure('v');

type Options = Partial<Parameters<typeof toVegaSpec>[0]>;

function specsOf(dataSource: IRow[], options: Options): any[] {
    return toVegaSpec({
        rows: [],
        columns: [],
        interactiveScale: false,
        dataSource,
        layoutMode: 'fixed',
        width: 300,
        height: 200,
        defaultAggregated: true,
        geomType: 'auto',
        stack: 'stack',
        mediaTheme: 'light',
        vegaConfig: {},
        displayOffset: localOffset,
        ...options,
    });
}

async function draw(dataSource: IRow[], options: Options) {
    const vegaConfig: any = { customFormatTypes: true, ...(options.vegaConfig as any) };
    const [spec] = specsOf(dataSource, { ...options, vegaConfig });
    const compiled = compile(addMissingTooltipFormat(spec, vegaConfig), { config: vegaConfig }).spec;
    const view = new vega.View(vega.parse(compiled), { renderer: 'none' });
    await view.runAsync();
    const items: any[] = [];
    const walk = (mark: any) => {
        for (const item of mark.items ?? []) {
            if (item.marktype || mark.marktype === 'group') (item.items ?? []).forEach(walk);
            else if (/marks$/.test(mark.name ?? '')) items.push(item);
        }
    };
    walk((view as any).scenegraph().root);
    return { spec, view: view as any, items };
}

test.each(['No.', 'orders.No.', 'a..b', '.x', "customer's", 'a[b]', 'Sales/Cost', 'orders.name'])(
    'a compiled point selection preserves the literal field %s', async fid => {
        const { spec, view, items } = await draw([{ [fid]: 'A', v_sum: 7, __gw_selected_0: 'keep' }], {
            rows: [value], columns: [dimension(fid, 'nominal')], geomType: 'bar',
        });
        expect(items).toHaveLength(1);
        const fields = view.signal('geom_tuple_fields');
        const values = spec.params[0].select.fields.map((id: string) => items[0].datum[id]);
        await view.change('geom_store', vega.changeset().insert([{ unit: '', fields, values }])).runAsync();
        expect(selectedMark(restoreSelection(view.signal('geom'), spec.usermeta?.gwSelection))).toMatchObject({ [fid]: 'A' });
        expect(items[0].datum.__gw_selected_0).toBe('keep');
        view.finalize();
    }
);

describe('dates', () => {
    test('a chart whose first date is missing still has a time axis', async () => {
        const { view, items } = await draw(
            [
                { d: null, v_sum: 7 },
                { d: '2024-01-01 10:00:00', v_sum: 5 },
                { d: '2024-01-03 10:00:00', v_sum: 4 },
            ],
            { rows: [value], columns: [date], geomType: 'point' }
        );
        const local = (text: string) => Date.parse(`${text}Z`);
        expect(view.scale('x').domain().map(Number)).toEqual([local('2024-01-01T10:00:00'), local('2024-01-03T10:00:00')]);
        expect(items).toHaveLength(2);
    });

    test.each([0, -480])('a joined date-only string drives the time axis and selection at equal offsets (%i)', async offset => {
        const fid = 'orders.date';
        const { spec, view, items } = await draw([{ [fid]: '2024-01-05', v_sum: 30 }, { [fid]: '2024-01-06', v_sum: 45 }], {
            rows: [value], columns: [dimension(fid, 'temporal', { offset })], displayOffset: offset, geomType: 'point',
        });
        try {
            expect(items).toHaveLength(2);
            expect(view.scale('x').domain().map(Number)).toEqual([Date.UTC(2024, 0, 5), Date.UTC(2024, 0, 6)]);
            const point = items.find(item => item.datum.v_sum === 30);
            const fields = view.signal('geom_tuple_fields');
            const values = spec.params[0].select.fields.map((id: string) => point.datum[id]);
            await view.change('geom_store', vega.changeset().insert([{ unit: '', fields, values }])).runAsync();
            expect(selectedMark(restoreSelection(view.signal('geom'), spec.usermeta.gwSelection))[fid]).toBe(Date.UTC(2024, 0, 5));
        } finally { view.finalize(); }
    });

    test.each(['orders.date', 'Date [UTC]'])('a grouping date on bar Text keeps its original unshifted string for %s', async fid => {
        const { spec, view, items } = await draw([{ c: 'East', [fid]: '2024-01-05', v_sum: 30 }], {
            rows: [category], columns: [value], text: dimension(fid, 'temporal'), geomType: 'bar',
        });
        const alias = spec.params[0].select.fields.find((id: string) => spec.usermeta.gwSelection[id] === fid);
        expect(items[0].datum[alias]).toBe('2024-01-05');
        view.finalize();
    });

    test('a column without any date is not transformed', () => {
        const [spec] = specsOf([{ d: null, v_sum: 7 }], { rows: [value], columns: [date], displayOffset: localOffset + 60 });
        expect(spec.transform).toBeUndefined();
    });

    test('a field on two channels and in the details is shifted once', () => {
        const [spec] = specsOf([{ d: 1704067200000, v_sum: 7 }], { rows: [value], columns: [date], color: date, details: [date], displayOffset: 480 });
        expect(spec.transform).toEqual([{ calculate: 'isValid(datum["d"])?(datum["d"]-28800000):null', as: 'd' }]);
    });

    test.each([
        ['a date', '2024-01-05', localOffset],
        ['a timestamp', Date.UTC(2024, 0, 5, 1), 0],
    ])('the details show the day of %s', async (_, d, displayOffset) => {
        const { items } = await draw([{ c: 'a', d, v_sum: 7 }], { rows: [value], columns: [category], details: [date], displayOffset });
        expect(items[0].tooltip.d).toBe('Jan 05, 2024');
    });

    test('a joined date in Details uses the literal shifted timestamp for selection', async () => {
        const fid = 'orders.date';
        const timestamp = Date.UTC(2024, 0, 5, 1);
        const { spec, items } = await draw([{ c: 'a', [fid]: timestamp, v_sum: 7 }], {
            rows: [value], columns: [category], details: [dimension(fid, 'temporal')], displayOffset: 480,
        });
        const alias = spec.params[0].select.fields.find((name: string) => spec.usermeta.gwSelection[name] === fid);
        expect(items[0].datum[alias]).toBe(timestamp - 8 * 3600000);
        expect(items[0].datum[fid]).toBe(timestamp - 8 * 3600000);
    });

    test('a mark is selected by the time of a date that is only in the details', async () => {
        const rows = [
            { c: 'a', d: '2024-01-05', v_sum: 7 },
            { c: 'b', d: null, v_sum: 3 },
        ];
        for (const dataSource of [rows, rows.slice(0, 1)]) {
            const { spec, items } = await draw(dataSource, { rows: [value], columns: [category], details: [date] });
            expect(spec.params[0].select.fields).toContain('d');
            expect(items.map((item) => item.datum.d)).toEqual([Date.UTC(2024, 0, 5), null].slice(0, dataSource.length));
            expect(items.map((item) => item.tooltip.d)).toEqual(['Jan 05, 2024', 'null'].slice(0, dataSource.length));
        }
    });
});

describe('missing values in texts', () => {
    const rows = [
        { c: 'a', v_sum: 5, d: null },
        { c: 'b', v_sum: null, d: '2024-01-05' },
    ];

    test.each([undefined, '.2f'])('a text mark without a number is empty, number format %s', async (numberFormat) => {
        const { items } = await draw(rows, { rows: [category], text: value, geomType: 'text', vegaConfig: { numberFormat } as any });
        expect(items.map((item) => item.text)).toEqual([numberFormat ? '5.00' : '5', '']);
        expect(items.map((item) => item.tooltip.c)).toEqual(['a', 'b']);
        expect(items.map((item) => item.tooltip['sum(v)'])).toEqual([numberFormat ? '5.00' : '5', 'null']);
    });

    test('a text mark without a date is empty', async () => {
        const { items } = await draw(rows, { rows: [category], text: date, geomType: 'text' });
        expect(items.map((item) => item.text)).toEqual(['', 'Jan 05, 2024']);
        expect(items.map((item) => item.tooltip.d)).toEqual(['null', 'Jan 05, 2024']);
    });

    test('details show a missing number and date as null', async () => {
        const { items } = await draw([{ c: 'a', v_sum: 5, w_sum: null, d: null }], {
            rows: [value],
            columns: [category],
            details: [measure('w'), date],
        });
        expect(items[0].tooltip).toMatchObject({ 'sum(w)': 'null', d: 'null' });
    });

    test.each([
        ['year', '2024'],
        ['quarter', '2024 Q1'],
        ['month', 'Jan 2024'],
        // Vega-Lite names a week after its first day, a Sunday
        ['week', '2023 W53'],
        ['day', 'Jan 05, 2024'],
        ['hour', 'Jan 05, 2024 00:00'],
        ['minute', 'Jan 05, 2024 00:00'],
        ['second', 'Jan 05, 2024 00:00:00'],
        ['iso_year', '2024'],
        ['iso_week', '2024 W01'],
    ] as const)('a tooltip on the time unit %s', async (timeUnit, expected) => {
        const options: Options = { rows: [category], columns: [dimension('d', 'temporal', { timeUnit })], geomType: 'text', text: category };
        // the row without a date is filtered out, but brings in the custom format
        const { items } = await draw([{ c: 'a', d: '2024-01-05' }, { c: 'b', d: null }], options);
        expect(items.map((item) => item.tooltip.d)).toEqual([expected]);
        // the texts match those of Vega-Lite
        const [spec] = specsOf([{ c: 'a', d: '2024-01-05' }], options);
        const plain: any = new vega.View(vega.parse(compile(spec).spec), { renderer: 'none' });
        await plain.runAsync();
        const texts: string[] = [];
        plain.scenegraph().root.items[0].items.forEach((mark: any) => mark.name === 'marks' && mark.items.forEach((item: any) => texts.push(item.tooltip.d)));
        expect(texts).toEqual([expected]);
        // and a missing date has none
        const text = dimension('d', 'temporal', { timeUnit });
        const {
            items: [mark],
        } = await draw([{ c: 'a', d: null }], { rows: [category], text, geomType: 'text' });
        expect([mark.text, mark.tooltip.d]).toEqual(['', 'null']);
    });

    test('tooltips of a chart with several measures use the number format too', () => {
        const [spec] = specsOf([{ c: 'a', v_sum: null, w_sum: 2 }], { rows: [value, measure('w')], columns: [category] });
        const { tooltip } = addMissingTooltipFormat(spec, { numberFormat: '.2f' }).encoding;
        expect(tooltip.find((item: any) => item.type === 'quantitative')).toMatchObject({ formatType: 'formatNumberOrNull', format: '.2f' });
    });

    test('only the fields that miss a value need a format of this app', () => {
        const options: Options = { rows: [value], columns: [category], color: date, details: [measure('w')] };
        const formatTypes = (row: IRow) => {
            const [spec] = specsOf([{ c: 'a', d: '2024-01-05', v_sum: 1, w_sum: 0 }, row], options);
            const { tooltip } = addMissingTooltipFormat(spec, {}).encoding;
            return Object.fromEntries(tooltip.filter((item: any) => item.formatType).map((item: any) => [item.field, item.formatType]));
        };
        expect(formatTypes({ c: null, d: '2024-01-06', v_sum: 2, w_sum: 3 })).toEqual({});
        expect(formatTypes({ c: 'b', d: '2024-01-06', v_sum: 2, w_sum: null })).toEqual({ w_sum: 'formatNumberOrNull' });
        expect(formatTypes({ c: 'b', d: null, v_sum: 2, w_sum: 3 })).toEqual({ d: 'formatTimeOrNull' });
        expect(formatTypes({ c: 'b', d: 'unknown', v_sum: 2, w_sum: 3 })).toEqual({ d: 'formatTimeOrNull' });
    });

    test('a field whose name has special characters is found in the rows', () => {
        const [spec] = specsOf([{ c: 'a', 'v.x_sum': 1 }, { c: 'b', 'v.x_sum': null }], { rows: [measure('v.x')], columns: [category] });
        const { tooltip } = addMissingTooltipFormat(spec, {}).encoding;
        expect(tooltip.map((item: any) => item.formatType)).toEqual([undefined, 'formatNumberOrNull']);
    });
});

describe('bars without a value', () => {
    const rows = [
        { c: 'a', v_sum: 5, s_sum: 1 },
        { c: 'b', v_sum: null, s_sum: null },
        { c: 'e', v_sum: 10, s_sum: null },
    ];

    test.each(['stack', 'none'] as const)('keep their category on the axis, stack mode %s', async (stack) => {
        const { view, items } = await draw(rows, { rows: [value], columns: [category], stack });
        expect(view.scale('x').domain()).toEqual(['a', 'b', 'e']);
        expect(view.scale('y').domain()).toEqual([0, 10]);
        expect(items.map((item) => item.height > 0)).toEqual([true, false, true]);
        expect(items[1].tooltip['sum(v)']).toBe('null');
    });

    test('stay inside the plot when the axis does not start at zero', async () => {
        const { items } = await draw(rows, { rows: [value], columns: [category], stack: 'none', vegaConfig: { scale: { zero: false } } as any });
        expect(items[1].height).toBe(0);
        expect(items[1].y).toBeLessThanOrEqual(200);
    });

    test('a horizontal bar', async () => {
        const { view, items } = await draw(rows, { rows: [category], columns: [value] });
        expect(view.scale('y').domain()).toEqual(['a', 'b', 'e']);
        expect(items[1].width).toBe(0);
    });

    test('a bar without a color value is grey, not the color of 0', async () => {
        const { view, items } = await draw(rows, { rows: [value], columns: [category], color: measure('s') });
        expect(items).toHaveLength(3);
        expect(items[2].fill).toBe(NO_DATA_COLOR);
        expect(items[0].fill).not.toBe(NO_DATA_COLOR);
        expect(view.scale('color').domain()).toEqual([1, 1]);
    });

    test('the filter of Vega-Lite stays in every other case', () => {
        const mark = (dataSource: IRow[], options: Options) => specsOf(dataSource, options)[0].mark;
        expect(mark([{ c: 'a', v_sum: 1 }], { rows: [value], columns: [category] })).not.toHaveProperty('invalid');
        expect(mark([...rows, { c: 'f', v_sum: NaN }], { rows: [value], columns: [category] })).not.toHaveProperty('invalid');
        expect(mark(rows, { rows: [value], columns: [category], geomType: 'point' })).not.toHaveProperty('invalid');
        expect(mark(rows, { rows: [value], columns: [category], geomType: 'line' })).not.toHaveProperty('invalid');
        expect(mark([{ d: '2024-01-05', v_sum: null }], { rows: [value], columns: [date], geomType: 'bar' })).not.toHaveProperty('invalid');
        expect(mark([{ s_sum: 1, v_sum: null }], { rows: [value], columns: [measure('s')], geomType: 'bar' })).not.toHaveProperty('invalid');
    });
});

test('the bin step is read from the first row that is in a bin', () => {
    const bin = dimension('b', 'quantitative', { computed: true, expression: { op: 'bin', as: 'b', params: [] } });
    const [spec] = specsOf([{ b: null, v_sum: 1 }, { b: [10, 20], v_sum: 2 }], { rows: [value], columns: [bin], geomType: 'bar' });
    expect(spec.encoding.x.bin.step).toBe(10);
    expect(spec.mark).not.toHaveProperty('invalid');
});

test.each(['Date]', "'24 date", 'Order[', 'orders.No.', 'orders.day'])(
    'a shifted date field %s is safe as both a channel and a selection field', async fid => {
        const timestamp = Date.UTC(2024, 0, 5, 1);
        const { spec, items, view } = await draw([{ [fid]: timestamp, v_sum: 7 }], {
            rows: [value], columns: [dimension(fid, 'temporal')], displayOffset: 480, geomType: 'point',
        });
        expect(items).toHaveLength(1);
        const alias = spec.params[0].select.fields.find((key: string) => spec.usermeta.gwSelection[key] === fid);
        expect(items[0].datum[alias]).toBe(timestamp - 8 * 3600000);
        view.finalize();
    }
);

describe.each(['Date]', "'24 date", 'Order[', 'Date [UTC]', 'orders.day'])('offset for %s without a point projection', fid => {
    const when = dimension(fid, 'temporal');
    test('the time channel is still usable on a box plot', async () => {
        const timestamp = Date.UTC(2024, 0, 5, 1);
        const { spec, view } = await draw([1, 2, 4].map(v => ({ [fid]: timestamp, v, __gw_selected_0: 99 })), {
            rows: [value], columns: [when], geomType: 'boxplot', displayOffset: 480, defaultAggregated: false,
        });
        expect(spec.params).toBeUndefined();
        const datum = view.data('data_0')[0];
        expect(datum.__gw_selected_0).toBe(99);
        expect(+datum[spec.transform[0].as]).toBe(timestamp - 8 * 3600000);
        view.finalize();
    });

    test.each([true, false])('the text and missing predicate read the same date when selection is %s', async includeSelection => {
        const { items, view, spec } = await draw([{ c: 'A', [fid]: '2024/01/05' }, { c: 'B', [fid]: null }], {
            rows: [category], text: when, geomType: 'text', displayOffset: 480, includeSelection,
        });
        expect(spec.encoding.text.condition.test.field).toBe(spec.encoding.text.field);
        expect(items.map(item => item.text)).toEqual([expect.stringMatching(/\S/), '']);
        view.finalize();
    });
});
