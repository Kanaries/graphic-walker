import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '../locales/en-US.json';
import zh from '../locales/zh-CN.json';
import ja from '../locales/ja-JP.json';
import ChartNotice from './chartNotice';
import { warningText } from './native/warnings';
import { chartToWorksheet } from './native/adapter';
import { chart, dim, mea } from './native/testing';
import { routeChart, type ChartNoticeContent } from './route';

test.each([
    ['en-US', en, 'A box plot needs', 'aggregation', 'Pie charts ignore', 'scatter plot'],
    ['zh-CN', zh, '箱线图', '聚合方式', '饼图', '散点图'],
    ['ja-JP', ja, '箱ひげ図', '集計方法', '円グラフ', '散布図'],
] as const)('the %s notice translates only known reasons and preserves dynamic field names and failures', async (lng, translation, box, method, pie, scatter) => {
    const i18n = createInstance();
    await i18n.init({ lng, resources: { [lng]: { translation } } });
    const render = (notice: ChartNoticeContent) => renderToStaticMarkup(<I18nextProvider i18n={i18n}><ChartNotice notice={notice} /></I18nextProvider>);
    expect(Object.keys(translation.chart_notice.reasons)).toEqual(Object.keys(en.chart_notice.reasons));
    const reason = en.chart_notice.reasons.box_axis;
    expect(render({ state: 'unsupported', reason, message: { key: 'box_axis' } })).toContain(box);
    const c = chart({ rows: [dim('Region')], columns: [mea('Rate & <A.B>', 'unsupported_agg')] });
    const { error, message } = chartToWorksheet(c);
    expect(error).toContain('Rate & <A.B>');
    const route = routeChart(c, { check: () => ({ reason: error!, message }), component: () => null });
    if (route.to !== 'notice') throw new Error('Expected an unsupported notice');
    const text = render(route.notice);
    expect(text).toContain(method);
    expect(text).toContain('unsupported_agg');
    expect(text).toContain('Rate &amp; &lt;A.B&gt;');
    const ignored = chartToWorksheet(chart({ rows: [mea('Sales & <A>')], columns: [mea('Cost')] }, { geoms: ['arc'] }, { pieFacets: true }));
    const reasons = render({ state: 'unsupported', reason: ignored.error!, message: ignored.message });
    expect(reasons).toContain(pie);
    const retained = chartToWorksheet(chart({ theta: [mea('Sales')], size: [mea('Cost')] }, { geoms: ['arc'] }));
    expect(retained.spec?.tooltip).toContain('size');
    expect(warningText(i18n.t, retained.warnings[0])).toContain(scatter);
    expect(reasons).toContain('Sales &amp; &lt;A&gt;');
    expect(reasons).toContain('Cost');
    expect(reasons).not.toContain('{{');
    expect(render({ state: 'unsupported', reason: 'Custom source offline' })).toContain('Custom source offline');
    expect(render({ state: 'failed', reason })).toContain(reason);
});
