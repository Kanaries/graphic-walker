/**
 * Reading single cells of an imported file: is this text a number, a date, or a mark for "no value"?
 * Nothing here looks at a whole column; see `inferColumn.ts` for that.
 */

const MISSING_TOKENS = new Set(['na', 'n/a', '#n/a', 'nan', 'null', 'none', 'nil', '-', '--', '—', '–']);
const MISSING_TOKEN_LENGTH = 4;

/** No value at all: nullish, NaN or blank text. */
export function isEmptyCell(value: unknown): boolean {
    if (value === null || value === undefined) return true;
    if (typeof value === 'number') return Number.isNaN(value);
    return typeof value === 'string' && value.trim() === '';
}

/**
 * Empty, or a word that people write in place of a number or a date.
 * In a text column such a word can be a real value ("NA" is Namibia), so only use this to read numbers and dates.
 */
export function isMissingCell(value: unknown): boolean {
    if (typeof value !== 'string') return isEmptyCell(value);
    const word = value.trim();
    return word === '' || (word.length <= MISSING_TOKEN_LENGTH && MISSING_TOKENS.has(word.toLowerCase()));
}

export interface IParsedNumber {
    value: number;
    /** the currency or percent sign written next to the number */
    unit: string;
    /** the number says all that is written: "3.10" or "1e3" as a number would show as something else */
    plain: boolean;
    /** nothing but digits in brackets, which can be a negative amount as well as a label */
    bracketed?: boolean;
}

const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
// No group of thousands starts with 0, so 0,250 is not 250 but a quarter written with a decimal comma.
const GROUPED_NUMBER = /^[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?$/;
const LONGEST_NUMBER = 400;
const CURRENCY_BEFORE = /^([+-]?)\s*((?:US|CN|HK|NT|A|C|S)?\$|CN\u00a5|JP\u00a5|[\u20ac\u00a3\u00a5\uffe5\u20a9\u20b9\u20bd])\s*/; // $ € £ ¥ ¥ ₩ ₹ ₽
const CURRENCY_AFTER = /\s*([$\u20ac\u00a3\u00a5\uffe5\u20a9\u20b9\u20bd元円원])$/;

export function parseNumberCell(cell: unknown): IParsedNumber | null {
    if (typeof cell === 'number') return Number.isFinite(cell) ? { value: cell, unit: '', plain: true } : null;
    if (typeof cell === 'bigint') return { value: Number(cell), unit: '', plain: true };
    if (typeof cell !== 'string') return null;
    if (cell.length > LONGEST_NUMBER) return null;
    let text = cell.trim();
    if (PLAIN_NUMBER.test(text)) {
        const value = Number(text);
        return Number.isFinite(value) ? { value, unit: '', plain: String(value) === text } : null;
    }
    // Everything below needs a digit; this keeps ordinary words cheap.
    if (!/\d/.test(text) || text.length > 64) return null;

    text = text.replace(/^\u2212/, '-');
    let sign = 1;
    let unit = '';
    let bracketed = false;
    if (text.startsWith('(') && text.endsWith(')')) {
        // accounting style: (1,234) is -1234
        text = text.slice(1, -1).trim();
        if (/^[+-]/.test(text)) return null;
        sign = -1;
        bracketed = /^\d+$/.test(text);
    }
    if (text.endsWith('%')) {
        unit = '%';
        text = text.slice(0, -1).trim();
    } else {
        const before = CURRENCY_BEFORE.exec(text);
        if (before) {
            unit = before[2];
            text = before[1] + text.slice(before[0].length);
        } else {
            const after = CURRENCY_AFTER.exec(text);
            if (after) {
                unit = after[1];
                text = text.slice(0, after.index);
            }
        }
    }
    if (GROUPED_NUMBER.test(text)) {
        text = text.replace(/,/g, '');
    } else if (!PLAIN_NUMBER.test(text)) {
        return null;
    }
    const value = sign * Number(text);
    return Number.isFinite(value) ? { value, unit, plain: false, bracketed } : null;
}

/** Digits that lose something as a number: a leading zero (zip codes) or more digits than a double can hold (long ids). */
export function isLossyInteger(cell: unknown): boolean {
    if (typeof cell === 'bigint') return !Number.isSafeInteger(Number(cell));
    if (typeof cell !== 'string') return false;
    const digits = /^[+-]?(\d+)$/.exec(cell.trim())?.[1];
    if (!digits) return false;
    return (digits.length > 1 && digits[0] === '0') || !Number.isSafeInteger(Number(digits));
}

/** Which of the two leading numbers in 01/02/2024 is the month. */
export type IDateOrder = 'mdy' | 'dmy';

export interface IParsedDate {
    year: number;
    /** 1-12 */
    month: number;
    day: number;
    /** milliseconds since midnight; undefined when only a date is written */
    time?: number;
    /** minutes to add to reach UTC, as in Date#getTimezoneOffset; undefined when no zone is written */
    zone?: number;
    /** set for dates like 01/02/2024, whose order the text itself does not tell; `month` and `day` then hold the two numbers as written */
    unordered?: '/' | '-' | '.';
}

const TIME = String.raw`(?:(?:T|\s+|,\s*)(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?\s*([ap]\.?m\.?)?\s*(z|utc|gmt|[+-]\d{2}(?::?\d{2})?)?)?`;
const YEAR_FIRST = new RegExp(String.raw`^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})${TIME}$`, 'i');
const COMPACT = /^(1[89]\d{2}|2[01]\d{2})(\d{2})(\d{2})$/;
const YEAR_LAST = new RegExp(String.raw`^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})${TIME}$`, 'i');
const CJK = new RegExp(String.raw`^(\d{4})\s*[年년]\s*(\d{1,2})\s*[月월](?:\s*(\d{1,2})\s*[日일])?${TIME}$`, 'i');
// Part numbers look like 1001-02 too, so the year has to be a likely one.
const YEAR_MONTH = /^(1[89]\d{2}|2[01]\d{2})(?:-(?=\d{2}$)|\/)(\d{1,2})$/;
const MONTH_NAME_FIRST = new RegExp(String.raw`^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})${TIME}$`, 'i');
const DAY_THEN_NAME = new RegExp(String.raw`^(\d{1,2})(?:st|nd|rd|th)?[\s-]([a-z]{3,9})\.?,?[\s-](\d{4})${TIME}$`, 'i');
const NAME_YEAR = /^([a-z]{3,9})\.?,?[\s-](\d{4})$/i;

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function monthOfName(name: string): number {
    const lower = name.toLowerCase();
    if (lower === 'sept') return 9;
    return MONTHS.findIndex((m) => m === lower || m.slice(0, 3) === lower) + 1;
}

export function isCalendarDate(year: number, month: number, day: number): boolean {
    if (year < 1000 || month < 1 || month > 12 || day < 1) return false;
    if (month === 2) return day <= (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28);
    return day <= (month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31);
}

/** @returns null when the clock or zone is out of range */
function readTime(m: RegExpExecArray, at: number): Pick<IParsedDate, 'time' | 'zone'> | null {
    if (m[at] === undefined) return {};
    let hour = Number(m[at]);
    const minute = Number(m[at + 1]);
    const second = Number(m[at + 2] ?? 0);
    const ms = Number((m[at + 3] ?? '').padEnd(3, '0').slice(0, 3));
    const half = m[at + 4]?.[0].toLowerCase();
    if (half) {
        if (hour < 1 || hour > 12) return null;
        hour = (hour % 12) + (half === 'p' ? 12 : 0);
    }
    if (hour > 23 || minute > 59 || second > 59) return null;
    const time = ((hour * 60 + minute) * 60 + second) * 1000 + ms;
    const zone = m[at + 5];
    if (zone === undefined) return { time };
    if (!/^[+-]/.test(zone)) return { time, zone: 0 };
    const zoneHour = Number(zone.slice(1, 3));
    const zoneMinute = Number(zone.slice(3).replace(':', '') || 0);
    if (zoneHour > 14 || zoneMinute > 59) return null;
    return { time, zone: (zone[0] === '-' ? 1 : -1) * (zoneHour * 60 + zoneMinute) };
}

export function parseDateCell(cell: unknown): IParsedDate | null {
    if (cell instanceof Date) {
        const at = cell.getTime();
        if (Number.isNaN(at)) return null;
        return {
            year: cell.getUTCFullYear(),
            month: cell.getUTCMonth() + 1,
            day: cell.getUTCDate(),
            time: ((at % 86400000) + 86400000) % 86400000,
            zone: 0,
        };
    }
    if (typeof cell !== 'string') return null;
    const text = cell.trim();
    if (text.length < 6 || text.length > 48 || !/\d{4}/.test(text)) return null;

    const build = (year: number, month: number, day: number, m: RegExpExecArray, timeAt: number): IParsedDate | null => {
        if (!isCalendarDate(year, month, day)) return null;
        const time = readTime(m, timeAt);
        return time && { year, month, day, ...time };
    };

    let m: RegExpExecArray | null;
    if ((m = YEAR_FIRST.exec(text))) return build(+m[1], +m[3], +m[4], m, 5);
    if ((m = YEAR_LAST.exec(text))) {
        const [year, first, second] = [+m[4], +m[1], +m[3]];
        if (!isCalendarDate(year, first, second) && !isCalendarDate(year, second, first)) return null;
        const time = readTime(m, 5);
        return time && { year, month: first, day: second, ...time, unordered: m[2] as '/' | '-' | '.' };
    }
    if ((m = YEAR_MONTH.exec(text))) {
        return isCalendarDate(+m[1], +m[2], 1) ? { year: +m[1], month: +m[2], day: 1 } : null;
    }
    if ((m = COMPACT.exec(text))) return build(+m[1], +m[2], +m[3], m, 4);
    if ((m = CJK.exec(text))) return build(+m[1], +m[2], +(m[3] ?? 1), m, 4);
    if ((m = MONTH_NAME_FIRST.exec(text))) return build(+m[3], monthOfName(m[1]), +m[2], m, 4);
    if ((m = DAY_THEN_NAME.exec(text))) return build(+m[3], monthOfName(m[2]), +m[1], m, 4);
    if ((m = NAME_YEAR.exec(text))) {
        const month = monthOfName(m[1]);
        return isCalendarDate(+m[2], month, 1) ? { year: +m[2], month, day: 1 } : null;
    }
    return null;
}

/** Puts the two leading numbers of an unordered date in their place. Null when that is not a day of the calendar. */
export function orderDate(date: IParsedDate, order: IDateOrder): IParsedDate | null {
    if (!date.unordered) return date;
    const { unordered: _, ...rest } = date;
    const ordered = order === 'mdy' ? rest : { ...rest, month: date.day, day: date.month };
    return isCalendarDate(ordered.year, ordered.month, ordered.day) ? ordered : null;
}
