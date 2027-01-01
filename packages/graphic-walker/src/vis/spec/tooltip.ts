import { IRow, IViewField } from '../../interfaces';
import { getMeaAggKey, getMeaAggName } from '../../utils';
import { produce } from 'immer';
import { encodeFid } from './encode';

export function addTooltipEncode(encoding: { [key: string]: any }, details: Readonly<IViewField[]> = [], defaultAggregated = false) {
    const encs = Object.keys(encoding)
        .filter((ck) => ck !== 'tooltip' && ck !== 'x2' && ck !== 'y2')
        .map((ck) => {
            return produce(
                {
                    field: encoding[ck].field.replace('[0]', ''),
                    type: encoding[ck].type,
                    title: encoding[ck].title,
                } as Record<string, any>,
                (draft) => {
                    if (encoding[ck].timeUnit && !encoding[ck].format) {
                        // timeUnit overrides format
                        draft.timeUnit = encoding[ck].timeUnit;
                    }
                    if (encoding[ck].scale) {
                        draft.scale = encoding[ck].scale;
                    }
                    if (encoding[ck].formatType) {
                        draft.formatType = encoding[ck].formatType;
                    }
                    if (encoding[ck].format) {
                        draft.format = encoding[ck].format;
                    }
                }
            );
        })
        .concat(
            details.map((f) => ({
                field: encodeFid(defaultAggregated && f.analyticType === 'measure' ? getMeaAggKey(f.fid, f.aggName) : f.fid),
                title: defaultAggregated && f.analyticType === 'measure' ? getMeaAggName(f.name, f.aggName) : f.name,
                type: f.semanticType,
                // the same condition as for the time zone transform in the view
                ...(f.semanticType === 'temporal' && !(defaultAggregated && f.analyticType === 'measure') ? { scale: { type: 'utc' } } : {}),
            }))
        );
    encoding.tooltip = encs;
}

/** The texts Vega-Lite gives to the time units of `encodeTimeunit`. */
export const TIME_UNIT_FORMATS: Record<string, string> = {
    utcyear: '%Y',
    utcyearquarter: '%Y Q%q',
    utcyearmonth: '%b %Y',
    utcyearweek: '%Y W%U',
    utcyearmonthdate: '%b %d, %Y',
    utcyearmonthdatehours: '%b %d, %Y %H:00',
    utcyearmonthdatehoursminutes: '%b %d, %Y %H:%M',
    utcyearmonthdatehoursminutesseconds: '%b %d, %Y %H:%M:%S',
};

const DEFAULT_TIME_FORMAT = '%b %d, %Y';

interface ITooltipTimeFormat {
    specifier: string;
    utc: boolean;
}

interface ILocale {
    format(specifier: string): (value: number) => string;
    timeFormat(specifier: string): (value: number | Date) => string;
    utcFormat(specifier: string): (value: number | Date) => string;
}

/** Whether a row has no value for the tooltip item. A text that is not a date counts, as it has no time to show. */
function hasMissing({ field, type }: { field: string; type: string }, rows: readonly IRow[]) {
    const key = Object.keys(rows[0] ?? {}).find((k) => k === field || encodeFid(k) === field) ?? field;
    return rows.some((row) => {
        const value = row[key];
        return value === null || value === undefined || (type === 'temporal' && typeof value === 'string' && Number.isNaN(Date.parse(value)));
    });
}

/**
 * Vega-Lite writes a missing number as 0 and a missing date as 1970 in a tooltip, and a tooltip item takes no condition.
 * Hands these items to `formatNumberOrNull` and `formatTimeOrNull`, which the chart component registers in Vega.
 * A spec with them only runs in this app, so the items of fields without missing values stay as they are.
 */
export function addMissingTooltipFormat(spec: any, vegaConfig: any): any {
    const tooltip = spec.encoding?.tooltip;
    if (!Array.isArray(tooltip)) return spec;
    return {
        ...spec,
        encoding: {
            ...spec.encoding,
            tooltip: tooltip.map((item) => {
                if (item.formatType || !hasMissing(item, spec.data.values)) return item;
                if (item.type === 'quantitative') {
                    return { ...item, formatType: 'formatNumberOrNull', format: item.format ?? vegaConfig?.numberFormat };
                }
                if (item.type === 'temporal') {
                    const specifier = item.format ?? (item.timeUnit ? TIME_UNIT_FORMATS[item.timeUnit] : vegaConfig?.timeFormat ?? DEFAULT_TIME_FORMAT);
                    if (!specifier) return item;
                    const format: ITooltipTimeFormat = { specifier, utc: item.scale?.type === 'utc' || Boolean(item.timeUnit) };
                    return { ...item, formatType: 'formatTimeOrNull', format };
                }
                return item;
            }),
        },
    };
}

export function formatNumberOrNull(value: number | null | undefined, specifier: string | undefined, locale: ILocale) {
    return value === null || value === undefined ? 'null' : locale.format(specifier ?? '')(value);
}

export function formatTimeOrNull(value: number | string | Date | null | undefined, { specifier, utc }: ITooltipTimeFormat, locale: ILocale) {
    if (value === null || value === undefined || value === '') return 'null';
    // Vega-Lite does not parse the texts of a field with a custom format type
    const time = typeof value === 'string' ? Date.parse(value) : value;
    if (Number.isNaN(Number(time))) return 'null';
    return (utc ? locale.utcFormat(specifier) : locale.timeFormat(specifier))(time);
}
