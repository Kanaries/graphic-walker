import { ColumnFinder, readCell } from '../../dataSource/utils';
import { DEFAULT_SLICES, MAX_RECORD_CHARS, readText, type ISliceSizes, type ITextPiece } from './fileText';
import { emptyDataError, InferredTable, type IColumnChoices } from './tableBuilder';
import type { IChunkSink, IIngestedTable } from './types';

const QUOTE = 34;
const COMMA = 44;
const COLON = 58;
const OPEN_BRACKET = 91;
const BACKSLASH = 92;
const CLOSE_BRACKET = 93;
const OPEN_BRACE = 123;
const CLOSE_BRACE = 125;

const WHITESPACE = /[ \t\n\r]*/y;

/** Walks through a JSON text that is too long for one string. It only finds where values end; `JSON.parse` reads and checks them. */
export class JsonStream {
    private readonly pieces: AsyncGenerator<ITextPiece>;
    /** Text from the first character not yet consumed on. */
    private text = '';
    private ended = false;
    /** Share of the file read so far, 0 to 1. */
    done = 0;

    /** State of the search for the end of a value: how far it got, and whether that is inside nested values or a string. */
    private at = 0;
    private depth = 0;
    private inString = false;

    constructor(file: Blob, slices: ISliceSizes) {
        this.pieces = readText(file, 'utf-8', slices);
    }

    private async fill() {
        const { value } = await this.pieces.next();
        if (!value) {
            this.ended = true;
            return;
        }
        this.text += value.text;
        this.done = value.done;
    }

    private consume(length: number) {
        this.text = this.text.substring(length);
        this.at = 0;
    }

    private unexpected(at = 0) {
        const char = this.text[at];
        return new SyntaxError(char ? `Unexpected token ${JSON.stringify(char)} in JSON` : 'Unexpected end of JSON input');
    }

    /** The next character that is not white space, or '' at the end of the file. */
    async peek(): Promise<string> {
        for (;;) {
            WHITESPACE.lastIndex = 0;
            this.consume(WHITESPACE.exec(this.text)![0].length);
            if (this.text || this.ended) return this.text.charAt(0);
            await this.fill();
        }
    }

    /** Consumes the next character, which has to be one of `expected`. */
    private async take(expected: string): Promise<string> {
        const char = await this.peek();
        if (!char || !expected.includes(char)) throw this.unexpected();
        this.consume(1);
        return char;
    }

    /** Moves `at` to the next separator or closing bracket on the level of the current value. False if the text at hand ends before. */
    private seek(): boolean {
        const { text } = this;
        let { at, depth, inString } = this;
        let found = false;
        for (; at < text.length; at++) {
            const code = text.charCodeAt(at);
            if (inString) {
                if (code === QUOTE) inString = false;
                else if (code === BACKSLASH) {
                    // The escaped character has to be skipped as well, so wait for it.
                    if (at + 1 === text.length) break;
                    at++;
                }
            } else if (code === QUOTE) {
                inString = true;
            } else if (code === OPEN_BRACE || code === OPEN_BRACKET) {
                depth++;
            } else if (code === CLOSE_BRACE || code === CLOSE_BRACKET) {
                if (depth === 0) {
                    found = true;
                    break;
                }
                depth--;
            } else if (depth === 0 && (code === COMMA || code === COLON)) {
                found = true;
                break;
            }
        }
        this.at = at;
        this.depth = depth;
        this.inString = inString;
        return found;
    }

    /** Reads one member of an object or array. */
    async value(): Promise<any> {
        while (!this.seek()) {
            if (this.ended) throw this.unexpected(this.text.length);
            await this.fill();
        }
        const value = JSON.parse(this.text.substring(0, this.at));
        this.consume(this.at);
        return value;
    }

    /** The keys of an object. The value has to be read before asking for the next key. */
    async *keys(): AsyncGenerator<string> {
        await this.take('{');
        if ((await this.peek()) === '}') {
            await this.take('}');
            return;
        }
        do {
            if ((await this.peek()) !== '"') throw this.unexpected();
            const key = await this.value();
            await this.take(':');
            yield key;
        } while ((await this.take(',}')) === ',');
    }

    /** Stops at every element of an array. The element has to be read before going on. */
    async *elements(): AsyncGenerator<void> {
        await this.take('[');
        if ((await this.peek()) === ']') {
            await this.take(']');
            return;
        }
        do {
            yield;
        } while ((await this.take(',]')) === ',');
    }

    /** The elements of an array, many at a time, with the length of their text. */
    async *batches(): AsyncGenerator<{ records: any[]; chars: number }> {
        await this.take('[');
        let isFirst = true;
        for (;;) {
            const end = await this.endOfBatch();
            const closes = this.text.charCodeAt(end) === CLOSE_BRACKET;
            const records = JSON.parse(`[${this.text.substring(0, end)}]`);
            if (records.length === 0 && !(isFirst && closes)) throw this.unexpected(end);
            isFirst = false;
            this.consume(end + 1);
            if (records.length > 0) yield { records, chars: end };
            if (closes) return;
        }
    }

    /** The end of the last element that the text at hand holds completely. Reads on as long as there is none. */
    private async endOfBatch(): Promise<number> {
        let end = -1;
        for (;;) {
            while (this.seek()) {
                const code = this.text.charCodeAt(this.at);
                if (code === CLOSE_BRACKET) return this.at;
                if (code !== COMMA) throw this.unexpected(this.at);
                end = this.at++;
            }
            if (end >= 0) {
                // The search goes back to the start of the element that is cut off.
                this.depth = 0;
                this.inString = false;
                return end;
            }
            if (this.ended) throw this.unexpected(this.text.length);
            if (this.text.length > MAX_RECORD_CHARS) {
                throw new Error('The JSON file cannot be read: a record is too long, most likely because a quote or bracket is never closed.');
            }
            await this.fill();
        }
    }

    /** Makes sure that nothing follows. */
    async end() {
        if (await this.peek()) throw this.unexpected();
    }
}

/**
 * Reads a JSON file with an array of records into a table. Any record can bring new columns, and those of nested objects are flattened.
 * Most files show all their columns at the start. When one does not, it is read a second time, with the columns known.
 */
export async function ingestJson(file: Blob, sink: IChunkSink, slices = DEFAULT_SLICES, choices?: IColumnChoices): Promise<IIngestedTable> {
    const finder = new ColumnFinder();
    let best = 0;

    const read = async (take: (records: any[], chars: number) => Promise<void> | void) => {
        const json = new JsonStream(file, slices);
        if ((await json.peek()) !== '[') throw new Error('The file must hold a JSON array of records.');
        for await (const { records, chars } of json.batches()) {
            sink.checkAborted();
            await take(records, chars);
            // A second reading starts over, but the progress does not go back.
            best = Math.max(best, json.done);
            sink.progress(best);
        }
        await json.end();
    };
    const createTable = () => {
        const { columns } = finder;
        return new InferredTable<any>(
            columns.map(({ path }) => path),
            (record, column) => readCell(record, columns[column]),
            sink,
            undefined,
            choices,
        );
    };
    const layout = () => JSON.stringify(finder.columns);

    let table: InferredTable<any> | undefined;
    let known = { version: -1, layout: '' };
    let isComplete = true;
    await read(async (records, chars) => {
        finder.add(records);
        if (!isComplete) return;
        if (finder.version !== known.version) {
            const now = { version: finder.version, layout: layout() };
            isComplete = !table || now.layout === known.layout;
            known = now;
        }
        if (isComplete) await (table ??= createTable()).append(records, chars);
    });
    if (!table || finder.columns.length === 0) throw emptyDataError();
    if (!isComplete) {
        sink.clear();
        const complete = (table = createTable());
        await read((records, chars) => complete.append(records, chars));
    }
    return table.finish();
}
