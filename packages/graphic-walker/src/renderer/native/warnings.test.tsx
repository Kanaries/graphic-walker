import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '../../locales/en-US.json';
import zh from '../../locales/zh-CN.json';
import ja from '../../locales/ja-JP.json';
import { chartToWorksheet } from './adapter';
import { chartFormats } from './formats';
import { chart, dim, mea } from './testing';
import { ChartWarnings, omission, summarizeOmissions, type ChartWarning } from './warnings';

const group = dim('Group'), cost = mea('Cost'), sales = mea('Sales');
const axes = { columns: [group], rows: [sales] };
const issue = (props: Parameters<typeof chart>[0], mark: string) => chartToWorksheet(chart({ ...axes, ...props }, { geoms: [mark] }));

test('every dropped field names its channel or mark and diagnostics preserve the original field names', () => {
    const box = issue({ color: [sales], size: [cost], opacity: [group], text: [cost] }, 'boxplot');
    expect(box.notes).toEqual([]);
    expect(box.warnings).toEqual([]);
    expect(issue({ size: [cost] }, 'trail').warnings).toEqual([]);
    expect(issue({}, 'trail').warnings).toEqual([]);
    expect(issue({ size: [cost] }, 'area').warnings).toEqual([{ key: 'size', field: 'Cost', mark: 'area' }]);
    const arc = { theta: [sales], radius: [cost] };
    const polar = chartToWorksheet(chart(arc, { geoms: ['arc'] }, { useSvg: true, showActions: true, scale: { radius: { domainMax: 80 } } }));
    expect(polar.warnings).toEqual([]);
    const category = chartToWorksheet(chart({ ...arc, radius: [group] }, { geoms: ['arc'] }, { scale: { radius: { domainMax: 80 } } }));
    expect(category.warnings).toEqual([{ key: 'scale_dimension', channel: 'radius', field: 'Group' }]);
    expect(issue({ shape: [cost] }, 'point').warnings).toEqual([{ key: 'shape_measure', field: 'Cost' }]);
    expect(issue({ shape: [group] }, 'point').warnings).toEqual([]);
    const pie = chartToWorksheet(chart({ ...axes, theta: [cost] }, { geoms: ['arc'] }, { pieFacets: true }));
    expect(issue({ theta: [cost] }, 'arc').warnings).toEqual([]);
    expect(pie.warnings).toContainEqual({ key: 'pie_axis', field: 'Sales', channel: 'rows' });
    const scale = chartToWorksheet(chart({ ...axes, color: [group] }, { geoms: ['point'] }, { scale: { color: { type: 'log' } } }));
    expect(scale.warnings).toContainEqual({ key: 'scale_dimension', field: 'Group', channel: 'color' });
    expect(chartFormats({ numberFormat: 'invalid' }, 'en-US').warnings).toEqual([{ key: 'format', format: 'numberFormat', value: 'invalid' }]);
});

test('a disabled expression explains a missing chart, remaining channels still draw, and cleared shelves stay blank', () => {
    const ratio = mea('Margin', 'expr');
    const raw = { defaultAggregated: false, geoms: ['arc'] };
    const hidden = chartToWorksheet(chart({ theta: [ratio] }, raw));
    expect(hidden.message).toEqual({ key: 'aggregation_required', values: { fields: 'Margin' } });
    expect(hidden.empty).toBeFalsy();
    const ignoredAxis = chartToWorksheet(chart({ theta: [ratio], rows: [cost] }, raw));
    expect(ignoredAxis.message).toEqual(hidden.message);
    expect(ignoredAxis.empty).toBeFalsy();
    const remaining = chartToWorksheet(chart({ theta: [ratio], color: [group] }, raw));
    expect(remaining.spec?.color).toBe('color');
    expect(remaining.warnings).toEqual([{ key: 'aggregation', field: 'Margin', channel: ['theta'] }]);
    const empty = chartToWorksheet(chart({}, raw));
    expect(empty.empty).toBe(true);
    expect(empty.warnings).toEqual([]);
    const hiddenShelf = chartToWorksheet(chart({ rows: [group], shape: [ratio] }, { defaultAggregated: false, geoms: ['bar'] }));
    expect(hiddenShelf.warnings).toEqual([]);
});

test('warnings distinguish ignored pie fields from hidden settings and empty shelves', () => {
    const pie = { geoms: ['arc'] };
    const ignored = chartToWorksheet(chart({ rows: [sales], columns: [cost] }, pie, { pieFacets: true }));
    expect(ignored.empty).toBeFalsy();
    expect(ignored.warnings).toHaveLength(2);
    expect(ignored.message).toEqual({ key: 'worksheet_warning', issues: ignored.warnings });
    const onlySize = chartToWorksheet(chart({ size: [cost] }, pie));
    expect(onlySize.warnings).toEqual([{ key: 'size', mark: 'arc', field: 'Cost' }]);
    expect(onlySize.spec?.tooltip).toContain('size');
    const scale = { theta: { domainMax: 100 }, radius: { domainMin: 1 } };
    const bar = chartToWorksheet(chart({ ...axes, theta: [cost], radius: [group] }, { geoms: ['bar'] }, { scale }));
    expect(bar.warnings).toEqual([]);
    expect(bar.notes).toEqual([]);
    const visible = chartToWorksheet(chart({ color: [group] }, pie, { scale }));
    expect(visible.warnings.map(w => w.channel)).toEqual(['theta', 'radius']);
});

test('combine counts for one axis across independent panes without changing the model or merging distinct labels', () => {
    const zero = { code: 'log-axis-omitted', axis: 'x', field: 'Sales', label: 'sum(Sales)', reason: 'zero', count: 2 } as const;
    const other = [
        { ...zero, reason: 'negative' },
        { ...zero, axis: 'y' },
        { ...zero, field: 'Sales2' },
        { ...zero, label: 'avg(Sales)' },
        { ...zero, code: 'axis-value-omitted', reason: 'missing' },
    ] as const;
    expect(summarizeOmissions([zero, ...other, { ...zero, count: 5 }])).toEqual([{ ...zero, count: 7 }, ...other]);
    expect(zero.count).toBe(2);
});

test.each([
    ['en-US', en, 'scatter plot', 'Angle', 'Radius'],
    ['zh-CN', zh, '散点图', '角度', '半径'],
    ['ja-JP', ja, '散布図', '角度', '半径'],
] as const)('the %s chart area explains field and value omissions with repair steps', async (lng, translation, scatter, angle, radius) => {
    const i18n = createInstance();
    await i18n.init({ lng, resources: { [lng]: { translation } } });
    const render = (warnings: ChartWarning[]) => renderToStaticMarkup(
        <I18nextProvider i18n={i18n}><ChartWarnings warnings={warnings} /></I18nextProvider>
    );
    expect(Object.keys(translation.worksheet_warning.issues).sort()).toEqual(Object.keys(en.worksheet_warning.issues).sort());
    expect(render([])).toBe('');
    const axis = { axis: 'x', field: 'Cat', label: 'Category', count: 3 } as const;
    const layout = render([
        omission({ ...axis, code: 'axis-range-fallback', reason: 'collapsed' }),
        omission({ ...axis, code: 'axis-slots-omitted', reason: 'domain-size' }),
        omission({ ...axis, code: 'axis-slots-export', reason: 'png' }),
    ]);
    expect(layout).toContain('Category');
    expect(layout).toContain('PNG');
    expect(layout).not.toContain('{{');
    const details = render([{ key: 'aggregation', field: 'Margin', channel: ['details'] }]);
    expect(details).toContain(translation.constant.draggable_key.details);
    const report = omission({ code: 'log-axis-omitted', axis: 'y', field: 'profit', label: 'sum(Profit)', reason: 'zero', count: 7 });
    const markup = render([
        { key: 'size', mark: 'area', field: 'Cost & <Region>' }, report,
        omission({ code: 'axis-value-omitted', axis: 'theta', field: 'Sales', label: 'Sales', reason: 'missing', count: 1 }),
        omission({ code: 'axis-value-omitted', axis: 'radius', field: 'Sales', label: 'Sales', reason: 'invalid-number', count: 2 }),
        omission({ code: 'axis-value-omitted', axis: 'x', field: 'Date', label: 'Date', reason: 'invalid-date', count: 3 }),
    ]);
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('Cost &amp; &lt;Region&gt;');
    expect(markup).toContain(scatter);
    expect(markup).toContain('sum(Profit)');
    expect(markup).toContain('7');
    expect(markup).toContain(angle);
    expect(markup).toContain(radius);
    for (const reason of ['zero', 'missing', 'invalid-number', 'invalid-date'] as const) {
        expect(markup).toContain(translation.worksheet_warning.reasons[reason]);
    }
    expect(markup).not.toContain('{{');
});
