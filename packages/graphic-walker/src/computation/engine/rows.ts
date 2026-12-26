import type { IComputationFunction, IRow } from '../../interfaces';
import { fingerprintRows, matchesFingerprint, type IRowsFingerprint } from '../../utils/largeRows';
import type { EngineClient, EngineConnection, IEngineSource } from './client';
import { chunkBuffers, chunkRowsFor, encodeColumn } from './column';

/** Longest stretch of work, in ms, before the page gets a chance to react to the user. */
const WORK_INTERVAL = 30;
const ROWS_PER_CHECK = 4096;

function createPause() {
    let last = Date.now();
    return async () => {
        if (Date.now() - last < WORK_INTERVAL) return;
        await new Promise((resolve) => setTimeout(resolve, 0));
        last = Date.now();
    };
}

/** The keys of all rows, in the order they are first seen. */
async function collectColumns(rows: IRow[], pause: () => Promise<void>): Promise<string[]> {
    const columns = new Set<string>();
    for (let i = 0; i < rows.length; i++) {
        for (const key of Object.keys(rows[i])) columns.add(key);
        if (i % ROWS_PER_CHECK === 0) await pause();
    }
    return [...columns];
}

/** Moves the rows over as columns, one run of rows after the other. The next run is sent only when the worker has stored the one before. */
async function loadRows(connection: EngineConnection, table: string, rows: IRow[]) {
    const pause = createPause();
    const columns = await collectColumns(rows, pause);
    const chunkRows = chunkRowsFor(columns.length);
    let stored: Promise<void> = Promise.resolve();
    for (let chunk = 0; chunk * chunkRows < rows.length; chunk++) {
        const run = rows.slice(chunk * chunkRows, (chunk + 1) * chunkRows);
        const encoded: { name: string; data: ReturnType<typeof encodeColumn> }[] = [];
        for (const name of columns) {
            encoded.push({ name, data: encodeColumn(run.map((row) => row[name])) });
            await pause();
        }
        await stored;
        const transfer = encoded.flatMap(({ data }) => chunkBuffers(data));
        stored = connection.request<'putRows'>({ type: 'putRows', table, chunk, columns: encoded }, { transfer });
        // A failure is reported by the `await` above, which may come only after more work.
        stored.catch(() => {});
    }
    await stored;
    await connection.request<'finishRows'>({ type: 'finishRows', table, columns, rowCount: rows.length, chunkRows });
}

interface IKnownRows {
    source: IEngineSource;
    /** Of the rows as they were loaded last, or as they were first seen. */
    fingerprint: IRowsFingerprint;
}

/** Queries on arrays of rows. An array is moved to the worker by its first query, and again when it has changed since. */
export function createRowsEngine(client: EngineClient): (rows: IRow[]) => IComputationFunction {
    const known = new WeakMap<IRow[], IKnownRows>();
    const collected = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry<IEngineSource>((source) => client.unload(source)) : null;

    const lookUp = (rows: IRow[]): IKnownRows => {
        const entry = known.get(rows);
        if (entry && matchesFingerprint(rows, entry.fingerprint)) return entry;
        if (entry) client.unload(entry.source);
        const added = { source: client.createSource(true), fingerprint: fingerprintRows(rows) };
        known.set(rows, added);
        collected?.register(rows, added.source);
        return added;
    };

    return (rows) => async (payload) => {
        const entry = lookUp(rows);
        const { source } = entry;
        return client.query({
            source,
            table: source.id,
            load: (connection) => {
                // The page may have changed its array since the query was issued, and may change it again while it is loaded.
                entry.fingerprint = fingerprintRows(rows);
                return loadRows(connection, source.id, rows.slice());
            },
            payload,
            // The page holds these rows already, so it may also ask for all of them.
            limits: { maxResultCells: Infinity, maxFallbackCells: Infinity },
        });
    };
}
