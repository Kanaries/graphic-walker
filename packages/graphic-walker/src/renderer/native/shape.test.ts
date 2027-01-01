import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { MEA_KEY_ID, MEA_VAL_ID } from '../../constants';
import type { IRow } from '../../interfaces';
import { chartToQuery } from '../../utils/workflow';
import { chartToWorksheet, markFields } from './adapter';
import { calc, chart, dim, drawn, local, mea } from './testing';

const data = [
    { Cat: 'A', Region: 'East', Sales: 10, Weight: 5 },
    { Cat: 'A', Region: 'East', Sales: 20, Weight: 5 },
    { Cat: 'B', Region: 'East', Sales: 8, Weight: 30 },
    { Cat: 'C', Region: 'East', Sales: 9, Weight: 4 },
    { Cat: 'A', Region: 'West', Sales: 6, Weight: 2 },
    { Cat: 'B', Region: 'West', Sales: 15, Weight: 40 },
    { Cat: 'C', Region: 'West', Sales: 7, Weight: 7 },
];
const axes = { rows: [mea('Sales')], columns: [dim('Cat')] };
const point = { ...axes, shape: [mea('Weight')] };

async function scene(c: ReturnType<typeof chart>, rows: IRow[] = data) {
    const { model, plan, csv } = await drawn(c, rows);
    const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    return { model, plan, csv, marks: items.filter(p => p.selection), body: items.filter(p => p.layer === 'body'), legend: items.filter(p => p.layer === 'legend' && p.symbol) };
}

test('point shape uses the distinct measure results in ascending order for the symbols and legend', async () => {
    const c = chart(point, { geoms: ['point'] });
    expect(chartToWorksheet(c).notes).toEqual(['Weight on Shape uses a symbol per distinct value. Use Size to show magnitude.']);
    const { model, marks, csv, legend } = await scene(c);
    expect(model.channels.shape?.members).toEqual([11, 12, 70]);
    expect(model.legends[0]).toMatchObject({ channel: 'shape', title: 'sum(Weight)', entries: [{ label: '11' }, { label: '12' }, { label: '70' }] });
    expect(legend.map(p => p.symbol)).toEqual(['circle', 'square', 'triangle-up']);
    expect(marks.map(p => [p.selection!.values.__ws_shape, p.symbol])).toEqual([[12, 'square'], [70, 'triangle-up'], [11, 'circle']]);
    expect(marks[0].tooltip).toBe('sum(Sales): 36\nCat: A\nsum(Weight): 12');
    expect(markFields(marks[0].selection!.predicates)).toEqual({ Cat: 'A' });
    expect(csv).toEqual(['Cat,sum(Sales),sum(Weight)\nA,36,12\nB,23,70\nC,16,11']);
});

test('raw shape retains ties and the source value for selection, including zero and null, and cycles after eight symbols', async () => {
    const c = chart(point, { geoms: ['point'], defaultAggregated: false });
    const { marks } = await scene(c);
    expect(marks.map(p => p.symbol)).toEqual(['triangle-up', 'triangle-up', 'diamond', 'square', 'circle', 'triangle-right', 'cross']);
    expect(markFields(marks[0].selection!.predicates)).toEqual({ Cat: 'A', Sales: 10, Weight: 5 });
    const values = [5, 3, -2, 0, null, 42, 51, -100, 8, 11, 14];
    const more = await scene(c, values.map((Weight, i) => ({ Cat: 'C' + i, Sales: i, Weight })));
    expect(more.model.channels.shape?.members).toEqual([null, -100, -2, 0, 3, 5, 8, 11, 14, 42, 51]);
    expect(more.marks.map(p => p.symbol)).toEqual([
        'triangle-right', 'diamond', 'triangle-up', 'cross', 'circle', 'square', 'triangle-up', 'square', 'triangle-down', 'triangle-left', 'circle',
    ]);
});

test.each(['point', 'circle', 'rect'])('a repeated measure on %s Shape is exported once per aggregation', async (geom) => {
    for (const agg of ['sum', 'mean']) {
        const { marks, csv } = await scene(chart({ ...axes, shape: [mea('Sales', agg)] }, { geoms: [geom] }));
        expect(csv[0].split('\n')[0]).toEqual(agg === 'sum' ? 'Cat,sum(Sales)' : 'Cat,sum(Sales),mean(Sales)');
        expect(marks[0].tooltip?.split('\n')).toEqual(['sum(Sales): 36', 'Cat: A', ...(agg === 'mean' ? ['mean(Sales): 12'] : [])]);
    }
});

for (const defaultAggregated of [true, false]) {
    const mode = defaultAggregated ? 'aggregate' : 'raw';
    test('circle keeps the ' + mode + ' shape groups as distinct filled symbols with a matching legend', async () => {
        const c = chart({ ...axes, shape: [dim('Region')] }, { geoms: ['circle'], defaultAggregated });
        const { plan, model, marks, csv, legend } = await scene(c);
        expect(plan.spec.shape).toBe('shape');
        expect(model.channels.shape?.members).toEqual(['East', 'West']);
        expect(legend.map(p => p.symbol)).toEqual(['circle', 'square']);
        expect(marks).toHaveLength(defaultAggregated ? 6 : 7);
        for (const mark of marks) {
            const { Region } = markFields(mark.selection!.predicates);
            expect(mark.symbol).toBe(Region === 'East' ? 'circle' : 'square');
            expect(mark.fill).not.toBe('transparent');
            expect(mark.tooltip).toContain('Region: ' + Region);
        }
        expect(csv[0].split('\n')[0]).toBe(defaultAggregated ? 'Cat,Region,sum(Sales)' : 'Cat,Region,Sales');
    });

    test.each(['auto', 'area', 'arc', 'rect'])('an unused channel on %s retains the ' + mode + ' groups, selection and export without changing the mark', async (geom) => {
        const channel = geom === 'area' || geom === 'arc' ? 'size' : 'shape';
        const view = geom === 'arc' ? { theta: [mea('Sales')], color: [dim('Cat')] } : axes;
        const c = chart({ ...view, [channel]: [dim('Region')] }, { geoms: [geom], defaultAggregated });
        const { model, plan, marks, body, csv } = await scene(c);
        const baseline = chartToQuery(c);
        const rows = await local(data, baseline.workflow);
        expect(plan.spec.tooltip).toEqual([channel]);
        expect(plan.spec[channel]).toBeUndefined();
        expect(model.legends.map(l => l.channel)).toEqual(geom === 'arc' ? ['color'] : []);
        expect(marks.length).toBe(defaultAggregated ? 6 : 7);
        expect(marks.every(p => !p.symbol && p.tooltip?.includes('Region: ' + p.selection!.values.Region))).toBe(true);
        expect(markFields(marks[0].selection!.predicates)).toEqual({ Cat: 'A', Region: 'East', ...(!defaultAggregated ? { Sales: 10 } : {}) });
        const header = defaultAggregated ? 'Cat,Region,sum(Sales)' : 'Cat,Region,Sales';
        expect(csv).toEqual([[header, ...rows.map(r => [r.Cat, r.Region, r[defaultAggregated ? 'Sales_sum' : 'Sales']].join(','))].join('\n')]);
        if (geom === 'area') expect(body.filter(p => p.kind === 'shape')).toHaveLength(1);
        if (geom === 'arc') {
            const radii = marks.map(p => Number(p.path?.match(/A([\d.]+),/)?.[1]));
            expect(radii[0]).toBeGreaterThan(0);
            expect(new Set(radii).size).toBe(1);
            for (const m of model.panes[0].marks) {
                expect(m.end - m.start).toBeCloseTo(m.record[defaultAggregated ? '__ws_angle' : 'Sales'] / 75);
            }
        }
    });

    test.each(['point', 'area', 'rect', 'circle'])('a measure on %s still breaks ties for the ' + mode + ' row limit', async (geom) => {
        const channel = geom === 'area' ? 'size' : 'shape';
        const c = chart({ columns: [{ ...dim('Cat'), sort: 'descending' }], rows: [mea('Sales')], [channel]: [mea('Weight')] },
            { geoms: [geom], defaultAggregated, limit: 2 });
        const tied = [3, 5, 4].map((Weight, i) => ({ Cat: 'ABC'[i], Sales: 1, Weight }));
        const { workflow, limit } = chartToQuery(c);
        const reference = await local(tied, workflow, limit);
        const { csv, marks } = await scene(c, tied);
        expect(reference.map(r => r.Cat)).toEqual(['B', 'C']);
        expect(csv[0].split('\n').slice(1)).toEqual(['B,1,5', 'C,1,4']);
        expect(marks.every(p => p.tooltip?.includes('Weight'))).toBe(true);
    });
}

test.each(['auto', 'trail'])('Shape places symbols along one %s path, even when the members alternate', async geom => {
    const columns = geom === 'auto' ? [{ ...dim('Date'), semanticType: 'temporal' as const }] : axes.columns;
    const c = chart({ ...axes, columns, shape: [dim('Region')] }, { geoms: [geom] });
    const { body, marks, plan } = await scene(c, data.map(r => ({ ...r, Date: '2025-01-0' + (r.Cat.charCodeAt(0) - 64) })));
    expect(plan.spec.mark).toBe(geom === 'auto' ? 'line' : 'trail');
    expect(body.filter(p => p.kind === (geom === 'auto' ? 'path' : 'shape') && !p.under)).toHaveLength(1);
    expect(marks).toHaveLength(6);
    expect(marks.every(p => p.fill !== 'transparent' && p.symbol === (p.selection!.values.Region === 'East' ? 'circle' : 'square'))).toBe(true);
});

test('shape and size share a trail with two varying encodings and a single path', async () => {
    const { marks, body } = await scene(chart({ ...axes, shape: [mea('Weight')], size: [mea('Sales')] }, { geoms: ['trail'] }));
    expect(body.filter(p => p.kind === 'shape')).toHaveLength(1);
    expect(marks.map(p => p.symbol)).toEqual(['square', 'triangle-up', 'circle']);
    // The width still scales with Sales. The overlay must remain legible above the trail.
    expect(marks[0].size!).toBeGreaterThan(marks[1].size!);
    expect(marks[1].size!).toBeGreaterThan(marks[2].size!);
    expect(marks.every(p => p.size! >= 64 && p.stroke !== 'transparent' && p.stroke !== p.fill)).toBe(true);
});

test('a retained arc size measure follows the angle in the tooltip and CSV', async () => {
    const c = chart({ theta: [mea('Sales')], color: [dim('Cat')], size: [mea('Weight')] }, { geoms: ['arc'] });
    const { csv, marks } = await scene(c);
    expect(csv).toEqual(['Cat,sum(Sales),sum(Weight)\nA,36,12\nB,23,70\nC,16,11']);
    expect(marks[0].tooltip).toContain('sum(Sales): 36\nsum(Weight): 12');
});

test('an aggregate expression is evaluated under its actual alias when used for point symbols or retained just for the tooltip', async () => {
    const expr = calc('twice', 'Doubled', 'sum(Weight) * 2', 'aggregate');
    for (const geom of ['point', 'circle', 'rect']) {
        const c = chart({ ...axes, measures: [mea('Sales'), mea('Weight'), expr], shape: [expr] }, { geoms: [geom] });
        const { csv, marks } = await scene(c);
        expect(csv).toEqual(['Cat,sum(Sales),Doubled\nA,36,24\nB,23,140\nC,16,22']);
        expect(marks[0].tooltip).toContain('Doubled: 24');
        expect(marks[0].symbol).toBe(geom === 'rect' ? undefined : 'square');
    }
});

test('a second copy of Shape on Color still separates trails by the color channel', async () => {
    const c = chart({ ...axes, shape: [dim('Region')], color: [dim('Region')] }, { geoms: ['trail'] });
    const { body, marks, csv } = await scene(c);
    expect(body.filter(p => p.kind === 'shape')).toHaveLength(2);
    expect(marks.map(m => m.symbol)).toEqual(['circle', 'circle', 'circle', 'square', 'square', 'square']);
    expect(csv[0].split('\n')[0]).toBe('Cat,Region,sum(Sales)');
});

test('an automatic line shows shape symbols above a thick path without changing the line width', async () => {
    const c = chart({
        ...axes, columns: [{ ...dim('Date'), semanticType: 'temporal' }], size: [mea('Sales')], shape: [dim('Region')],
    }, { geoms: ['auto'] }, { scale: { size: { rangeMin: 6, rangeMax: 6 } } });
    const { body, marks } = await scene(c, data.map(r => ({ ...r, Date: '2025-01-0' + (r.Cat.charCodeAt(0) - 64) })));
    const lines = body.filter(p => p.kind === 'path' && !p.under);
    expect(lines).toHaveLength(1);
    expect(lines[0].strokeWidth).toBe(6);
    expect(new Set(marks.map(p => p.symbol))).toEqual(new Set(['circle', 'square']));
    for (const mark of marks) {
        expect(Math.sqrt(mark.size!)).toBeGreaterThan(6);
        expect(mark.strokeWidth).toBeGreaterThanOrEqual(1);
        expect(mark.stroke).not.toBe(mark.fill);
    }
});

test('independent Shape domains and legends use the aggregate alias in every pane', async () => {
    const c = chart({ ...point, columns: [dim('Region'), dim('Cat')] }, { geoms: ['point'] });
    c.layout.resolve = { ...c.layout.resolve, shape: true };
    const { model, marks } = await scene(c);
    expect(model.panes.map(p => p.members?.shape)).toEqual([[4, 10, 30], [2, 7, 40]]);
    expect(model.legends.map(block => block.entries.map(e => e.label))).toEqual([['4', '10', '30'], ['2', '7', '40']]);
    const byValue = new Map(marks.map(p => [p.selection!.values.__ws_shape, p.symbol]));
    for (const [i, pair] of [[4, 2], [10, 7], [30, 40]].entries()) {
        for (const value of pair) expect(byValue.get(value)).toBe(['circle', 'square', 'triangle-up'][i]);
    }
});

test.each([dim(MEA_KEY_ID), mea(MEA_VAL_ID)])('an unpaired $fid on an undrawn channel cannot block an otherwise complete chart', async orphan => {
    for (const geom of ['rect', 'arc']) {
        const partial = geom === 'rect' ? { ...axes, shape: [orphan] } : { theta: [mea('Sales')], color: [dim('Cat')], size: [orphan] };
        const c = chart(partial, { geoms: [geom] });
        const adapted = chartToWorksheet(c);
        expect(adapted.error).toBeUndefined();
        expect(adapted.notes.join(' ')).toMatch(/not drawn/);
        expect(adapted.spec?.fold).toBeUndefined();
        const { marks, csv } = await drawn(c, data);
        expect(marks).toHaveLength(3);
        expect(csv[0]).not.toContain(orphan.fid);
    }
});

test('an unavailable aggregate on retained Shape leaves the chart and its real grouping key usable', async () => {
    const missing = { ...mea('Missing'), aggName: 'expr' as const };
    const c = chart({ ...axes, shape: [missing] }, { geoms: ['rect'] });
    const { plan, marks } = await drawn(c, data);
    expect(plan.tasks[0].groupBy).toEqual(['Cat']);
    expect(marks).toHaveLength(3);
    expect(chartToWorksheet(c).viewMeasures.map(f => f.fid)).toEqual(['Sales']);
    expect(chartToWorksheet(chart({ ...axes, shape: [missing] }, { geoms: ['point'] })).error).toMatch(/no expression/);
});

test.each(['rect', 'point', 'area', 'arc'])('a computed member on %s is evaluated once per group even when its input is a dimension', async geom => {
    const f = { ...calc('lastRegion', 'Last region', 'max(Region)', 'aggregate'), analyticType: 'dimension' as const, semanticType: 'nominal' as const };
    const channel = geom === 'area' || geom === 'arc' ? 'size' : 'shape';
    const c = chart({
        ...(geom === 'arc' ? { color: [dim('Cat')], theta: [mea('Sales')] } : axes),
        [channel]: [f], dimensions: [dim('Cat'), dim('Region'), f], measures: [mea('Sales')],
    }, { geoms: [geom] });
    const rows = data.filter(row => row.Cat !== 'A' || row.Region !== 'West');
    const before = JSON.stringify(c);
    const { model, plan, csv } = await drawn(c, rows);
    expect(plan.tasks[0].groupBy).toEqual(['Cat']);
    expect(csv[0].split('\n').sort()).toEqual(['Cat,sum(Sales),Last region', 'A,30,East', 'B,23,West', 'C,16,West'].sort());
    const items = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter(i => i.selection);
    expect(items).toHaveLength(3);
    for (const item of items) {
        const cat = item.selection!.values.Cat;
        expect(item.tooltip).toContain('Last region: ' + (cat === 'A' ? 'East' : 'West'));
        expect(item.selection!.predicates).toEqual([{ field: 'Cat', value: cat }]);
    }
    expect(JSON.stringify(c)).toEqual(before);
});

describe.each(['point', 'rect', 'area', 'arc'])('%s dates on symbols and tooltips', geom => {
    const channel = geom === 'point' || geom === 'rect' ? 'shape' : 'size';
    const coordinates = geom === 'arc' ? { color: [dim('Cat')], theta: [mea('Sales')] } : axes;
    const date = { ...mea('Recorded', 'max'), semanticType: 'temporal' as const, offset: 0 };
    const config = { geoms: [geom], timezoneDisplayOffset: 480 };

    test.each(['epoch', 'ISO'])('formats %s dates in the legend and tooltip and keeps their original values in CSV', async kind => {
        const stamp = (day: string) => kind === 'epoch' ? Date.parse(day) : day;
        const recorded = ['2024-01-02', '2024-05-01', '2024-03-01'];
        const orders = recorded.map((day, i) => ({ Cat: i < 2 ? 'A' : 'B', Sales: i + 1, Recorded: stamp(day) }));
        const { marks, model, csv } = await scene(chart({ ...coordinates, [channel]: [date] }, config), orders);
        const text = (day: string) => model.format.time(Date.parse(day) - new Date(day).getTimezoneOffset() * 60000);
        expect(marks).toHaveLength(2);
        for (const mark of marks) {
            const day = recorded[mark.selection!.values.Cat === 'A' ? 1 : 2];
            expect(mark.tooltip).toContain('max(Recorded): ' + text(day));
            expect(csv[0]).toContain(String(stamp(day)));
        }
        if (geom === 'point') {
            expect(model.legends.find(l => l.channel === 'shape')!.entries.map(e => e.label)).toEqual([text(recorded[2]), text(recorded[1])]);
        }
        const raw = await scene(chart({ ...coordinates, [channel]: [date] }, { ...config, defaultAggregated: false }), orders);
        expect(raw.marks.map(m => m.tooltip)).toEqual(expect.arrayContaining([expect.stringContaining('Recorded: Jan 1, 2024, 16:00')]));
    });

    test('a count of dates remains numeric', async () => {
        const c = chart({ ...coordinates, [channel]: [{ ...date, aggName: 'count' }] }, config);
        const { marks, model } = await scene(c, data.map(row => ({ ...row, Recorded: Date.UTC(2024, 0, 1) })));
        if (geom === 'point') expect(model.legends[0].entries.map(e => e.label)).toEqual(['2', '3']);
        expect(marks.find(mark => mark.selection!.values.Cat === 'A')!.tooltip).toContain('count(Recorded): 3');
    });
});

test.each(['point', 'circle', 'auto', 'trail', 'rect', 'area', 'arc'])('%s keeps integer epochs returned by a custom temporal aggregate', async geom => {
    const channel = geom === 'area' || geom === 'arc' ? 'size' : 'shape';
    const columns = geom === 'auto' ? [{ ...dim('Cat'), semanticType: 'temporal' as const }] : axes.columns;
    const coordinates = geom === 'arc' ? { color: [dim('Cat')], theta: [mea('Sales')] } : { ...axes, columns };
    const date = { ...mea('Recorded', 'max'), semanticType: 'temporal' as const, offset: 300 };
    const c = chart({ ...coordinates, [channel]: [date] }, { geoms: [geom], timezoneDisplayOffset: 480 });
    const input = [
        { Cat: '2024-01-01', Sales: 3, Recorded: Date.UTC(2024, 0, 1) },
        { Cat: '2024-01-01', Sales: 4, Recorded: Date.UTC(2024, 6, 1) },
        { Cat: '2024-01-02', Sales: 5, Recorded: Date.UTC(1950, 0, 1) },
    ];
    const key = '__ws_' + channel;
    const { model, plan, csv } = await drawn(c, input, async payload => {
        const rows = await local(input, payload.workflow, payload.limit);
        return rows.map(row => key in row ? { ...row, [key]: row.Cat === input[0].Cat ? BigInt(row[key]) : String(row[key]) } : row);
    });
    if (geom === 'auto') expect(plan.spec.mark).toBe('line');
    expect(plan.tasks[0].groupBy).toEqual(['Cat']);
    const items = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter(p => p.selection);
    expect(items).toHaveLength(2);
    const label = (ms: number) => model.format.time(ms - new Date(ms).getTimezoneOffset() * 60000);
    for (const item of items) {
        const a = item.selection!.values.Cat === input[0].Cat;
        const ms = input[a ? 1 : 2].Recorded;
        expect(item.selection!.values[key]).toBe(a ? BigInt(ms) : String(ms));
        expect(item.tooltip).toContain('max(Recorded): ' + label(ms));
        expect(csv[0]).toContain(String(ms));
    }
    const shape = model.legends.find(b => b.channel === 'shape');
    if (['point', 'circle', 'auto', 'trail'].includes(geom)) {
        expect(shape!.entries.map(e => e.label)).toEqual([label(input[2].Recorded), label(input[1].Recorded)]);
    } else expect(shape).toBeUndefined();
});

test('raw Shape uses the epoch offset for digit text and keeps typed keys separate from date and date-time text', async () => {
    const date = { ...mea('Recorded'), semanticType: 'temporal' as const, offset: 300 };
    const c = chart({ ...axes, shape: [date] }, { geoms: ['point'], defaultAggregated: false, timezoneDisplayOffset: 480 });
    const ms = Date.UTC(2024, 0, 1);
    const values = [BigInt(ms), String(ms), '2024-01-01', '2024-01-01T06:00:00'];
    const input = values.map((Recorded, i) => ({ Cat: 'C' + i, Sales: i + 1, Recorded }));
    const { marks, model, csv } = await scene(c, input);
    const epoch = ms - 480 * 60000;
    const wall = Date.parse('2024-01-01T06:00:00') - (480 - 300 + new Date().getTimezoneOffset()) * 60000;
    const labels = [epoch, epoch, epoch + 300 * 60000, wall].map(t => model.format.time(t));
    expect(model.channels.shape!.members).toHaveLength(4);
    expect(marks).toHaveLength(4);
    expect(new Set(marks.map(p => p.symbol)).size).toBe(4);
    const legend = model.legends.find(b => b.channel === 'shape')!;
    for (const p of marks) {
        const i = Number(p.selection!.values.Cat.slice(1));
        expect(p.selection!.values.Recorded).toBe(values[i]);
        expect(p.tooltip).toContain('Recorded: ' + labels[i]);
        expect(legend.entries[model.channels.shape!.members!.indexOf(p.selection!.values.Recorded)].label).toBe(labels[i]);
    }
    expect(csv[0]).toEqual(['Cat,Sales,Recorded', ...input.map(r => [r.Cat, r.Sales, r.Recorded].join(','))].join('\n'));
});

test.each(['rows', 'columns'])('a measure discarded from pie %s cannot pair with an unused Size field', async shelf => {
    const c = chart({
        theta: [mea('Sales')], color: [dim('Cat')], size: [dim(MEA_KEY_ID)],
        [shelf]: [mea(MEA_VAL_ID)], measures: [mea('Sales'), mea('Weight')],
    }, { geoms: ['arc'], folds: ['Sales', 'Weight'] }, { pieFacets: true });
    const adapted = chartToWorksheet(c);
    expect(adapted.error).toBeUndefined();
    expect(adapted.spec?.fold).toBeUndefined();
    const { marks, csv } = await drawn(c, data);
    expect(marks).toHaveLength(3);
    expect(csv[0]).not.toContain(MEA_KEY_ID);
});

test('a real polar fold still pairs a retained Measure names field with an active angle', async () => {
    const c = chart({
        theta: [mea(MEA_VAL_ID)], color: [dim('Cat')], size: [dim(MEA_KEY_ID)],
        measures: [mea('Sales'), mea('Weight')],
    }, { geoms: ['arc'], folds: ['Sales', 'Weight'] }, { pieFacets: true });
    const adapted = chartToWorksheet(c);
    expect(adapted.error).toBeUndefined();
    expect(adapted.spec?.fold?.fields.map(f => f.field)).toEqual(['Sales', 'Weight']);
    const { marks } = await drawn(c, data);
    expect(marks).toHaveLength(6);
});
