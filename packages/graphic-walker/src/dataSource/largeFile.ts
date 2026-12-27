import { EngineUnavailableError } from '../computation/engine/client';

/** From this size on a file is read into columns instead of an array of rows, provided that the data source provider can take it. */
export const LARGE_FILE_SIZE = 8 * 1024 * 1024;

/** Opens a file with the columnar engine. Gives null if the engine cannot run in this page, so that the caller can read rows instead. */
export async function openInColumns<T>(open: () => Promise<T>): Promise<T | null> {
    try {
        return await open();
    } catch (error) {
        if (error instanceof EngineUnavailableError) return null;
        throw error;
    }
}
