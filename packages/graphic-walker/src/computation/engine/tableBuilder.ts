import { fidOf, fieldOf, nameOf } from '../../dataSource/utils';
import { ColumnReader, type IColumnOptions, type IColumnReading } from '../../lib/inferColumn';
import { chunkRowsFor, decodeColumn, encodeColumn, IS_NULL, IS_UNDEFINED, type IColumnChunk, type INumberChunk } from './column';
import type { IChunkSink, IIngestedTable } from './types';

/** Characters of source text whose rows may be held before they are stored. */
const MAX_OPEN_CHARS = 64 * 1024 * 1024;
/** Every chunk costs memory and time of its own, however short it is. These limit how many short ones a column and a table may have. */
const MAX_CHUNKS_PER_COLUMN = 2048;
const MAX_CHUNKS_PER_TABLE = 32768;
/** A chunk with this many times the text it should have is worse than more chunks. A column may then have more of them by the second factor. */
const EXCESSIVE_TEXT = 4;
const EXTRA_CHUNKS = 4;

export const emptyDataError = () => new Error('The file has no data.');

export interface IChunkLimits {
    /** Rows per chunk, a power of two. */
    rows: number;
    /** Characters of source text per chunk. Longer rows bring the number of rows down. */
    chars: number;
    /** Chunks per column, a power of two and at least 2. Only chunks that have `rows` rows may be more. */
    chunks: number;
}

const powerOfTwoWithin = (value: number) => 2 ** Math.floor(Math.log2(value));

const chunkLimitsFor = (columnCount: number): IChunkLimits => ({
    rows: powerOfTwoWithin(chunkRowsFor(columnCount)),
    chars: MAX_OPEN_CHARS,
    chunks: powerOfTwoWithin(Math.max(2, Math.min(MAX_CHUNKS_PER_COLUMN, MAX_CHUNKS_PER_TABLE / Math.max(1, columnCount)))),
});

/** Rows that were stored together. */
interface IRun {
    chunk: number;
    start: number;
    rows: number;
    /** About how much source text they were read from. */
    chars: number;
}

/** Two runs that follow each other, and the one they become. */
interface IJoin {
    run: IRun;
    parts: [IRun, IRun];
}

const NO_VALUES: IColumnChunk = { kind: 'raw', values: [] };

/**
 * Collects rows and stores them chunk by chunk. All chunks of a table have the same number of rows, but how much text a row takes shows only on
 * the way. When the rows at hand take too much, chunks get shorter from there on, and `settle` cuts those stored before to the same length.
 * When there are too many chunks, they get longer again, and the short ones are joined in pairs. So the text of a few very long rows may exceed
 * the limit, but it never cuts millions of short rows into tiny chunks. Where long rows are many, more chunks are allowed.
 */
abstract class TableBuilder<T> {
    protected openRows = 0;
    protected readonly runs: IRun[] = [];
    private storedRows = 0;
    private chunkRows: number;
    private maxChunks: number;
    private textLength = 0;
    /** How much text the open rows take, in the portions they came in. */
    private openText: { rows: number; chars: number }[] = [];

    constructor(
        private readonly limits: IChunkLimits,
        protected readonly sink: IChunkSink,
    ) {
        this.chunkRows = limits.rows;
        this.maxChunks = limits.chunks;
    }

    /** Adds records `from` to `to` to the open rows. */
    protected abstract hold(records: T[], from: number, to: number): void | Promise<void>;
    /** Stores the first open rows of every column as the given run. */
    protected abstract store(run: IRun): Promise<void>;
    /** Calls `join` for every column. */
    protected abstract joinColumns(joins: IJoin[]): Promise<void>;

    /** `chars` is the length of the text that the records were read from. */
    async append(records: T[], chars: number) {
        this.textLength += chars;
        for (let from = 0; from < records.length;) {
            const to = Math.min(records.length, from + this.chunkRows - this.openRows);
            await this.hold(records, from, to);
            this.openRows += to - from;
            this.openText.push({ rows: to - from, chars: (chars * (to - from)) / records.length });
            from = to;
            if (this.openRows === this.chunkRows) await this.flush();
            else await this.limitOpenText();
        }
    }

    private async limitOpenText() {
        const maxChars = this.limits.chars;
        for (;;) {
            const openChars = this.openText.reduce((sum, { chars }) => sum + chars, 0);
            if (openChars <= maxChars) return;
            this.allowMoreChunksFor(openChars);
            // Half of what is allowed, so that rows a little longer than these do not shorten the chunks again.
            const targetRows = Math.max(1, (this.openRows * maxChars) / openChars / 2);
            const rowsSoFar = this.storedRows + this.openRows;
            while (this.chunkRows > targetRows && rowsSoFar < (this.maxChunks * this.chunkRows) / 2) this.chunkRows /= 2;
            if (this.openRows < this.chunkRows) return;
            while (this.openRows >= this.chunkRows) await this.flush();
        }
    }

    /** Returns whether there may be more chunks than before, so that none needs to hold this much text. */
    private allowMoreChunksFor(chars: number): boolean {
        const { limits } = this;
        if (chars <= EXCESSIVE_TEXT * limits.chars || this.maxChunks > limits.chunks) return false;
        this.maxChunks = EXTRA_CHUNKS * limits.chunks;
        return true;
    }

    private async flush() {
        this.sink.checkAborted();
        const rows = Math.min(this.openRows, this.chunkRows);
        const run = { chunk: this.storedRows / this.chunkRows, start: this.storedRows, rows, chars: this.takeText(rows) };
        await this.store(run);
        this.runs.push(run);
        this.storedRows += run.rows;
        this.openRows -= run.rows;
        if (this.chunkRows < this.limits.rows && this.storedRows >= this.maxChunks * this.chunkRows) await this.lengthenChunks();
    }

    private async lengthenChunks() {
        const { chunkRows, runs } = this;
        // Longer ones may come before, but none after.
        const firstShort = runs.findIndex(({ rows }) => rows === chunkRows);
        const short = runs.slice(firstShort);
        const joins: IJoin[] = [];
        for (let i = 0; i < short.length; i += 2) {
            const [first, second] = [short[i], short[i + 1]];
            const run = { chunk: first.chunk / 2, start: first.start, rows: 2 * chunkRows, chars: first.chars + second.chars };
            joins.push({ run, parts: [first, second] });
        }
        if (this.allowMoreChunksFor(Math.max(...joins.map(({ run }) => run.chars)))) return;
        this.chunkRows *= 2;
        runs.length = firstShort;
        await this.joinColumns(joins);
        runs.push(...joins.map(({ run }) => run));
    }

    /** Joins stored chunks of a column. `joinChunks` gets the data of the two parts. */
    protected async join(
        column: string,
        joins: IJoin[],
        joinChunks = (_join: IJoin, parts: IColumnChunk[]) => encodeColumn(parts.flatMap((part) => decodeColumn(part))),
    ) {
        const { sink } = this;
        for (const join of joins) {
            sink.checkAborted();
            const [first, second] = join.parts;
            const parts = [await sink.get(column, first.chunk), await sink.get(column, second.chunk)];
            await sink.put(column, join.run.chunk, joinChunks(join, parts));
        }
        // The places after the last joined chunk still hold parts. Rows to come may or may not take them.
        const { run, parts } = joins[joins.length - 1];
        for (let chunk = run.chunk + 1; chunk <= parts[1].chunk; chunk++) await sink.put(column, chunk, NO_VALUES);
    }

    /** Removes the first open rows from `openText` and returns how much text they took. */
    private takeText(rows: number): number {
        let chars = 0;
        while (rows > 0) {
            const [first] = this.openText;
            const dropped = Math.min(rows, first.rows);
            const droppedChars = (first.chars * dropped) / first.rows;
            rows -= dropped;
            chars += droppedChars;
            first.chars -= droppedChars;
            first.rows -= dropped;
            if (first.rows === 0) this.openText.shift();
        }
        return chars;
    }

    protected async flushAll() {
        if (this.openRows > 0) await this.flush();
        return { rowCount: this.storedRows, chunkRows: this.chunkRows, textLength: Math.round(this.textLength) };
    }

    /** Brings a stored column into its final form: chunks of the final length, and values changed by what `conversionOf` gives for their run. */
    protected async settle(column: string, conversionOf: (run: IRun) => ((value: any) => any) | undefined = () => undefined) {
        const { chunkRows, sink } = this;
        // Backwards, because the parts of a run take the places of later runs.
        for (const run of [...this.runs].reverse()) {
            const convert = conversionOf(run);
            if (!convert && run.rows <= chunkRows) continue;
            sink.checkAborted();
            const stored = decodeColumn(await sink.get(column, run.chunk));
            const values = convert ? stored.map((value) => convert(value)) : stored;
            for (let from = 0; from < run.rows; from += chunkRows) {
                await sink.put(column, (run.start + from) / chunkRows, encodeColumn(values.slice(from, from + chunkRows)));
            }
        }
    }
}

/** Decimals of up to 15 digits in the form `String(number)` gives them. They need no slow round trip to prove it. */
const PLAIN_NUMBER = /^(?!-0$|-?0\.0{6})-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/;
const PLAIN_NUMBER_LENGTH = 15;

/** The numbers behind the texts, provided that `String` turns every number back into its text. */
function encodeNumberTexts(values: any[]): INumberChunk | null {
    const numbers = new Float64Array(values.length);
    for (let i = 0; i < values.length; i++) {
        const text = values[i];
        if (typeof text !== 'string') return null;
        const number = Number(text);
        const isPlain = text.length <= PLAIN_NUMBER_LENGTH && PLAIN_NUMBER.test(text);
        if (!isPlain && !(Number.isFinite(number) && String(number) === text)) return null;
        numbers[i] = number;
    }
    return { kind: 'number', values: numbers };
}

/** Strings cut out of a long text keep all of it in memory. Cloning gives them memory of their own. */
function ownStrings(chunk: IColumnChunk): IColumnChunk {
    if (chunk.kind === 'number') return chunk;
    return chunk.kind === 'dict' ? { ...chunk, dict: structuredClone(chunk.dict) } : { ...chunk, values: structuredClone(chunk.values) };
}

/** Whether every value is a number or null, as in a finished column of numbers. */
function isFinished(chunk: IColumnChunk): boolean {
    if (chunk.kind !== 'number') return false;
    const { values, nulls } = chunk;
    return values.every((value, i) => (nulls?.[i] ? nulls[i] === IS_NULL : Number.isFinite(value)));
}

function hasUndefined(chunk: IColumnChunk): boolean {
    if (chunk.kind === 'number') return chunk.nulls !== undefined && chunk.nulls.includes(IS_UNDEFINED);
    const values = chunk.kind === 'dict' ? chunk.dict : chunk.values;
    return values.includes(undefined);
}

class InferredColumn {
    cells: any[] = [];
    private readonly reader: ColumnReader;
    private reading?: IColumnReading;
    /** Runs that are stored as numbers in place of their text. */
    private readonly numbersForText = new Set<IRun>();
    /** Other runs that need no change if this turns out to be a column of numbers, or one of text. */
    private readonly finishedNumbers = new Set<IRun>();
    private readonly finishedText = new Set<IRun>();

    constructor(
        readonly fid: string,
        readonly path: string[],
        options: IColumnOptions,
    ) {
        this.reader = new ColumnReader(nameOf(path), options);
    }

    /** Takes the first cells out as a chunk. */
    take(run: IRun): IColumnChunk {
        const { cells, reader } = this;
        this.cells = cells.splice(run.rows);
        const numbers = reader.areNumbers ? encodeNumberTexts(cells) : null;
        if (numbers) {
            reader.addPlainNumbers(numbers.values);
            this.numbersForText.add(run);
            return numbers;
        }
        const data = ownStrings(encodeColumn(cells));
        // The reader remembers some of the cells, so it must not get those that hold on to the text of the file.
        reader.add(decodeColumn(data));
        this.note(run, data);
        return data;
    }

    private note(run: IRun, data: IColumnChunk) {
        if (isFinished(data)) this.finishedNumbers.add(run);
        if (!hasUndefined(data)) this.finishedText.add(run);
    }

    /** Joins two stored chunks. Numbers in place of text can stay only if both parts have them. */
    join({ run, parts }: IJoin, chunks: IColumnChunk[]): IColumnChunk {
        const { numbersForText, finishedNumbers, finishedText } = this;
        const keepsNumbers = parts.every((part) => numbersForText.has(part));
        const values = parts.flatMap((part, i) => {
            const stored = decodeColumn(chunks[i]);
            return numbersForText.has(part) && !keepsNumbers ? stored.map(String) : stored;
        });
        const data = encodeColumn(values);
        for (const part of parts) [numbersForText, finishedNumbers, finishedText].forEach((runs) => runs.delete(part));
        if (keepsNumbers) numbersForText.add(run);
        else this.note(run, data);
        return data;
    }

    /** What the column is. Call it after the last row. */
    finish(): IColumnReading {
        return (this.reading ??= this.reader.finish());
    }

    /** Only the whole column tells how its cells are to be read. This brings the runs stored before in line with it. */
    conversionOf(run: IRun): ((value: any) => any) | undefined {
        const { kind, toValue } = this.finish();
        const isNumbersForText = this.numbersForText.has(run);
        if (kind === 'number') return isNumbersForText || this.finishedNumbers.has(run) ? undefined : toValue;
        if (isNumbersForText) return (value) => toValue(String(value));
        return kind === 'text' && this.finishedText.has(run) ? undefined : toValue;
    }
}

/** How columns are to be read whose type the user has chosen, by fid. */
export type IColumnChoices = Record<string, Pick<IColumnOptions, 'semanticType' | 'dateOrder'>>;

/** Builds a table from records of one shape: finds the type of every column and stores what `transData` would give, chunk by chunk. */
export class InferredTable<T> extends TableBuilder<T> {
    private readonly columns: InferredColumn[];
    private readonly offset = new Date().getTimezoneOffset();

    /** `paths` says where the value of each column is within a record, and `valueOf` reads it. */
    constructor(
        paths: string[][],
        private readonly valueOf: (record: T, column: number) => any,
        sink: IChunkSink,
        limits = chunkLimitsFor(paths.length),
        choices: IColumnChoices = {},
    ) {
        super(limits, sink);
        this.columns = paths.map((path, i) => new InferredColumn(fidOf(i), path, { ...choices[fidOf(i)], offset: this.offset }));
    }

    protected hold(records: T[], from: number, to: number) {
        const { valueOf } = this;
        this.columns.forEach(({ cells }, column) => {
            for (let i = from; i < to; i++) cells.push(valueOf(records[i], column));
        });
    }

    protected async store(run: IRun) {
        for (const column of this.columns) await this.sink.put(column.fid, run.chunk, column.take(run));
    }

    protected async joinColumns(joins: IJoin[]) {
        for (const column of this.columns) await this.join(column.fid, joins, (join, chunks) => column.join(join, chunks));
    }

    async finish(): Promise<IIngestedTable> {
        const { columns } = this;
        const size = await this.flushAll();
        for (const column of columns) await this.settle(column.fid, (run) => column.conversionOf(run));
        return {
            columns: columns.map(({ fid }) => fid),
            ...size,
            meta: columns.map((column) => fieldOf(column.path, column.fid, column.finish(), this.offset)),
            notices: Object.fromEntries(columns.map((column) => [column.fid, column.finish().notices]).filter(([, notices]) => notices.length > 0)),
        };
    }
}

/** Builds a table from rows as they are. Its columns are the keys of all rows, in the order they first appear. */
export class RowTable extends TableBuilder<any> {
    private readonly columns = new Map<string, any[]>();

    constructor(columnCount: number, sink: IChunkSink, limits = chunkLimitsFor(columnCount)) {
        super(limits, sink);
    }

    protected async hold(rows: any[], from: number, to: number) {
        for (let i = from; i < to; i++) {
            const row = rows[i];
            for (const key of Object.keys(row)) {
                const cells = this.columns.get(key) ?? (await this.addColumn(key));
                cells[this.openRows + i - from] = row[key];
            }
        }
    }

    private async addColumn(key: string) {
        for (const { chunk, rows } of this.runs) await this.sink.put(key, chunk, encodeColumn(new Array(rows)));
        const cells: any[] = [];
        this.columns.set(key, cells);
        return cells;
    }

    protected async store(run: IRun) {
        for (const [key, cells] of this.columns) {
            // Rows without the key leave holes, which read as undefined.
            cells.length = this.openRows;
            this.columns.set(key, cells.splice(run.rows));
            await this.sink.put(key, run.chunk, encodeColumn(cells));
        }
    }

    protected async joinColumns(joins: IJoin[]) {
        for (const key of this.columns.keys()) await this.join(key, joins);
    }

    async finish(): Promise<Omit<IIngestedTable, 'meta' | 'notices'>> {
        const size = await this.flushAll();
        const columns = [...this.columns.keys()];
        for (const column of columns) await this.settle(column);
        return { columns, ...size };
    }
}
