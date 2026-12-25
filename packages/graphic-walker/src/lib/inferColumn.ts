import type { IAnalyticType, IGeoRole, ISemanticType } from '../interfaces';
import {
    IDateOrder,
    IParsedDate,
    isCalendarDate,
    isEmptyCell,
    isLossyInteger,
    isMissingCell,
    orderDate,
    parseDateCell,
    parseNumberCell,
} from './parseCell';

/**
 * Deciding what a whole column of an imported file is, and turning its cells into the values that get stored.
 *
 * Two questions are kept apart:
 *  - what the cells hold (`kind`): numbers, dates or text. A column only counts as numbers or dates when every cell that
 *    has a value can be read that way, so no cell is lost without the user asking for it.
 *  - what the column is for (`semanticType`, `analyticType`): a year is stored as a number but is not something to sum.
 */

export type IColumnKind = 'number' | 'date' | 'text';

/** Something about a column that the user should look at before importing. */
export type IColumnNotice =
    /** 01/02/2024: every cell fits both month/day and day/month; `order` is the one in use */
    | { type: 'ambiguous_date'; order: IDateOrder; sample: string }
    /** nearly all cells are numbers or dates; the column is kept as text because of `invalid` cells */
    | { type: 'mostly_number' | 'mostly_date'; invalid: number; total: number; sample: string }
    /** the user chose a type that `invalid` cells cannot be read as; those are now empty */
    | { type: 'unreadable'; invalid: number; total: number; sample: string };

export interface IColumnOptions {
    /** a type chosen by the user; the cells are converted to fit it */
    semanticType?: ISemanticType;
    dateOrder?: IDateOrder;
    /** minutes, as in Date#getTimezoneOffset: the zone of times written without one */
    offset?: number;
}

interface IRole {
    semanticType: ISemanticType;
    analyticType: IAnalyticType;
    geoRole?: IGeoRole;
}

export interface IColumn extends IRole {
    values: any[];
    notices: IColumnNotice[];
}

/** How dates are written as numbers: 20240131, 202401, 2024 or a unix time. */
type INumericDate = 'ymd' | 'ym' | 'year' | 'seconds' | 'milliseconds';

interface IColumnProfile {
    kind: IColumnKind;
    /** the stored numbers show the same as the text */
    plain: boolean;
    numericDate?: INumericDate;
    dateOrder?: IDateOrder;
    /** a date that could also be read in the other order, when nothing in the column settles it */
    ambiguous?: string;
    notice?: IColumnNotice;
}

const SAMPLE_SIZE = 1000;
/** From this share of readable cells on, a text column is reported as "mostly" numbers or dates. */
const MOSTLY = 0.8;
const MIN_CELLS_FOR_MOSTLY = 5;

const isZeroDate = (cell: unknown) => typeof cell === 'string' && /^0{4}-00-00(?:[T ]00:00:00(?:\.0+)?)?$/.test(cell.trim());
const isMissingDate = (cell: unknown) => isMissingCell(cell) || isZeroDate(cell);

/** Up to `SAMPLE_SIZE` cells that have a value, spread over the column. */
function sampleCells(cells: unknown[]): unknown[] {
    if (cells.length <= SAMPLE_SIZE) return cells.filter((c) => !isMissingDate(c));
    const step = cells.length / SAMPLE_SIZE;
    const picked: unknown[] = [];
    for (let i = 0; i < SAMPLE_SIZE; i++) {
        const cell = cells[Math.floor(i * step)];
        if (!isMissingDate(cell)) picked.push(cell);
    }
    if (picked.length > 0) return picked;
    // a very sparse column: the spread missed every value
    for (const cell of cells) {
        if (!isMissingDate(cell) && picked.push(cell) >= SAMPLE_SIZE) break;
    }
    return picked;
}

const share = (cells: unknown[], test: (cell: unknown) => boolean) => cells.filter(test).length / cells.length;

/** A cell to show in a message. */
function text(cell: unknown): string {
    const full = typeof cell === 'string' ? cell : typeof cell === 'object' ? JSON.stringify(cell) : String(cell);
    return full.length > 40 ? `${full.slice(0, 40)}…` : full;
}

function profileNumbers(cells: unknown[]): IColumnProfile {
    let total = 0;
    let invalid = 0;
    let firstInvalid: unknown;
    let plain = true;
    let lossy = false;
    let bare = 0;
    let bracketed = 0;
    const units = new Set<string>();
    for (const cell of cells) {
        if (isMissingCell(cell)) continue;
        total++;
        const parsed = parseNumberCell(cell);
        if (!parsed) {
            if (invalid++ === 0) firstInvalid = cell;
            continue;
        }
        if (!parsed.plain) plain = false;
        if (!lossy && isLossyInteger(cell)) lossy = true;
        if (parsed.bracketed) bracketed++;
        if (parsed.unit) units.add(parsed.unit);
        else bare++;
    }
    // Zip codes and long ids are digits, but reading them as numbers changes them.
    if (lossy) return { kind: 'text', plain: true };
    // $5 next to €5, or 5% next to 5, are not on one scale.
    if (units.size > 1 || (units.has('%') && bare > 0)) return { kind: 'text', plain: true };
    // (1), (2), (3) are labels; between other numbers, (3) is a loss.
    if (bracketed > 0 && bracketed === total - invalid) return { kind: 'text', plain: true };
    if (invalid === 0) return { kind: 'number', plain };
    return {
        kind: 'text',
        plain: true,
        notice:
            total >= MIN_CELLS_FOR_MOSTLY && (total - invalid) / total >= MOSTLY
                ? { type: 'mostly_number', invalid, total, sample: text(firstInvalid) }
                : undefined,
    };
}

function profileDates(cells: unknown[]): IColumnProfile {
    let total = 0;
    let invalid = 0;
    let firstInvalid: unknown;
    const fits = { mdy: 0, dmy: 0 };
    let unordered = 0;
    let undecided: string | undefined;
    let dotted = true;
    /** the distinct cells, as long as all of them are like 2010/11: a season, not a month */
    const seasons = new Set<string>();
    let onlySeasons = true;
    for (const cell of cells) {
        if (isMissingDate(cell)) continue;
        total++;
        const parsed = parseDateCell(cell);
        if (!parsed) {
            if (invalid++ === 0) firstInvalid = cell;
            continue;
        }
        if (onlySeasons) {
            const season = typeof cell === 'string' && /^\s*(\d{4})[-/](\d{2})\s*$/.exec(cell);
            if (season && (Number(season[1]) + 1) % 100 === Number(season[2])) seasons.add(season[0]);
            else onlySeasons = false;
        }
        if (!parsed.unordered) continue;
        unordered++;
        if (parsed.unordered !== '.') dotted = false;
        const mdy = !!orderDate(parsed, 'mdy');
        const dmy = !!orderDate(parsed, 'dmy');
        if (mdy) fits.mdy++;
        if (dmy) fits.dmy++;
        if (mdy && dmy && parsed.month !== parsed.day) undecided ??= String(cell);
    }
    const profile: IColumnProfile = { kind: 'date', plain: true };
    if (unordered > 0) {
        // Month first is the fallback, except for 31.12.2024: dots are only used by countries that put the day first.
        if (fits.mdy === fits.dmy) profile.dateOrder = dotted ? 'dmy' : 'mdy';
        else profile.dateOrder = fits.dmy > fits.mdy ? 'dmy' : 'mdy';
        const misfits = unordered - Math.max(fits.mdy, fits.dmy);
        if (misfits > 0) {
            // 13/01/2024 together with 01/13/2024: no single order reads both.
            const order = profile.dateOrder;
            invalid += misfits;
            firstInvalid ??= cells.find((cell) => {
                const parsed = isMissingDate(cell) ? null : parseDateCell(cell);
                return parsed && !orderDate(parsed, order);
            });
        }
        if (fits.mdy === fits.dmy && !dotted && undecided !== undefined) {
            profile.ambiguous = undecided;
        }
    }
    if (onlySeasons && seasons.size > 1) return { kind: 'text', plain: true };
    if (invalid === 0) return profile;
    return {
        ...profile,
        kind: 'text',
        notice:
            total >= MIN_CELLS_FOR_MOSTLY && (total - invalid) / total >= MOSTLY
                ? { type: 'mostly_date', invalid, total, sample: text(firstInvalid) }
                : undefined,
    };
}

/** Which way of writing dates as numbers all cells fit. Says nothing about whether they are meant as dates. */
function numericDateOf(cells: unknown[]): INumericDate | undefined {
    const candidates = new Set<INumericDate>(['ymd', 'ym', 'year', 'seconds', 'milliseconds']);
    const between = (n: number, low: number, high: number) => n >= low && n <= high;
    let seen = false;
    for (const cell of cells) {
        if (isMissingCell(cell)) continue;
        const n = parseNumberCell(cell)?.value;
        if (n === undefined) return undefined;
        seen = true;
        const whole = Number.isInteger(n);
        const year = (x: number) => between(x, 1800, 2199);
        if (!(whole && year(Math.floor(n / 10000)) && isCalendarDate(Math.floor(n / 10000), Math.floor(n / 100) % 100, n % 100))) candidates.delete('ymd');
        if (!(whole && year(Math.floor(n / 100)) && between(n % 100, 1, 12))) candidates.delete('ym');
        if (!(whole && year(n))) candidates.delete('year');
        // 2001-09-09 to 2096-10-02, the years in which a unix time in seconds has ten digits and starts with 1 to 3
        if (!between(n, 1e9, 4e9)) candidates.delete('seconds');
        if (!between(n, 1e12, 4e12)) candidates.delete('milliseconds');
        if (candidates.size === 0) return undefined;
    }
    return seen ? candidates.values().next().value : undefined;
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

function writeDate(d: IParsedDate) {
    return `${pad(d.year, 4)}-${pad(d.month)}-${pad(d.day)}`;
}

/** The date a number stands for; unix times stay numbers, which are stored as timestamps everywhere else too. */
function readNumericDate(n: number, format: INumericDate): string | number {
    switch (format) {
        case 'ymd':
            return `${pad(Math.floor(n / 10000), 4)}-${pad(Math.floor(n / 100) % 100)}-${pad(n % 100)}`;
        case 'ym':
            return `${pad(Math.floor(n / 100), 4)}-${pad(n % 100)}-01`;
        case 'year':
            return `${pad(n, 4)}-01-01`;
        case 'seconds':
            return Math.round(n * 1000);
        case 'milliseconds':
            return n;
    }
}

function toDates(cells: unknown[], profile: IColumnProfile, options: IColumnOptions): any[] {
    const numericDate = profile.numericDate;
    if (profile.kind === 'number') {
        return cells.map((cell) => {
            const n = isMissingCell(cell) ? undefined : parseNumberCell(cell)?.value;
            if (n === undefined) return null;
            return numericDate ? readNumericDate(n, numericDate) : n;
        });
    }
    const order = options.dateOrder ?? profile.dateOrder ?? 'mdy';
    const dates = cells.map((cell) => {
        const parsed = isMissingDate(cell) ? null : parseDateCell(cell);
        return parsed && orderDate(parsed, order);
    });
    // One way of writing for the whole column, because the rest of the app reads the format off a single value: days stay
    // days ("2024-01-31"), and times of day become timestamps, which mean the same in every time zone and query engine.
    const times = dates.some((d) => d && d.time !== undefined);
    const offset = options.offset ?? new Date().getTimezoneOffset();
    return dates.map((d) => {
        if (!d) return null;
        if (!times) return writeDate(d);
        return Date.UTC(d.year, d.month - 1, d.day) + (d.time ?? 0) + (d.zone ?? offset) * 60000;
    });
}

function toNumbers(cells: unknown[]): any[] {
    return cells.map((cell) => {
        if (isMissingCell(cell)) return null;
        if (typeof cell === 'boolean') return Number(cell);
        return parseNumberCell(cell)?.value ?? null;
    });
}

/** Text is kept to the letter; only an absent value becomes null, so that every row has the column. */
const toText = (cells: unknown[]) => cells.map((cell) => (typeof cell === 'bigint' ? String(cell) : cell ?? null));

function profileColumn(cells: unknown[]): IColumnProfile {
    const sample = sampleCells(cells);
    if (sample.length === 0) return { kind: 'text', plain: true };
    // The full scan is only worth it when the sample leaves a chance. JSON booleans are no numbers here.
    if (share(sample, (c) => parseNumberCell(c) !== null) >= MOSTLY) {
        const profile = profileNumbers(cells);
        if (profile.kind === 'number') profile.numericDate = numericDateOf(cells);
        return profile;
    }
    if (share(sample, (c) => parseDateCell(c) !== null) >= MOSTLY) {
        return profileDates(cells);
    }
    return { kind: 'text', plain: true };
}

/** The words of a column name: "birthYear", "birth_year" and "Birth Year" all give birth, year. */
function wordsOf(name: string): string[] {
    return name
        .replace(/([a-z\d])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);
}

const ID_WORDS = new Set(['id', 'uuid', 'guid', 'zip', 'zipcode', 'postcode', 'postal', 'isbn', 'ean', 'upc', 'sku', 'ssn', 'fips']);
/** A column "mobile" may also count mobile visitors, so the numbers have to be as long as a phone number. */
const PHONE_WORDS = new Set(['phone', 'telephone', 'tel', 'mobile', 'cell', 'fax']);
const ID_NAME_CJK = /(编号|編號|编码|代码|邮编|邮政编码|手机|手机号|手机号码|电话|电话号码|身份证|身份证号|工号|学号|订单号|单号|番号|コード|번호|코드)$/;
const YEAR_NAME_CJK = /(年份|年度|年|연도|년도)$/;
const TIME_WORDS = new Set(['time', 'timestamp', 'ts', 'date', 'datetime', 'created', 'updated', 'modified', 'at', 'epoch', 'unixtime']);
const TIME_NAME_CJK = /(时间|時間|时间戳|日期|日時|日付|시간|날짜|일시)$/;
const YEAR_MONTH_WORDS = new Set(['month', 'yearmonth', 'ym', 'yyyymm', 'period', 'date']);
const YEAR_MONTH_NAME_CJK = /(月份|年月|月|기간|월)$/;
/** Words that make a calendar word at the end of a name a part of a date: "order month", but not "orders this week". */
const DATE_WORDS = new Set([
    'arrival', 'birth', 'calendar', 'checkin', 'checkout', 'close', 'created', 'delivery', 'departure', 'end', 'event', 'fiscal', 'hire', 'invoice',
    'iso', 'of', 'order', 'payment', 'pickup', 'purchase', 'release', 'report', 'sale', 'sales', 'ship', 'shipping', 'signup', 'start', 'transaction',
]);
/** "total time" is a duration. */
const DURATION_WORDS = new Set(['total', 'elapsed', 'estimated', 'avg', 'average', 'mean', 'max', 'min', 'cpu', 'gpu', 'response', 'run', 'duration', 'wait', 'per']);
/** Names of amounts and running numbers, which can happen to look like 20240131. */
const NO_DATE_WORDS = new Set(['amount', 'price', 'cost', 'total', 'sum', 'count', 'qty', 'quantity', 'revenue', 'no', 'num', 'number', 'code', 'batch']);
const CALENDAR_PARTS: Record<string, [number, number]> = {
    quarter: [1, 4],
    month: [1, 12],
    week: [0, 53],
    weekday: [0, 7],
    day: [1, 31],
    hour: [0, 23],
};

const MEASURE: IRole = { semanticType: 'quantitative', analyticType: 'measure' };
const dimension = (semanticType: ISemanticType): IRole => ({ semanticType, analyticType: 'dimension' });

/**
 * What a column of numbers is for. Numbers are measures unless both the name and the values say otherwise;
 * having few distinct values is no reason by itself, since real counts (children, rooms) have few as well.
 */
function roleOfNumbers(cells: unknown[], name: string, numericDate: INumericDate | undefined): IRole {
    let min = Infinity;
    let max = -Infinity;
    let whole = true;
    let flags = true;
    for (const cell of cells) {
        if (isMissingCell(cell)) continue;
        const n = parseNumberCell(cell)!.value;
        if (n < min) min = n;
        if (n > max) max = n;
        if (!Number.isInteger(n)) whole = false;
        if (typeof cell === 'string' ? !/^\s*[01]\s*$/.test(cell) : n !== 0 && n !== 1) flags = false;
    }
    const words = wordsOf(name);
    const last = words[words.length - 1] ?? '';
    const isRate = words.includes('per');

    if (whole && (ID_WORDS.has(last) || ID_NAME_CJK.test(name) || (PHONE_WORDS.has(last) && min >= 1e6))) return dimension('nominal');
    if (numericDate === 'ymd' && !NO_DATE_WORDS.has(last)) return dimension('temporal');
    if (numericDate === 'ym' && (YEAR_MONTH_WORDS.has(last) || YEAR_MONTH_NAME_CJK.test(name))) return dimension('temporal');
    if ((numericDate === 'seconds' || numericDate === 'milliseconds') && (TIME_NAME_CJK.test(name) || (TIME_WORDS.has(last) && !words.some((w) => DURATION_WORDS.has(w))))) return dimension('temporal');
    if (numericDate === 'year' && !isRate && (words.includes('year') || words.includes('yr') || YEAR_NAME_CJK.test(name))) return dimension('ordinal');
    if (flags && min !== max) return dimension('nominal');
    if (whole && words.slice(0, -1).every((w) => DATE_WORDS.has(w) || w in CALENDAR_PARTS)) {
        const range = CALENDAR_PARTS[last];
        if (range && min >= range[0] && max <= range[1]) return dimension('ordinal');
    }
    const latitude = last === 'lat' || last === 'latitude' || /(纬度|緯度|위도)$/.test(name);
    const longitude = ['lng', 'lon', 'longitude'].includes(last) || words.join(' ') === 'long' || /(经度|經度|경도)$/.test(name);
    if (latitude && min >= -90 && max <= 90) return { ...dimension('quantitative'), geoRole: 'latitude' };
    if (longitude && min >= -180 && max <= 180) return { ...dimension('quantitative'), geoRole: 'longitude' };
    return MEASURE;
}

function unreadable(cells: unknown[], values: any[]): IColumnNotice[] {
    let invalid = 0;
    let total = 0;
    let sample = '';
    cells.forEach((cell, i) => {
        if (isMissingDate(cell)) return;
        total++;
        if (values[i] === null && invalid++ === 0) sample = text(cell);
    });
    return invalid > 0 ? [{ type: 'unreadable', invalid, total, sample }] : [];
}

/**
 * @param cells the cells as they came from the file
 * @param name the name of the column, used as a hint for what its numbers are for
 */
export function readColumn(cells: unknown[], name: string, options: IColumnOptions = {}): IColumn {
    const chosen = options.semanticType;
    let profile = profileColumn(cells);
    // Dates that are too few to make it a date column still tell in which order they are written.
    if (chosen === 'temporal' && profile.kind === 'text') profile = profileDates(cells);
    const inferred: IRole =
        profile.kind === 'number' ? roleOfNumbers(cells, name, profile.numericDate) : dimension(profile.kind === 'date' ? 'temporal' : 'nominal');
    const role: IRole =
        chosen === undefined || chosen === inferred.semanticType
            ? inferred
            : { semanticType: chosen, analyticType: chosen === 'quantitative' ? 'measure' : 'dimension' };

    switch (role.semanticType) {
        case 'quantitative': {
            const values = toNumbers(cells);
            return { ...role, values, notices: unreadable(cells, values) };
        }
        case 'temporal': {
            const values = toDates(cells, profile, options);
            const notices = unreadable(cells, values);
            if (profile.ambiguous !== undefined) {
                notices.unshift({ type: 'ambiguous_date', order: options.dateOrder ?? profile.dateOrder ?? 'mdy', sample: profile.ambiguous });
            }
            return { ...role, values, notices };
        }
        default: {
            // As numbers they sort and average as such, but only when that shows the same as the text. A user who chose
            // categories may mean "NA" as one of them.
            const asNumbers = profile.kind === 'number' && profile.plain && !(chosen !== undefined && cells.some((c) => isMissingCell(c) && !isEmptyCell(c)));
            return { ...role, values: asNumbers ? toNumbers(cells) : toText(cells), notices: chosen === undefined && profile.notice ? [profile.notice] : [] };
        }
    }
}
