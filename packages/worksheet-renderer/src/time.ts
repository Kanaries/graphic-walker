import { resolveFormats, type Format } from './formats';
import { displayValue, isBin, isRange, looksStructured } from './keys';
import { resultKey, type AxisScale, type FieldInstance, type Row, type TimeUnit, type Value, type WorksheetSpec } from './types';

// Date accepts 100 million days on either side of the epoch. Every integer
// millisecond in this range can be represented exactly as a number.
const dateLimit = 8.64e15;
const validTime = (ms: number) => Math.abs(ms) <= dateLimit ? ms : NaN;

// SQL clients can return epoch milliseconds as bigint or decimal text.
// Leave short strings (including years and YYYYMMDD) to the calendar parser.
export function timeInput(raw: unknown) {
    if (typeof raw === 'bigint') return Number(raw);
    if (typeof raw !== 'string') return typeof raw === 'number' || raw instanceof Date ? raw : null;
    const text = raw.trim();
    return /^[+-]?\d{9,}$/.test(text) ? Number(text) : text;
}

function calendarTime(text: string): number {
    // Date.parse can normalize a day past the end of a month. Validate the ISO
    // day before the timezone is applied, since the offset may change the day.
    const endOfMonth = /^(\d{4}-\d{2}-(29|30|31))(?:[Tt ]|$)/.exec(text);
    if (endOfMonth && new Date(endOfMonth[1]).getUTCDate() !== Number(endOfMonth[2])) return NaN;
    return text ? Date.parse(text) : NaN;
}

/**
 * Milliseconds since the epoch, optionally shifted into the display zone.
 * Normalize just the input to the parser and offset lookup, leaving the record untouched.
 */
export function timeValue(raw: unknown, offset: FieldInstance['timeOffset'] = 0): number {
    const input = timeInput(raw);
    // A wall clock in a fixed recording zone is valid even in a host DST gap.
    const fixedLocalClock = typeof input === 'string' && typeof offset === 'object' && offset.adjustLocalDateTime &&
        /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(input);
    let ms: number;
    if (typeof input === 'number') ms = validTime(input);
    else if (typeof input === 'string') ms = calendarTime(fixedLocalClock ? input.slice(0, 10) + 'T' + input.slice(11) + 'Z' : input);
    else if (input instanceof Date) ms = input.getTime();
    else return NaN;
    if (offset === 0) return ms;
    let shift: number;
    if (typeof offset === 'number') shift = offset;
    else if (offset === 'local') shift = -new Date(ms).getTimezoneOffset() * 60000;
    else if (typeof input !== 'string') shift = offset.epoch;
    else if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(input)) shift = offset.date;
    else if (offset.zoned !== undefined && (/Z$/i.test(input) || (input.includes(':') && /[+-]\d{2}(?::?\d{2})?$/.test(input)))) shift = offset.zoned;
    else shift = offset.dateTime - (offset.adjustLocalDateTime && !fixedLocalClock ? new Date(ms).getTimezoneOffset() * 60000 : 0);
    return validTime(ms + shift);
}

/** Only a complete decimal number can place a mark. In particular, a blank, a boolean and an array are not zero. */
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
export function numberValue(raw: unknown): number {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
    if (typeof raw !== 'bigint' && (typeof raw !== 'string' || !decimal.test(raw.trim()))) return NaN;
    const value = Number(raw);
    return Number.isFinite(value) ? value : NaN;
}

/** Integer totals from SQL adapters can differ even when their pixel positions round to the same double. */
export function rankingValue(raw: unknown, value = numberValue(raw)): number | bigint | undefined {
    if (!Number.isFinite(value)) return undefined;
    if (typeof raw === 'bigint') return raw;
    if (typeof raw === 'string' && !Number.isSafeInteger(value) && /^[+-]?\d+$/.test(raw.trim())) return BigInt(raw);
    return value;
}

/** The number a continuous field places a record at. NaN when the record has no value. */
export function positionValue(field: FieldInstance, record: Row, mark?: WorksheetSpec['mark']): number {
    const raw = record[resultKey(field)];
    if (field.scale === 'bin') {
        if (!isBin(raw)) return NaN;
        // Text labels denote the start of the interval, other positions its midpoint.
        return mark === 'text' ? raw[0] : raw[0] / 2 + raw[1] / 2;
    }
    return field.scale === 'time' ? fieldTime(field, raw) : numberValue(raw);
}
/** The time a time field stands for, with the field's own offset applied. */
export function fieldTime(field: FieldInstance, raw: unknown): number {
    const at = timeValue(raw, field.timeOffset);
    if (field.timeUnit !== 'iso_year') return at;
    // Graphic Walker stores the ISO year number as January 1 in display time.
    // Map that key to its actual first Monday, preserving the original value in the record.
    const date = new Date(at);
    return date.getUTCMonth() === 0 && date.getUTCDate() === 1 ? isoYearStart(date.getUTCFullYear()) : at;
}

const second = 1000, minute = 60 * second, hour = 60 * minute, day = 24 * hour;
type Unit = 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year';
// Candidate tick spacings, smallest first. Months and years step on the calendar, the rest on fixed durations.
const spacings: { unit: Unit; count: number; size: number }[] = [
    ...[1, 5, 15, 30].map(count => ({ unit: 'second' as const, count, size: count * second })),
    ...[1, 5, 15, 30].map(count => ({ unit: 'minute' as const, count, size: count * minute })),
    ...[1, 3, 6, 12].map(count => ({ unit: 'hour' as const, count, size: count * hour })),
    ...[1, 2].map(count => ({ unit: 'day' as const, count, size: count * day })),
    { unit: 'week', count: 1, size: 7 * day },
    ...[1, 2, 3, 6].map(count => ({ unit: 'month' as const, count, size: count * 30.44 * day })),
    ...[1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].map(count => ({ unit: 'year' as const, count, size: count * 365.25 * day })),
];
// All calendar arithmetic and labels are in UTC, so a sheet looks the same on every machine.
const two = (n: number) => String(n).padStart(2, '0');
// Date.UTC treats years 0 through 99 as offsets from 1900.
const calendarDay = (year: number, month: number, date: number) => new Date(0).setUTCFullYear(year, month, date);
// The earliest representable year starts in April. Use the equivalent year
// in a Gregorian 400-year cycle so January 1 is always a valid Date.
function daysSinceJanuary(date: Date) {
    const year = 2000 + date.getUTCFullYear() % 400;
    return (calendarDay(year, date.getUTCMonth(), date.getUTCDate()) - calendarDay(year, 0, 1)) / day;
}
// ISO 8601 week: weeks start on Monday and week 1 holds the year's first Thursday.
function isoWeek(ms: number): [number, number] {
    const date = new Date(ms);
    const thursday = new Date(calendarDay(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 3 - (date.getUTCDay() + 6) % 7));
    return [thursday.getUTCFullYear(), 1 + Math.floor(daysSinceJanuary(thursday) / 7)];
}
function isoYearStart(year: number) {
    const jan4 = calendarDay(year, 0, 4);
    return jan4 - (new Date(jan4).getUTCDay() + 6) % 7 * day;
}

// Use an integer period index so zooming over years of seconds takes work
// proportional to the display size. Both angle spans and ticks use these boundaries.
const duration = { week: 7 * day, iso_week: 7 * day, day, hour, minute, second };
const origin = (unit: TimeUnit) => unit === 'week' ? 3 * day : unit === 'iso_week' ? 4 * day : 0;
function periodIndex(ms: number, unit: TimeUnit): number {
    const date = new Date(ms);
    switch (unit) {
        case 'iso_year': return isoWeek(ms)[0];
        case 'year': return date.getUTCFullYear();
        case 'quarter': return date.getUTCFullYear() * 4 + Math.floor(date.getUTCMonth() / 3);
        case 'month': return date.getUTCFullYear() * 12 + date.getUTCMonth();
        default: return Math.floor((ms - origin(unit)) / duration[unit]);
    }
}
function periodStart(index: number, unit: TimeUnit): number {
    switch (unit) {
        case 'iso_year': return isoYearStart(index);
        case 'year': return calendarDay(index, 0, 1);
        case 'quarter': return Date.UTC(1970, index * 3 - 1970 * 12, 1);
        case 'month': return Date.UTC(1970, index - 1970 * 12, 1);
        default: return index * duration[unit] + origin(unit);
    }
}
/** Sample a continuous legend at a real period boundary, keeping adjacent periods distinct. */
export function periodSamples(low: number, high: number, unit: TimeUnit): number[] {
    if (low === high) return [low];
    const a = periodIndex(low, unit), b = periodIndex(high, unit);
    if (a === b) return [low];
    if (Math.abs(a - b) === 1) return [low, high];
    return [low, periodStart(Math.floor((a + b) / 2), unit), high];
}

/** Both edges in display time. At the limits of Date, one boundary of
 * a month or year may fall outside the representable calendar. */
export function periodBounds(ms: number, unit: TimeUnit): [number, number] {
    const index = periodIndex(ms, unit);
    if (!Number.isFinite(index)) return [ms, ms];
    const start = periodStart(index, unit), end = periodStart(index + 1, unit);
    return [Number.isFinite(start) ? Math.max(-dateLimit, start) : -dateLimit, Number.isFinite(end) ? Math.min(dateLimit, end) : dateLimit];
}

export function periodEnd(ms: number, unit: TimeUnit): number {
    return periodStart(periodIndex(ms, unit) + 1, unit);
}

/** The name of the calendar period that starts at `ms`, such as 2024, 2024 Q3 or 2024-07. The same in every language. */
export function formatPeriod(ms: number, unit: TimeUnit): string {
    if (!Number.isFinite(ms)) return '';
    const date = new Date(ms), year = date.getUTCFullYear(), ymd = `${year}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())}`;
    switch (unit) {
        case 'year': return String(year);
        case 'quarter': return `${year} Q${Math.floor(date.getUTCMonth() / 3) + 1}`;
        case 'month': return `${year}-${two(date.getUTCMonth() + 1)}`;
        case 'week': {
            // Sunday starts week 01. Days preceding the first Sunday belong to week 00.
            const days = daysSinceJanuary(date);
            return `${year} W${two(Math.floor((days + 7 - date.getUTCDay()) / 7))}`;
        }
        case 'day': return ymd;
        case 'hour': case 'minute': return `${ymd} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`;
        case 'second': return `${ymd} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())}`;
        case 'iso_year': return String(isoWeek(ms)[0]);
        case 'iso_week': { const [isoYear, week] = isoWeek(ms); return `${isoYear} W${two(week)}`; }
    }
}
/** Label a timestamp already shifted into the display zone by fieldTime. */
export function timeLabel(ms: number, unit: TimeUnit | undefined, format: Format = resolveFormats()): string {
    if (unit === 'iso_year') {
        // Keep the first Monday for positions. January 4 is always in the named
        // year under both the Gregorian (%Y) and ISO (%G) calendar conventions.
        const year = isoWeek(ms)[0];
        const jan4 = calendarDay(year, 0, 4);
        return Number.isFinite(jan4) ? format.time(jan4, String(year)) : String(year);
    }
    return format.time(ms, unit ? formatPeriod(ms, unit) : undefined);
}
/**
 * What a member of a discrete field is called. A member of a time field is named after its
 * period, or written as a moment when the field has no unit; a bin is written as its range.
 */
export function memberLabel(field: FieldInstance | undefined, value: Value, format: Format = resolveFormats()): string {
    if (value == null) return format.words.missing;
    if (isRange(value)) return value.map(format.number).join(' – ');
    if (field && looksStructured(value) && format.hasStructuredMembers?.(resultKey(field))) return JSON.stringify(value);
    if (field?.scale !== 'time') return displayValue(value);
    const ms = fieldTime(field, value);
    if (!Number.isFinite(ms)) return field.display === 'continuous' ? format.words.missing : displayValue(value);
    return timeLabel(ms, field.timeUnit, format);
}

/** Calendar ticks for a time range. The domain stays the data range, like tickScale. */
export function timeScale(min: number, max: number, pixels: number, gap: number, format: Format = resolveFormats(), unit?: TimeUnit): AxisScale {
    if (min > max) {
        const scale = timeScale(max, min, pixels, gap, format, unit);
        return { domain: [min, max], ticks: scale.ticks.reverse(), labels: scale.labels?.reverse() };
    }
    const formats = format.date;
    const domain: [number, number] = min === max
        ? [Math.max(-dateLimit, min - day / 2), Math.min(dateLimit, max + day / 2)] : [min, max];
    const wanted = Math.max(2, Math.floor(pixels / gap));
    if (unit) {
        let first = periodIndex(min, unit);
        const start = periodStart(first, unit);
        if (!Number.isFinite(start) || start < min) first++;
        const last = periodIndex(max, unit);
        const step = Math.max(1, Math.ceil((last - first) / (wanted - 1)));
        const ticks: number[] = [];
        for (let i = first; i <= last; i += step) ticks.push(periodStart(i, unit));
        if (!ticks.length) ticks.push(min);
        const labels = ticks.map(t => format.timeTicks ? timeLabel(t, unit, format) : formatPeriod(t, unit));
        return { domain, ticks, labels };
    }
    [min, max] = domain;
    // The spacing whose tick count is closest to the wanted one, compared as a ratio like the linear ticks.
    const distance = (size: number) => Math.abs(Math.log((max - min) / size / wanted));
    const spacing = spacings.reduce((best, next) => distance(next.size) < distance(best.size) ? next : best);
    const ticks: number[] = [];
    if (spacing.unit === 'month' || spacing.unit === 'year') {
        const months = spacing.unit === 'year' ? spacing.count * 12 : spacing.count;
        const start = new Date(min);
        let index = Math.ceil((start.getUTCFullYear() * 12 + start.getUTCMonth()) / months) * months;
        // Date.UTC maps years 0 to 99 into the 1900s. Months before the epoch
        // also need a non-negative month within the floor-divided year.
        const monthStart = (month: number) => {
            const year = Math.floor(month / 12);
            return calendarDay(year, month - year * 12, 1);
        };
        if (monthStart(index) < min) index += months;
        for (let t = monthStart(index); t <= max; index += months, t = monthStart(index)) ticks.push(t);
    } else {
        // Weeks start on Monday; the epoch was a Thursday.
        const shift = spacing.unit === 'week' ? 4 * day : 0;
        for (let t = Math.ceil((min - shift) / spacing.size) * spacing.size + shift; t <= max; t += spacing.size) ticks.push(t);
    }
    const labels = ticks.map((t, i) => {
        if (format.timeTicks) return format.time(t);
        const date = new Date(t);
        if (spacing.unit === 'year') return formats.year(t);
        // The year shows where it changes, and on the first tick so a range inside one year still names it.
        if (spacing.unit === 'month') return date.getUTCMonth() === 0 ? formats.year(t) : i === 0 ? formats.monthYear(t) : formats.month(t);
        if (spacing.unit === 'day' || spacing.unit === 'week' || t % day === 0) return formats.day(t);
        return (spacing.unit === 'second' ? formats.seconds : formats.time)(t);
    });
    return { domain: [min, max], ticks, labels };
}
