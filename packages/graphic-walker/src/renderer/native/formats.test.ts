import { buildModel } from '../../../../worksheet-renderer/src/model';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { resolveFormats } from '../../../../worksheet-renderer/src/formats';
import type { WorksheetModel } from '../../../../worksheet-renderer/src/types';
import { chartFormats } from './formats';
import { chart, dim, drawn, mea } from './testing';

function tooltip(m: WorksheetModel) {
    return buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }).items.find(item => item.selection)!.tooltip!;
}

test.each([true, false])('default and saved tooltip precision leave the query and CSV untouched (aggregated = %s)', async aggregated => {
    const group = dim('Group'), sales = mea('Sales', 'variance');
    const c = chart({ rows: [sales], columns: [group], dimensions: [group], measures: [sales] }, { geoms: ['bar'], defaultAggregated: aggregated });
    const values = aggregated ? [10, 20, 6] : [34.666666666666664];
    const { plan, model, marks, csv } = await drawn(c, values.map(Sales => ({ Group: 'A', Sales })));
    expect(tooltip(model)).toContain('34.6666666667');
    expect(csv[0]).toContain('34.666666666666664');
    const { formats } = chartFormats({ numberFormat: '$.4f' }, 'en-US');
    const formatted = buildModel(plan, new Map([[plan.tasks[0].id, marks]]), undefined, formats);
    expect(tooltip(formatted)).toContain('$34.6667');
    expect(Object.values(marks[0])).toContain(104 / 3);
});

test('the saved time format overrides period names on axes and in tooltips after the display shift', async () => {
    const week = { ...dim('Week'), semanticType: 'temporal' as const, computed: true, timeUnit: 'iso_week' as const };
    const sales = mea('Sales');
    const c = chart({ columns: [week], rows: [sales], dimensions: [week], measures: [sales] }, { geoms: ['line'], timezoneDisplayOffset: -480 });
    const { plan, marks } = await drawn(c, [0, 7].map(d => ({ Week: Date.UTC(2020, 11, 27 + d, 16), Sales: 10 })));
    const { formats } = chartFormats({ timeFormat: '%Y/%m/%d %H:%M' }, 'zh-CN');
    const model = buildModel(plan, new Map([[plan.tasks[0].id, marks]]), undefined, formats);
    expect(model.columns.leaves[0].scale?.labels).toEqual(['2020/12/28 00:00', '2021/01/04 00:00']);
    expect(tooltip(model)).toContain('Week: 2020/12/28 00:00');
});

test('an invalid number format falls back to precise tooltips and preserves the normalized format', () => {
    const { formats, problems } = chartFormats({ numberFormat: 'bad', normalizedNumberFormat: '.4%' }, 'ja-JP');
    expect(problems).toHaveLength(1);
    expect(resolveFormats(formats).tooltipNumber(104 / 3)).toBe('34.6666666667');
    expect(resolveFormats(formats).share(.1234)).toBe('12.3400%');
});

test.each(['%Y', '%G'])('saved %s keeps ISO year ticks, headers, legend and tooltip aligned with their groups', async timeFormat => {
    const year = { ...dim('Year'), semanticType: 'temporal' as const, computed: true, timeUnit: 'iso_year' as const };
    const sales = mea('Sales');
    const c = chart({ columns: [year], rows: [year, sales], color: [year], dimensions: [year], measures: [sales] },
        { geoms: ['line'], timezoneDisplayOffset: -480 });
    const rows = [2024, 2025].map(y => ({ Year: Date.UTC(y - 1, 11, 31, 16), Sales: 10 }));
    const { plan, marks } = await drawn(c, rows);
    const { formats } = chartFormats({ timeFormat }, 'en-US');
    const m = buildModel(plan, new Map([[plan.tasks[0].id, marks]]), undefined, formats);
    const items = buildScene(m, { x: 0, y: 0, width: m.width, height: m.height }).items;
    expect(m.columns.leaves[0].scale?.domain).toEqual([Date.UTC(2024, 0, 1), Date.UTC(2024, 11, 30)]);
    expect(m.columns.leaves[0].scale?.labels).toEqual(['2024', '2025']);
    expect(m.legends[0].entries.map(e => e.label)).toEqual(['2024', '2025']);
    expect(items.filter(p => p.layer === 'rowHeader' && p.tooltip?.startsWith('Year')).map(p => p.text)).toEqual(['2024', '2025']);
    for (const row of rows) {
        const tip = items.find(p => p.selection?.values.Year === row.Year)?.tooltip;
        expect(tip).toContain('Year: ' + new Date(row.Year + 8 * 3600000).getUTCFullYear());
    }
});
