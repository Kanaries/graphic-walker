import Papa from 'papaparse';
import { createPause, DEFAULT_SLICES, MAX_RECORD_CHARS, readText, type ISliceSizes } from './fileText';
import { emptyDataError, InferredTable, type IColumnChoices } from './tableBuilder';
import type { IChunkSink, IIngestedTable } from './types';

/**
 * Papa Parse gets this much text at a time. It cannot be interrupted, and for each quoted cell it may search all of the text for the next
 * delimiter.
 */
const PARSER_CHARS = 64 * 1024;

/** Parses a text that comes in pieces. The result is that of parsing it whole. `start` is the text that delimiter and line ending are guessed from. */
function createRowParser(start: string) {
    const { delimiter, linebreak } = Papa.parse(start, { preview: 1 }).meta;
    const parser = new Papa.Parser({ delimiter, newline: linebreak as '\n' });
    let rest = '';
    let enough = 0;
    let rowCount = 0;
    return (text: string, last: boolean): { rows: string[][]; chars: number } => {
        const input = rest + text;
        if (!last && input.length < enough) {
            rest = input;
            return { rows: [], chars: 0 };
        }
        // Leaves out the last row unless this is the end, because it may go on. `cursor` is the end of the last row given.
        const { data, meta } = parser.parse(input, 0, !last);
        rowCount += data.length;
        if (!last) {
            rest = input.substring(meta.cursor);
            if (rest.length > MAX_RECORD_CHARS) {
                throw new Error(`The CSV file cannot be read: row ${rowCount + 1} is too long, most likely because a quote in it is never closed.`);
            }
            // A long row is read again from its start each time, so the next try waits until there is much more of it.
            enough = Math.min(2 * rest.length, MAX_RECORD_CHARS + 1);
        }
        return { rows: data, chars: meta.cursor };
    };
}

/** Where to find the columns of a record: names in the order of the keys of an object filled from left to right, so the last duplicate wins. */
function readHeader(names: string[]) {
    const positions: Record<string, string> = {};
    names.forEach((name, position) => {
        positions[name] = String(position);
    });
    const keys = Object.keys(positions);
    return { width: names.length, paths: keys.map((key) => [key]), positions: keys.map((key) => Number(positions[key])) };
}

export interface ICsvOptions {
    encoding?: string;
    slices?: ISliceSizes;
    choices?: IColumnChoices;
}

/**
 * Reads a CSV file into a table. Rows whose length differs from the header's are left out, and so is the line break at the end of a file with
 * one column, which reads as one more row.
 */
export async function ingestCsv(file: Blob, options: ICsvOptions, sink: IChunkSink): Promise<IIngestedTable> {
    const { encoding = 'utf-8', slices = DEFAULT_SLICES, choices } = options;
    const pause = createPause();
    let parse: ReturnType<typeof createRowParser> | undefined;
    let header: ReturnType<typeof readHeader> | undefined;
    let table: InferredTable<string[]> | undefined;
    /** A blank last row, held back until another one follows. */
    let blank: string[] | undefined;

    const take = async (text: string, last: boolean) => {
        const { rows, chars } = parse!(text, last);
        if (!header && rows.length > 0) header = readHeader(rows.shift()!);
        if (!header || rows.length === 0) return;
        const { width, paths, positions } = header;
        table ??= new InferredTable(paths, (row, column) => row[positions[column]], sink, undefined, choices);
        const fitting = rows.filter((row) => row.length === width);
        if (paths.length === 1 && fitting.length > 0) {
            if (blank) fitting.unshift(blank);
            blank = fitting[fitting.length - 1][positions[0]] === '' ? fitting.pop() : undefined;
        }
        await table.append(fitting, chars);
    };

    let doneBefore = 0;
    for await (const { text, last, done } of readText(file, encoding, slices)) {
        parse ??= createRowParser(text);
        let at = 0;
        do {
            sink.checkAborted();
            const end = Math.min(text.length, at + PARSER_CHARS);
            await take(text.substring(at, end), last && end === text.length);
            at = end;
            sink.progress(at === text.length ? done : doneBefore + ((done - doneBefore) * at) / text.length);
            await pause();
        } while (at < text.length);
        doneBefore = done;
    }
    const result = await table?.finish();
    if (!result?.rowCount || result.columns.length === 0) throw emptyDataError();
    return result;
}
