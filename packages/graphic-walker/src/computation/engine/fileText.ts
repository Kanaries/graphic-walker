/** Sizes in bytes of the pieces a file is read in. */
export interface ISliceSizes {
    first: number;
    rest: number;
}

const SLICE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_SLICES: ISliceSizes = { first: SLICE_BYTES, rest: SLICE_BYTES };

/** Longest row or record, in characters. Past it the file is most likely broken, for example by a quote that is never closed. */
export const MAX_RECORD_CHARS = 64 * 1024 * 1024;

export interface ITextPiece {
    text: string;
    last: boolean;
    /** Share of the file read so far, 0 to 1. */
    done: number;
}

const PAUSE_INTERVAL = 100;

/** Gives a function to call often while working through a text. It lets messages in now and then, such as the one that cancels the reading. */
export function createPause(): () => Promise<void> {
    let last = Date.now();
    return async () => {
        if (Date.now() - last < PAUSE_INTERVAL) return;
        await new Promise((resolve) => setTimeout(resolve, 0));
        last = Date.now();
    };
}

/** A byte order mark says more about a file than the encoding someone picked for it, as in `FileReader.readAsText`. */
async function encodingOfMark(file: Blob): Promise<string | undefined> {
    const [a, b, c] = new Uint8Array(await file.slice(0, 3).arrayBuffer());
    if (a === 0xef && b === 0xbb && c === 0xbf) return 'utf-8';
    if (a === 0xff && b === 0xfe) return 'utf-16le';
    if (a === 0xfe && b === 0xff) return 'utf-16be';
    return undefined;
}

/** Decodes a file piece by piece. One decoder reads all pieces, so a character may lie across their border. */
export async function* readText(file: Blob, encoding: string, slices: ISliceSizes): AsyncGenerator<ITextPiece> {
    const decoder = new TextDecoder((await encodingOfMark(file)) ?? encoding);
    let start = 0;
    do {
        const end = Math.min(file.size, start + (start === 0 ? slices.first : slices.rest));
        const bytes = await file.slice(start, end).arrayBuffer();
        const last = end === file.size;
        yield { text: decoder.decode(bytes, { stream: !last }), last, done: last ? 1 : end / file.size };
        start = end;
    } while (start < file.size);
}
