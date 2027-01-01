import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '../locales/en-US.json';
import zh from '../locales/zh-CN.json';
import ja from '../locales/ja-JP.json';
import ChartNotice from './chartNotice';
import { chartToWorksheet } from './native/adapter';
import { chart, dim, mea } from './native/testing';
import { routeChart, type ChartNoticeContent } from './route';

test.each([
    ['en-US', en, 'A box plot needs', 'aggregation'],
    ['zh-CN', zh, '箱线图', '聚合方式'],
    ['ja-JP', ja, '箱ひげ図', '集計方法'],
] as const)('the %s notice translates only known reasons and preserves dynamic field names and failures', async (lng, translation, box, method) => {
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
    expect(render({ state: 'unsupported', reason: 'Custom source offline' })).toContain('Custom source offline');
    expect(render({ state: 'failed', reason })).toContain(reason);
});
