import { format as numberFormat } from 'd3-format';
import { timeFormatLocale, type TimeLocaleDefinition } from 'd3-time-format';
import type { Formats, Words } from '@kanaries/worksheet-renderer';
import type { ChartWarning } from './warnings';
import type { IVisualLayout } from '../../interfaces';
import { getVegaTimeFormatRules } from '../../vis/temporalFormat';

// The words the sheet writes itself, for the languages the editor ships, by language without region:
// the editor may report 'zh' as well as 'zh-CN'. Other languages read English.
const words: Record<string, Partial<Words>> = {
    zh: {
        legend: { heading: '工作表图例', back: '返回图表', color: '颜色', size: '大小', opacity: '透明度', shape: '形状' },
        stackedBy: (value, position) => `${value}（按${position}堆叠）`, recordValue: field => `${field}（本条记录）`, stackTotal: '此位置的记录合计',
        share: '占比', magnitudeShare: '占绝对值总和的比例', upperWhisker: '上须', upperQuartile: '上四分位数', median: '中位数', lowerQuartile: '下四分位数', lowerWhisker: '下须',
        records: '记录数', low: '低', high: '高', missing: '（空）', more: (count) => `另有 ${count} 项`, empty: '没有符合筛选条件的数据',
    },
    ja: {
        legend: { heading: 'ワークシートの凡例', back: 'グラフに戻る', color: '色', size: 'サイズ', opacity: '不透明度', shape: '形状' },
        stackedBy: (value, position) => `${value}（${position}別の積み上げ）`, recordValue: field => `${field}（このレコード）`, stackTotal: 'この位置のレコードの合計',
        share: '割合', magnitudeShare: '絶対値の合計に対する割合', upperWhisker: '上ひげ', upperQuartile: '第3四分位数', median: '中央値', lowerQuartile: '第1四分位数', lowerWhisker: '下ひげ',
        records: 'レコード数', low: '低', high: '高', missing: '（空）', more: (count) => `他 ${count} 件`, empty: 'フィルターに一致するデータがありません',
    },
};

/**
 * The chart's format settings and the editor's language, as the worksheet takes them.
 * The settings are d3 format strings, as for the editor's other renderers. A string d3 cannot
 * read is reported and left out, so the chart keeps its standard format instead of failing.
 */
export function chartFormats(format: IVisualLayout['format'], locale: string): { formats: Formats; problems: string[]; warnings: ChartWarning[] } {
    const problems: string[] = [];
    const warnings: ChartWarning[] = [];
    const attempt = <T>(name: string, key: keyof IVisualLayout['format'], make: (specifier: string) => (value: T) => string) => {
        const specifier = format?.[key];
        if (!specifier) return undefined;
        try {
            const made = make(specifier);
            return (value: T) => made(value);
        } catch (error) {
            warnings.push({ key: 'format', format: key, value: specifier });
            problems.push(`The ${name} "${specifier}" is not a format d3 can read: ${error instanceof Error ? error.message : String(error)}`);
            return undefined;
        }
    };
    // Times reach the sheet already shifted to the display zone, to be read as UTC.
    const dates = timeFormatLocale(getVegaTimeFormatRules(locale) as TimeLocaleDefinition);
    return {
        formats: {
            locale,
            number: attempt<number>('number format', 'numberFormat', numberFormat),
            share: attempt<number>('normalized number format', 'normalizedNumberFormat', numberFormat),
            time: attempt<number>('time format', 'timeFormat', (specifier) => { const made = dates.utcFormat(specifier); return (ms) => made(new Date(ms)); }),
            timeTicks: true,
            words: words[locale.split('-')[0]],
        },
        problems, warnings,
    };
}
