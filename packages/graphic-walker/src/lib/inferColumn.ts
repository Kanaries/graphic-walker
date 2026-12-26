import type { IAnalyticType, IGeoRole, ISemanticType } from '../interfaces';
import {
    IDateOrder,
    IParsedDate,
    IParsedNumber,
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
 *
 * Cells are taken in one after the other, so that a file does not have to be in memory as a whole. The result depends on
 * the cells and their order, never on the portions they came in.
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

/** What a column is, and how its cells become the values to store. */
export interface IColumnReading extends IRole {
    toValue: (cell: unknown) => any;
    /** What the values are. Cells that are numbers already stay as they are in a column of numbers, and so do texts in one of text. */
    kind: IColumnKind;
    notices: IColumnNotice[];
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

/** From this share of readable cells on, a text column is reported as "mostly" numbers or dates. */
const MOSTLY = 0.8;
const MIN_CELLS_FOR_MOSTLY = 5;
/** After this many cells that are no numbers, and more of them than numbers, the others are not worth reading. The same goes for dates. */
const GIVE_UP_AFTER = 1000;
const MAX_REMEMBERED_DATES = 10000;

const isZeroDate = (cell: unknown) => typeof cell === 'string' && cell.charCodeAt(0) <= 48 && /^0{4}-00-00(?:[T ]00:00:00(?:\.0+)?)?$/.test(cell.trim());
const isMissingDate = (cell: unknown) => isMissingCell(cell) || isZeroDate(cell);

/** A cell to show in a message. */
function text(cell: unknown): string {
    const full = typeof cell === 'string' ? cell : typeof cell === 'object' ? JSON.stringify(cell) : String(cell);
    return full.length > 40 ? `${full.slice(0, 40)}…` : full;
}

/** Reads dates, and remembers them: a column often has the same few days again and again. */
function createDateReader() {
    const known = new Map<string, IParsedDate | null>();
    return (cell: unknown): IParsedDate | null => {
        if (typeof cell !== 'string') return parseDateCell(cell);
        let date = known.get(cell);
        if (date === undefined) {
            date = parseDateCell(cell);
            if (known.size < MAX_REMEMBERED_DATES) known.set(cell, date);
        }
        return date;
    };
}

/** Cells that could not be read: how many, and the first of them. */
class Misfits {
    count = 0;
    /** Position in the column. */
    at = Infinity;
    cell: unknown;

    add(at: number, cell: unknown) {
        if (this.count++ > 0) return;
        this.at = at;
        this.cell = cell;
    }
}

const isBetween = (n: number, low: number, high: number) => n >= low && n <= high;
const isLikelyYear = (n: number) => isBetween(n, 1800, 2199);

/** Whether a number can be a date in one of the ways to write dates as numbers. In the order they are preferred. */
const NUMERIC_DATES: [INumericDate, (n: number) => boolean][] = [
    [
        'ymd',
        (n) => Number.isInteger(n) && isLikelyYear(Math.floor(n / 10000)) && isCalendarDate(Math.floor(n / 10000), Math.floor(n / 100) % 100, n % 100),
    ],
    ['ym', (n) => Number.isInteger(n) && isLikelyYear(Math.floor(n / 100)) && isBetween(n % 100, 1, 12)],
    ['year', (n) => Number.isInteger(n) && isLikelyYear(n)],
    // 2001-09-09 to 2096-10-02, the years in which a unix time in seconds has ten digits and starts with 1 to 3
    ['seconds', (n) => isBetween(n, 1e9, 4e9)],
    ['milliseconds', (n) => isBetween(n, 1e12, 4e12)],
];

/** What is known about the cells of a column as numbers. */
class NumberCells {
    /** Cells that are not missing. */
    total = 0;
    readonly invalid = new Misfits();
    /** As `invalid`, for a user who wants numbers: true and false can be 1 and 0. */
    readonly unreadable = new Misfits();
    min = Infinity;
    max = -Infinity;
    whole = true;
    /** All are 0 or 1. */
    flags = true;
    private plain = true;
    private lossy = false;
    private bare = 0;
    private bracketed = 0;
    private readonly units = new Set<string>();
    private numericDates = NUMERIC_DATES;

    get readable() {
        return this.total - this.invalid.count;
    }

    addInvalid(at: number, cell: unknown) {
        this.total++;
        this.invalid.add(at, cell);
        if (typeof cell !== 'boolean' && !isZeroDate(cell)) this.unreadable.add(at, cell);
    }

    add({ value, unit, plain, bracketed }: IParsedNumber, cell: unknown) {
        if (!plain) this.plain = false;
        if (!this.lossy && isLossyInteger(cell)) this.lossy = true;
        if (bracketed) this.bracketed++;
        if (unit) this.units.add(unit);
        this.addValue(value, !unit, typeof cell === 'string' ? /^\s*[01]\s*$/.test(cell) : value === 0 || value === 1);
    }

    /** Adds a number that was written just as JavaScript writes it. */
    addPlain(value: number) {
        if (Number.isInteger(value) && !Number.isSafeInteger(value) && /^-?\d+$/.test(String(value))) this.lossy = true;
        this.addValue(value, true, value === 0 || value === 1);
    }

    private addValue(value: number, isBare: boolean, isFlag: boolean) {
        this.total++;
        if (isBare) this.bare++;
        if (!isFlag) this.flags = false;
        if (value < this.min) this.min = value;
        if (value > this.max) this.max = value;
        if (!Number.isInteger(value)) this.whole = false;
        for (const [, fits] of this.numericDates) {
            if (fits(value)) continue;
            this.numericDates = this.numericDates.filter(([, stillFits]) => stillFits(value));
            break;
        }
    }

    /** Whether nothing so far keeps the column from being numbers. */
    get areNumbers() {
        return this.invalid.count === 0 && !this.lossy;
    }

    profile(): IColumnProfile {
        const { total, invalid, units, bracketed } = this;
        // Zip codes and long ids are digits, but reading them as numbers changes them.
        if (this.lossy) return { kind: 'text', plain: true };
        // $5 next to €5, or 5% next to 5, are not on one scale.
        if (units.size > 1 || (units.has('%') && this.bare > 0)) return { kind: 'text', plain: true };
        // (1), (2), (3) are labels; between other numbers, (3) is a loss.
        if (bracketed > 0 && bracketed === this.readable) return { kind: 'text', plain: true };
        // Says nothing about whether the numbers are meant as dates.
        if (invalid.count === 0) return { kind: 'number', plain: this.plain, numericDate: this.numericDates[0]?.[0] };
        return { kind: 'text', plain: true, notice: mostly('mostly_number', total, invalid) };
    }
}

function mostly(type: 'mostly_number' | 'mostly_date', total: number, { count, cell }: Misfits): IColumnNotice | undefined {
    if (total < MIN_CELLS_FOR_MOSTLY || (total - count) / total < MOSTLY) return undefined;
    return { type, invalid: count, total, sample: text(cell) };
}

/** What is known about the cells of a column as dates. */
class DateCells {
    /** Cells that are not missing. */
    total = 0;
    private readonly invalid = new Misfits();
    private readonly orders = {
        mdy: { fits: 0, misfits: new Misfits(), hasTimes: false },
        dmy: { fits: 0, misfits: new Misfits(), hasTimes: false },
    };
    private unordered = 0;
    /** The first date that could be read in either order. */
    private undecided: string | undefined;
    private dotted = true;
    /** As long as all cells are like 2010/11: a season, not a month. */
    private onlySeasons = true;
    private season: string | undefined;
    private hasSeveralSeasons = false;

    get readable() {
        return this.total - this.invalid.count;
    }

    get invalidCount() {
        return this.invalid.count;
    }

    add(date: IParsedDate | null, at: number, cell: unknown) {
        this.total++;
        if (!date) {
            this.invalid.add(at, cell);
            return;
        }
        if (this.onlySeasons) this.addSeason(cell);
        const mdy = orderDate(date, 'mdy');
        const dmy = orderDate(date, 'dmy');
        if (date.time !== undefined) {
            if (mdy) this.orders.mdy.hasTimes = true;
            if (dmy) this.orders.dmy.hasTimes = true;
        }
        if (!date.unordered) return;
        this.unordered++;
        if (date.unordered !== '.') this.dotted = false;
        if (mdy) this.orders.mdy.fits++;
        else this.orders.mdy.misfits.add(at, cell);
        if (dmy) this.orders.dmy.fits++;
        else this.orders.dmy.misfits.add(at, cell);
        if (mdy && dmy && date.month !== date.day) this.undecided ??= String(cell);
    }

    private addSeason(cell: unknown) {
        const season = typeof cell === 'string' && /^\s*(\d{4})[-/](\d{2})\s*$/.exec(cell);
        if (!season || (Number(season[1]) + 1) % 100 !== Number(season[2])) this.onlySeasons = false;
        else if (this.season === undefined) this.season = season[0];
        else if (this.season !== season[0]) this.hasSeveralSeasons = true;
    }

    profile(): IColumnProfile {
        const { total, invalid, orders, dotted } = this;
        if (this.onlySeasons && this.hasSeveralSeasons) return { kind: 'text', plain: true };
        const profile: IColumnProfile = { kind: 'date', plain: true };
        let misfits = invalid;
        if (this.unordered > 0) {
            const { mdy, dmy } = orders;
            const isEven = mdy.fits === dmy.fits;
            // Month first is the fallback, except for 31.12.2024: dots are only used by countries that put the day first.
            profile.dateOrder = isEven ? (dotted ? 'dmy' : 'mdy') : dmy.fits > mdy.fits ? 'dmy' : 'mdy';
            // 13/01/2024 together with 01/13/2024: no single order reads both.
            misfits = this.misfitsOf(profile.dateOrder);
            if (isEven && !dotted) profile.ambiguous = this.undecided;
        }
        if (misfits.count === 0) return profile;
        return { ...profile, kind: 'text', notice: mostly('mostly_date', total, misfits) };
    }

    /** The cells that are no dates in this order. */
    misfitsOf(order: IDateOrder): Misfits {
        const both = [this.invalid, this.orders[order].misfits].sort((a, b) => a.at - b.at);
        const result = new Misfits();
        result.count = both[0].count + both[1].count;
        result.at = both[0].at;
        result.cell = both[0].cell;
        return result;
    }

    hasTimes(order: IDateOrder) {
        return this.orders[order].hasTimes;
    }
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

function toNumber(cell: unknown): number | null {
    if (isMissingCell(cell)) return null;
    if (typeof cell === 'boolean') return Number(cell);
    return parseNumberCell(cell)?.value ?? null;
}

/** Text is kept to the letter; only an absent value becomes null, so that every row has the column. */
const toText = (cell: unknown) => (typeof cell === 'bigint' ? String(cell) : cell ?? null);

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
function roleOfNumbers({ min, max, whole, flags }: NumberCells, name: string, numericDate: INumericDate | undefined): IRole {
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

const unreadable = (total: number, { count, cell }: Misfits): IColumnNotice[] =>
    count > 0 ? [{ type: 'unreadable', invalid: count, total, sample: text(cell) }] : [];

/** Takes in the cells of a column and then tells what the column is. */
export class ColumnReader {
    private readonly numbers = new NumberCells();
    private readonly dates = new DateCells();
    private readsNumbers = true;
    private readsDates = true;
    /** Some cells say that there is no value, like "NA". */
    private hasMissingWords = false;
    private count = 0;
    private readonly readDate = createDateReader();

    /**
     * @param name the name of the column, used as a hint for what its numbers are for
     */
    constructor(
        private readonly name: string,
        private readonly options: IColumnOptions = {},
    ) {}

    /** Whether all cells so far are numbers that lose nothing when they are stored as such. */
    get areNumbers() {
        return this.readsNumbers && this.numbers.areNumbers;
    }

    add(cells: ArrayLike<unknown>) {
        for (let i = 0; i < cells.length; i++) {
            if (!this.readsNumbers && !this.readsDates) return;
            this.addCell(cells[i]);
        }
    }

    /** Does what `add` does for the texts of these numbers, `String` of each, without making them. */
    addPlainNumbers(values: ArrayLike<number>) {
        for (let i = 0; i < values.length; i++) {
            const value = values[i];
            const at = this.count++;
            if (this.readsNumbers) this.numbers.addPlain(value);
            if (this.readsDates) {
                // The only digits that make a date of their own are 20240131.
                const cell = isBetween(value, 18000101, 21991231) ? String(value) : value;
                this.dates.add(this.readDate(cell), at, cell);
            }
            this.giveUp();
        }
    }

    private addCell(cell: unknown) {
        const at = this.count++;
        if (isMissingCell(cell)) {
            if (!this.hasMissingWords && !isEmptyCell(cell)) this.hasMissingWords = true;
            return;
        }
        if (this.readsNumbers) {
            const parsed = parseNumberCell(cell);
            if (parsed) this.numbers.add(parsed, cell);
            else this.numbers.addInvalid(at, cell);
        }
        if (this.readsDates && !isZeroDate(cell)) this.dates.add(this.readDate(cell), at, cell);
        this.giveUp();
    }

    private giveUp() {
        // What the user asked for is read to the end.
        if (this.options.semanticType !== undefined) return;
        const isHopeless = (invalid: number, readable: number) => invalid >= GIVE_UP_AFTER && invalid > readable;
        if (this.readsNumbers && isHopeless(this.numbers.invalid.count, this.numbers.readable)) this.readsNumbers = false;
        if (this.readsDates && isHopeless(this.dates.invalidCount, this.dates.readable)) this.readsDates = false;
    }

    private profile(): IColumnProfile {
        const { numbers, dates, readsNumbers, readsDates } = this;
        // Counted without 0000-00-00, which is no value in a column of dates.
        const total = readsDates ? dates.total : numbers.total;
        if (total > 0 && readsNumbers && numbers.readable / total >= MOSTLY) return numbers.profile();
        if (total > 0 && readsDates && dates.readable / total >= MOSTLY) return dates.profile();
        return { kind: 'text', plain: true };
    }

    finish(): IColumnReading {
        const { numbers, dates, options } = this;
        const chosen = options.semanticType;
        let profile = this.profile();
        // Dates that are too few to make it a date column still tell in which order they are written.
        if (chosen === 'temporal' && profile.kind === 'text') profile = dates.profile();
        const inferred: IRole =
            profile.kind === 'number' ? roleOfNumbers(numbers, this.name, profile.numericDate) : dimension(profile.kind === 'date' ? 'temporal' : 'nominal');
        const role: IRole =
            chosen === undefined || chosen === inferred.semanticType
                ? inferred
                : { semanticType: chosen, analyticType: chosen === 'quantitative' ? 'measure' : 'dimension' };

        switch (role.semanticType) {
            case 'quantitative':
                return { ...role, toValue: toNumber, kind: 'number', notices: chosen ? unreadable(dates.total, numbers.unreadable) : [] };
            case 'temporal': {
                if (profile.kind === 'number') return { ...role, ...this.numericDates(profile.numericDate), notices: [] };
                const order = options.dateOrder ?? profile.dateOrder ?? 'mdy';
                const notices = unreadable(dates.total, dates.misfitsOf(order));
                if (profile.ambiguous !== undefined) notices.unshift({ type: 'ambiguous_date', order, sample: profile.ambiguous });
                return { ...role, toValue: this.dateWriter(order), kind: 'date', notices };
            }
            default: {
                // As numbers they sort and average as such, but only when that shows the same as the text. A user who chose
                // categories may mean "NA" as one of them.
                const asNumbers = profile.kind === 'number' && profile.plain && !(chosen !== undefined && this.hasMissingWords);
                const notices = chosen === undefined && profile.notice ? [profile.notice] : [];
                return { ...role, toValue: asNumbers ? toNumber : toText, kind: asNumbers ? 'number' : 'text', notices };
            }
        }
    }

    private numericDates(format: INumericDate | undefined): Pick<IColumnReading, 'toValue' | 'kind'> {
        if (!format) return { toValue: toNumber, kind: 'number' };
        const toValue = (cell: unknown) => {
            const n = toNumber(cell);
            return n === null ? null : readNumericDate(n, format);
        };
        return { toValue, kind: 'date' };
    }

    private dateWriter(order: IDateOrder) {
        const { readDate } = this;
        // One way of writing for the whole column, because the rest of the app reads the format off a single value: days stay
        // days ("2024-01-31"), and times of day become timestamps, which mean the same in every time zone and query engine.
        const hasTimes = this.dates.hasTimes(order);
        const offset = this.options.offset ?? new Date().getTimezoneOffset();
        return (cell: unknown): string | number | null => {
            const parsed = isMissingDate(cell) ? null : readDate(cell);
            const d = parsed && orderDate(parsed, order);
            if (!d) return null;
            if (!hasTimes) return writeDate(d);
            return Date.UTC(d.year, d.month - 1, d.day) + (d.time ?? 0) + (d.zone ?? offset) * 60000;
        };
    }
}

/**
 * @param cells the cells as they came from the file
 * @param name the name of the column, used as a hint for what its numbers are for
 */
export function readColumn(cells: unknown[], name: string, options: IColumnOptions = {}): IColumn {
    const reader = new ColumnReader(name, options);
    reader.add(cells);
    const { toValue, kind: _, ...column } = reader.finish();
    return { ...column, values: cells.map((cell) => toValue(cell)) };
}
