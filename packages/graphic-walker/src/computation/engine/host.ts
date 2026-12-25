import { chunkBuffers } from './column';
import { ingestCsv, ingestJson, readGWFile } from './ingest';
import { gwTableName, type IEngineAnswers, type IEngineMessage, type IEngineReply, type IEngineRequest } from './protocol';
import { runQuery } from './query';
import { ChunkStorage, DataLostError, sweepOrphanedStorage, type IStorageOptions } from './storage';
import type { IChunkSink, IChunkSource, IIngestedTable, IQueryResult } from './types';

const PROGRESS_INTERVAL = 200;
/** A query on data in memory never leaves the microtask queue, so without a pause now and then no message could reach it. */
const PAUSE_INTERVAL = 100;

export type IPostReply = (reply: IEngineReply, transfer: Transferable[]) => void;

/** State of the request that is being worked on. */
class Task {
    aborted = false;
    /** Share of a file read so far. */
    private done?: number;
    /** Buffers that belong to the storage and must not be moved away with a result. */
    readonly borrowed = new WeakSet<ArrayBuffer>();
    private lastProgress = 0;
    private lastPause = Date.now();

    constructor(
        readonly id: number,
        private readonly post: IPostReply,
    ) {}

    checkAborted() {
        if (this.aborted) throw new Error('The request was cancelled.');
    }

    progress(done = this.done) {
        this.done = done;
        const now = Date.now();
        if (now - this.lastProgress < PROGRESS_INTERVAL) return;
        this.lastProgress = now;
        this.post({ type: 'progress', id: this.id, done }, []);
    }

    async breathe() {
        if (Date.now() - this.lastPause >= PAUSE_INTERVAL) {
            await new Promise((resolve) => setTimeout(resolve, 0));
            this.lastPause = Date.now();
        }
        this.checkAborted();
    }
}

/** The worker side of the engine, apart from the worker itself: returns the function that takes the messages. */
export function createEngineHost(post: IPostReply, storageOptions?: Partial<IStorageOptions>) {
    let storage: ChunkStorage;
    let task: Task;
    // The query core remembers things per source, so each table keeps the same one.
    const sources = new Map<string, IChunkSource>();

    const release = (table: string) => {
        const names = [...sources.keys()].filter((name) => name.startsWith(gwTableName(table, '')));
        for (const name of [table, ...names]) {
            sources.delete(name);
            storage.release(name);
        }
    };

    const addSource = (table: string, { columns, rowCount, chunkRows }: Omit<IIngestedTable, 'meta' | 'notices' | 'textLength'>) => {
        sources.set(table, {
            columns,
            rowCount,
            chunkRows,
            async read(column, chunk) {
                await task.breathe();
                task.progress();
                const data = await storage.get(table, column, chunk);
                chunkBuffers(data).forEach((buffer) => task.borrowed.add(buffer));
                return data;
            },
        });
    };

    const sinkOf = (table: string): IChunkSink => ({
        async put(column, chunk, data) {
            await task.breathe();
            task.progress();
            await storage.put(table, column, chunk, data);
        },
        async get(column, chunk) {
            await task.breathe();
            return storage.get(table, column, chunk);
        },
        clear: () => storage.release(table),
        progress: (done) => task.progress(done),
        checkAborted: () => task.checkAborted(),
    });

    const openFile = async ({ table, file, format, encoding, choices }: Extract<IEngineRequest, { type: 'openFile' }>): Promise<IIngestedTable> => {
        try {
            const sink = sinkOf(table);
            const ingested = await (format === 'csv' ? ingestCsv(file, { encoding, choices }, sink) : ingestJson(file, sink, undefined, choices));
            task.checkAborted();
            addSource(table, ingested);
            return ingested;
        } catch (error) {
            release(table);
            throw error;
        }
    };

    const openGWFile = async ({ table, file }: Extract<IEngineRequest, { type: 'openGWFile' }>): Promise<IEngineAnswers['openGWFile']> => {
        const names = new Set<string>();
        try {
            const { info, tables } = await readGWFile(file, (index) => {
                const name = gwTableName(table, index);
                names.add(name);
                return sinkOf(name);
            });
            task.checkAborted();
            const ingested = tables.map((item) => item ?? { columns: [], rowCount: 0, chunkRows: 1, textLength: 0, meta: [] });
            ingested.forEach((item, index) => addSource(gwTableName(table, index), item));
            return { info, tables: ingested };
        } catch (error) {
            names.forEach(release);
            throw error;
        }
    };

    const query = ({ table, payload, limits }: Extract<IEngineRequest, { type: 'query' }>): Promise<IQueryResult> => {
        const source = sources.get(table);
        if (!source) throw new DataLostError();
        return runQuery(source, payload, { ...limits, onProgress: () => task.progress() });
    };

    const handle = async (request: IEngineRequest): Promise<IEngineAnswers[keyof IEngineAnswers]> => {
        switch (request.type) {
            case 'start':
                storage = new ChunkStorage({ databaseName: request.databaseName, budget: request.budget, ...storageOptions });
                void sweepOrphanedStorage(storageOptions?.environment);
                return;
            case 'putRows':
                await Promise.all(request.columns.map(({ name, data }) => storage.put(request.table, name, request.chunk, data)));
                return;
            case 'finishRows':
                return addSource(request.table, request);
            case 'openFile':
                return openFile(request);
            case 'openGWFile':
                return openGWFile(request);
            case 'query':
                return query(request);
        }
    };

    const answer = async (id: number, request: IEngineRequest) => {
        const current = (task = new Task(id, post));
        try {
            const result = await handle(request);
            const buffers = request.type === 'query' ? (result as IQueryResult).columns.flatMap(({ data }) => chunkBuffers(data)) : [];
            post(
                { type: 'done', id, answer: result },
                [...new Set(buffers)].filter((buffer) => !current.borrowed.has(buffer)),
            );
        } catch (error) {
            post({ type: 'failed', id, message: error instanceof Error ? error.message : String(error), dataLost: error instanceof DataLostError }, []);
        }
    };

    return (message: IEngineMessage): void => {
        switch (message.type) {
            case 'request':
                void answer(message.id, message.request);
                break;
            case 'abort':
                if (task?.id === message.id) task.aborted = true;
                break;
            case 'release':
                release(message.table);
                break;
        }
    };
}
