import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { WorksheetModel } from '../../../../worksheet-renderer/src/types';
import type { IViewField } from '../../interfaces';
import { chart, dim, drawn, mea } from './testing';

const cat = dim('Cat'), region = dim('Region'), sales = mea('Sales');
const data = [10, 20, 8, 9, 6, 15, 7].map((Sales, i) => ({
    Sales, Cat: 'AABCABC'[i], Region: i < 4 ? 'East' : 'West', Rank: [1, 1, 2, 4, 1, 2, 4][i],
}));
const pie = (theta: IViewField, color: IViewField | undefined, raw: boolean) =>
    chart({
        theta: [theta], color: color ? [color] : [],
        dimensions: [theta, ...[cat, region].filter(f => f.fid !== theta.fid)], measures: [sales],
    }, { geoms: ['arc'], defaultAggregated: !raw });
const scene = (model: WorksheetModel) => {
    const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    return items.filter(item => item.kind === 'shape' && item.selection);
};

describe.each([false, true])('categorical angles, raw = %s', raw => {
    test('a category on angle and color occupies one sector, including every source record at that position', async () => {
        const { model, csv, sent } = await drawn(pie(cat, cat, raw), data);
        expect(sent).toHaveLength(1);
        const arcs = scene(model);
        const categories = raw ? 'AABCABC' : 'ABC';
        expect(arcs).toHaveLength(categories.length);
        expect(model.colors).toEqual(['A', 'B', 'C']);
        expect(model.legends[0].entries.map(entry => entry.label)).toEqual(['A', 'B', 'C']);
        expect(csv).toEqual([['Cat', ...categories].join('\n')]);
        const paths = new Map<string, string>();
        for (const [index, mark] of model.panes[0].marks.entries()) {
            const member = categories[index];
            const slot = 'ABC'.indexOf(member);
            expect([mark.start, mark.end]).toEqual([slot / 3, (slot + 1) / 3]);
            expect(arcs[index].selection!.predicates).toEqual([{ field: 'Cat', value: member }]);
            expect(arcs[index].tooltip).toBe('Cat: ' + member);
            if (paths.has(member)) expect(arcs[index].path).toBe(paths.get(member));
            paths.set(member, arcs[index].path!);
        }
        expect(new Set(paths.values()).size).toBe(3);
    });

    test('a different color retains the original draw order and the two identifying fields', async () => {
        const { model, csv, sent } = await drawn(pie(region, cat, raw), [...data].reverse());
        expect(sent).toHaveLength(1);
        const arcs = scene(model);
        expect(arcs).toHaveLength(raw ? 7 : 6);
        expect(model.colors).toEqual(['A', 'B', 'C']);
        expect(csv[0].split('\n')[0]).toBe('Cat,Region');
        expect(csv[0].split('\n')).toHaveLength(arcs.length + 1);
        expect(model.panes[0].marks.map(m => m.record.Cat).join('')).toBe(raw ? 'CBACBAA' : 'CBACBA');
        for (const [index, mark] of model.panes[0].marks.entries()) {
            const { Region, Cat } = mark.record;
            expect([mark.start, mark.end]).toEqual(Region === 'East' ? [0, .5] : [.5, 1]);
            expect(arcs[index].selection!.predicates).toEqual([{ field: 'Cat', value: Cat }, { field: 'Region', value: Region }]);
            expect(arcs[index].tooltip).toBe('Cat: ' + Cat + '\nRegion: ' + Region);
        }
    });

    test('ordinal numbers identify equal sectors while a quantitative dimension supplies magnitudes', async () => {
        const ordinal = await drawn(pie({ ...dim('Rank'), semanticType: 'ordinal' }, undefined, raw), data);
        const numeric = await drawn(pie({ ...dim('Rank'), semanticType: 'quantitative' }, undefined, raw), data);
        const total = raw ? 15 : 7;
        const length = raw ? 7 : 3;
        expect(scene(ordinal.model)).toHaveLength(length);
        expect(scene(numeric.model)).toHaveLength(length);
        for (const mark of ordinal.model.panes[0].marks) expect(mark.end - mark.start).toBeCloseTo(1 / 3);
        for (const mark of numeric.model.panes[0].marks) expect(mark.end - mark.start).toBeCloseTo(mark.record.Rank / total);
        expect(ordinal.csv).toEqual(numeric.csv);
    });
});

test('temporal angles use elapsed time from the earliest timestamp, including epoch zero', async () => {
    const date = { ...dim('Date'), semanticType: 'temporal' as const, offset: 0 };
    const spec = pie(date, undefined, true);
    const { model, csv } = await drawn(spec, [0, 10000, 50000, 'bad', null].map(Date => ({ Date })));
    expect(scene(model).map(p => p.selection!.values.Date)).toEqual([0, 10000, 50000]);
    expect(model.panes[0].marks.slice(0, 3).map(m => [m.start, m.end])).toEqual([[0, 0], [0, .2], [0, 1]]);
    expect(csv[0]).toBe('Date\n0\n10000\n50000\nbad\n');
    const repeated = await drawn(spec, [{ Date: '2024-02-01' }, { Date: '2024-02-01' }]);
    expect(repeated.model.panes[0].marks.map(m => [m.start, m.end])).toEqual([[0, .5], [0, .5]]);
});

test('binned angle projects the two bounds rather than counting members', async () => {
    const bin: IViewField = {
        ...dim('Bin'), semanticType: 'ordinal', computed: true,
        expression: { op: 'bin', as: 'Bin', num: 6, params: [{ type: 'field', value: 'Sales' }] },
    };
    const { model, csv } = await drawn(pie(bin, undefined, false), [0, 2, 22, 23, 24, 59, 60].map(Sales => ({ Sales })));
    expect(model.panes[0].marks.map(m => [m.start, m.end])).toEqual([[0, .2], [.4, .6], [1, 1.2]]);
    expect(scene(model).map(p => p.selection!.values.Bin)).toEqual([[0, 10], [20, 30], [50, 60]]);
    expect(csv).toEqual(['Bin\n0 – 10\n20 – 30\n50 – 60']);
});

test('a coincident category is labelled with the visible sector value', async () => {
    const c = pie(region, cat, false);
    c.encodings.text = [sales];
    const { model } = await drawn(c, [{ Cat: 'A', Region: 'East', Sales: 111 }, { Cat: 'B', Region: 'East', Sales: 222 }]);
    const visible = scene(model).at(-1)!;
    expect(visible.tooltip).toContain('222');
    const labels = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter(p => p.layer === 'body' && p.kind === 'text');
    expect(labels.map(p => p.text)).toEqual(['222']);
});

test('a drilled SQL date preserves its elapsed-time scale before and after drilling', async () => {
    const date: IViewField = { ...dim('Date'), semanticType: 'temporal', offset: 0 };
    const drill: IViewField = { ...dim('Month'), semanticType: 'temporal', computed: true, timeUnit: 'month',
        expression: { op: 'dateTimeDrill', as: 'Month', params: [{ type: 'field', value: 'Date' }, { type: 'value', value: 'month' }, { type: 'offset', value: 0 }] } };
    const expr: IViewField = { ...dim('Copy'), semanticType: 'temporal', computed: true,
        expression: { op: 'expr', as: 'Copy', params: [{ type: 'sql', value: '"Date"' }] } };
    for (const field of [drill, expr]) {
        const c = pie(field, undefined, false);
        c.encodings.dimensions.push(date);
        c.config.timezoneDisplayOffset = 0;
        const { model } = await drawn(c, [0, 1, 3].map(month => ({ Date: Date.UTC(2024, month, 1) })));
        if (field === drill) expect(model.panes[0].marks.map(m => [m.start, m.end])).toEqual([[0, 31 / 121], [31 / 121, 60 / 121], [91 / 121, 1]]);
        else expect(model.panes[0].marks.map(m => [m.start, m.end])).toEqual([[0, 0], [0, 31 / 91], [0, 1]]);
    }
});

test('a date copied to both color and angle keeps calendar labels', async () => {
    const date: IViewField = { ...dim('Date'), semanticType: 'temporal', offset: 0 };
    const expr: IViewField = { ...dim('Copy'), semanticType: 'temporal', computed: true,
        expression: { op: 'expr', as: 'Copy', params: [{ type: 'sql', value: '"Date"' }] } };
    const c = pie(expr, expr, false);
    c.encodings.dimensions.push(date);
    c.config.timezoneDisplayOffset = 0;
    const { model } = await drawn(c, [2, 1, 0].map(month => ({ Date: Date.UTC(2024, month, 1) })));
    // Time now has a continuous color scale. Every observation still has its own date and color.
    expect(model.colorScale?.domain).toEqual([0, 2].map(month => Date.UTC(2024, month, 1)));
    expect(scene(model).map(p => p.selection!.values.Copy).sort()).toEqual([0, 1, 2].map(month => Date.UTC(2024, month, 1)));
    expect(new Set(scene(model).map(p => p.fill)).size).toBe(3);
    expect(scene(model).map(p => p.tooltip)).toContain('Copy: Jan 1, 2024');
});

test('sorting a categorical facet never requests a sum of a text category', async () => {
    const c = pie(cat, cat, false);
    c.layout.pieFacets = true;
    c.encodings.rows = [{ ...region, sort: 'ascending' }];
    c.encodings.text = [cat];
    const { sent, model } = await drawn(c, data);
    const views = sent.flatMap(query => query.workflow.flatMap(step => step.type === 'view' ? step.query : []));
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ op: 'aggregate', measures: [] });
    expect(scene(model)).toHaveLength(6);
});

test.each([
    { unit: 'iso_year', dates: ['2020-01-02', '2021-01-04', '2022-01-04'], labels: ['2020', '2021', '2022'], weeks: [53, 52, 52] },
    { unit: 'iso_year', dates: ['2024-01-01', '2024-12-30'], labels: ['2024', '2025'], weeks: [52, 52] },
    { unit: 'iso_week', dates: ['2020-12-31', '2021-01-04', '2021-01-11'], labels: ['2020 W53', '2021 W01', '2021 W02'], weeks: [1, 1, 1] },
] as const)('drilled $unit sectors at $dates use adjacent ISO boundaries after the display shift', async ({ unit, dates, labels, weeks }) => {
    const date: IViewField = { ...dim('Date'), semanticType: 'temporal', offset: 0 };
    const drill: IViewField = { ...dim('Period'), semanticType: 'temporal', computed: true, timeUnit: unit,
        expression: { op: 'dateTimeDrill', as: 'Period', params: [{ type: 'field', value: 'Date' }, { type: 'value', value: unit }, { type: 'offset', value: 0 }] } };
    const c = pie(drill, drill, false);
    c.encodings.dimensions.push(date);
    c.config.timezoneDisplayOffset = -480;
    const { model } = await drawn(c, dates.map(d => ({ Date: Date.parse(d + 'T00:30:00+08:00') })));
    const marks = model.panes[0].marks;
    expect(marks).toHaveLength(weeks.length);
    expect(model.legends[0].kind).toBe('ramp');
    expect(model.legends[0].entries.map(e => e.label)).toEqual([labels[0], labels.at(-1)]);
    expect(new Set(scene(model).map(p => p.fill)).size).toBe(weeks.length);
    const total = weeks.reduce<number>((a, b) => a + b, 0);
    for (let i = 0; i < marks.length; ++i) {
        expect(marks[i].start).toBe(i === 0 ? 0 : marks[i - 1].end);
        expect(marks[i].end! - marks[i].start!).toBeCloseTo(weeks[i] / total);
        expect(scene(model)[i].tooltip).toBe('Period: ' + labels[i]);
        expect(scene(model)[i].selection!.predicates).toEqual([{ field: 'Period', value: marks[i].record.Period }]);
    }
    expect(marks.at(-1)!.end).toBe(1);
});

test('temporal angles preserve signed epoch strings and bigint keys at their elapsed-time positions', async () => {
    const date = { ...dim('Date'), semanticType: 'temporal' as const, offset: 300 };
    const spec = pie(date, undefined, true);
    spec.config.timezoneDisplayOffset = 480;
    const values = ['-1704067200000', BigInt(0), BigInt(1704067200000), '1704067200000'];
    const { model, csv } = await drawn(spec, values.map(Date => ({ Date })));
    const arcs = scene(model);
    expect(arcs.map(p => p.selection!.values.Date)).toEqual(values);
    expect(model.panes[0].marks.map(m => m.end)).toEqual([0, .5, 1, 1]);
    expect(csv[0].split('\n')).toEqual(['Date', ...values.map(String)]);
    for (const p of arcs) expect(p.tooltip).toContain(model.format.time(Number(p.selection!.values.Date) - 480 * 60000));
});
