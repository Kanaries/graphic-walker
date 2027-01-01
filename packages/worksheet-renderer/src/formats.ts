export const englishLegend = {
    heading: 'Worksheet legends', back: 'Back to chart', color: 'Color', size: 'Size', opacity: 'Opacity', shape: 'Shape',
};

/** The words the sheet writes itself. A host replaces them to match its language. */
export interface Words {
    share: string;
    magnitudeShare?: string;
    stackedBy: (value: string, position: string) => string;
    recordValue: (field: string) => string;
    stackTotal: string;
    upperWhisker: string; upperQuartile: string; median: string; lowerQuartile: string; lowerWhisker: string;
    records: string;
    /** The ends of a legend whose range differs from pane to pane. */
    low: string; high: string;
    /** What stands for a missing member. */
    missing: string;
    /** The end of a legend list that does not fit, for `count` entries left out. */
    more: (count: number) => string;
    /** Navigation when some legends are outside the viewport. */
    legend?: typeof englishLegend;
    /** Shown in place of a sheet whose queries returned nothing. */
    empty: string;
}
/**
 * How the sheet writes numbers, dates and its own words. Every part is optional; what is
 * left out follows `locale`.
 */
export interface Formats {
    /** A BCP 47 language tag such as 'en-US' or 'zh-CN'. English when absent. */
    locale?: string;
    /** A number in full: tooltips, labels and cells. */
    number?: (value: number) => string;
    /** A number in a tooltip. Follows `number` when supplied, else keeps 12 significant digits or two decimals for large values. */
    tooltipNumber?: (value: number) => string;
    /** A number on an axis or at the end of a legend. Follows `number` when that is given, else it is abbreviated. */
    tick?: (value: number) => string;
    /** A share between 0 and 1: the axis and tooltips of a normalized stack, the tooltip of a pie slice. */
    share?: (value: number) => string;
    /**
     * A moment, as milliseconds to be read in UTC: tooltips, labels and discrete time members.
     * Applies to every drill level. Leave unset for separate calendar period names.
     * An ISO year is represented by January 4 so Gregorian and ISO years agree.
     * Ticks of a time axis pick their own format unless `timeTicks` is enabled.
     */
    time?: (ms: number) => string;
    /** Apply the custom time formatter to calendar ticks as well. */
    timeTicks?: boolean;
    words?: Partial<Words>;
}
/** Formats with nothing left out. */
export interface Format {
    /** Only fields with real arrays or objects need to distinguish the corresponding literal strings. */
    hasStructuredMembers?: (key: string) => boolean;
    locale: string;
    number: (value: number) => string;
    tooltipNumber: (value: number) => string;
    tick: (value: number) => string;
    /**
     * The ticks of one axis, or the steps of one legend, written so that they can be told apart. The standard
     * tick keeps one decimal; where that makes two different values read the same, as on an axis of small
     * ratios, decimals are added. A format of the host's is used as it is.
     */
    ticks: (values: number[]) => string[];
    share: (value: number) => string;
    time: (ms: number, period?: string) => string;
    timeTicks: boolean;
    /** Parts of a date for the ticks of a time axis, in UTC. */
    date: Record<'year' | 'month' | 'monthYear' | 'day' | 'time' | 'seconds', (ms: number) => string>;
    words: Words;
}
export const englishWords: Words = {
    stackedBy: (value, position) => `Stacked ${value} by ${position}`, recordValue: field => `${field} (record)`, stackTotal: 'Sum of records at this position',
    share: 'Share', magnitudeShare: 'Share of absolute total', upperWhisker: 'Upper whisker', upperQuartile: 'Upper quartile', median: 'Median', lowerQuartile: 'Lower quartile', lowerWhisker: 'Lower whisker',
    records: 'Records', low: 'Low', high: 'High', missing: '(null)', more: count => `+${count} more`, empty: 'No data matches these filters.',
};
const day = 86_400_000;
const resolved = new WeakMap<Formats, Format>();
let fallback: Format | undefined;

/** Fills in what a host left out. The result is kept per input object, so resolving again is free. */
export function resolveFormats(formats?: Formats): Format {
    if (!formats) return fallback ??= build({});
    let made = resolved.get(formats);
    if (!made) resolved.set(formats, made = build(formats));
    return made;
}
function build(formats: Formats): Format {
    // A tag the runtime does not know falls back to English instead of failing the sheet.
    let locale = formats.locale ?? 'en';
    try { new Intl.NumberFormat(locale); } catch { locale = 'en'; }
    const plain = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
    const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
    const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
    const part = (options: Intl.DateTimeFormatOptions) => { const f = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...options }); return (ms: number) => f.format(ms); };
    const date = part({ year: 'numeric', month: 'short', day: 'numeric' });
    const dateTime = part({ year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    // A formatter of the host's must not take the sheet down with it on a value it cannot write.
    const safe = <T>(own: ((value: T) => string) | undefined, standard: (value: T) => string) => own ? (value: T) => { try { return String(own(value)); } catch { return standard(value); } } : standard;
    // Two decimals say little about a number below one, such as a ratio of 0.0342, so those keep three digits that count.
    const small = new Intl.NumberFormat(locale, { maximumSignificantDigits: 3 });
    const number = safe(formats.number, (value: number) => (value !== 0 && Math.abs(value) < 1 ? small : plain).format(value));
    const precise = new Intl.NumberFormat(locale, { maximumSignificantDigits: 12 });
    // Eleven or more integer digits would leave less than two decimals under the significant-digit limit.
    const tooltipNumber = safe(formats.tooltipNumber ?? formats.number, (value: number) => (Math.abs(value) >= 1e10 ? plain : precise).format(value));
    const tick = safe(formats.tick, formats.number ? number : (value: number) => compact.format(value));
    const finer: Intl.NumberFormat[] = [];
    const ticks = (values: number[]) => {
        const labels = values.map(tick), distinct = new Set(values).size;
        if (formats.tick || formats.number || new Set(labels).size === distinct) return labels;
        for (let digits = 2; digits <= 8; digits++) {
            const format = finer[digits] ??= new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: digits });
            const next = values.map(value => format.format(value));
            if (new Set(next).size === distinct) return next;
        }
        return labels;
    };
    return {
        locale,
        number,
        tooltipNumber,
        tick,
        ticks,
        share: safe(formats.share, (value: number) => percent.format(value)),
        // The day, with the time of day unless it is midnight.
        time(ms, period) {
            if (!Number.isFinite(ms)) return '';
            if (formats.time) {
                try { return String(formats.time(ms)); } catch { /* use the default period or date below */ }
            }
            return period ?? (ms % day === 0 ? date : dateTime)(ms);
        },
        timeTicks: Boolean(formats.time && formats.timeTicks),
        date: {
            year: part({ year: 'numeric' }), month: part({ month: 'short' }), monthYear: part({ month: 'short', year: 'numeric' }), day: part({ month: 'short', day: 'numeric' }),
            time: part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), seconds: part({ hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }),
        },
        words: { ...englishWords, ...formats.words },
    };
}
