import type { IDataQueryPayload, IDataQueryWorkflowStep, IRow } from '../../interfaces';
import { noteEngineActivity, noteEngineQuery } from './activity';
import { valueAt } from './column';
import type { IEngineAnswers, IEngineMessage, IEngineReply, IEngineRequest, IQueryLimits } from './protocol';
import { DataLostError, deleteDatabase, newDatabaseName } from './storage';
import type { IQueryResult } from './types';

const START_TIMEOUT = 10_000;
/** The time to start is counted in steps: however long the page is blocked, and cannot see an answer, that is one step. */
const START_STEPS = 10;
/** After this many failed starts in a row the engine counts as unavailable. */
const MAX_FAILED_STARTS = 3;
const MAX_ROW_TABLES = 4;
/** A source that takes the worker down this many times in a row while it is loaded is not loaded again. */
const MAX_FAILED_LOADS = 2;

/** The worker did not start, for example because the page does not allow workers. */
export class EngineUnavailableError extends Error {
    constructor() {
        super('The data engine could not be started.');
        this.name = 'EngineUnavailableError';
    }
}

/** The dataset of a query was disposed. */
export class DatasetClosedError extends Error {
    constructor() {
        super('This dataset was closed.');
        this.name = 'DatasetClosedError';
    }
}

class EngineStoppedError extends Error {
    constructor() {
        super('The data engine stopped unexpectedly, possibly because the browser ran out of memory. Please try again.');
        this.name = 'EngineStoppedError';
    }
}

type RequestOf<K extends IEngineRequest['type']> = Extract<IEngineRequest, { type: K }>;

interface IPendingRequest {
    resolve(answer: any): void;
    reject(error: Error): void;
    onProgress?(done: number): void;
}

/** One running worker. */
export class EngineConnection {
    private readonly pending = new Map<number, IPendingRequest>();
    private nextId = 1;
    private failure: Error | null = null;

    constructor(
        private readonly worker: Worker,
        readonly databaseName: string,
        onLost: () => void,
    ) {
        worker.onmessage = (event: MessageEvent<IEngineReply>) => this.receive(event.data);
        worker.onerror = worker.onmessageerror = () => onLost();
    }

    request<K extends IEngineRequest['type']>(
        request: RequestOf<K>,
        options: { transfer?: Transferable[]; onProgress?: (done: number) => void } = {},
    ): Promise<IEngineAnswers[K]> {
        return new Promise((resolve, reject) => {
            if (this.failure) throw this.failure;
            const id = this.nextId++;
            this.post({ type: 'request', id, request }, options.transfer);
            this.pending.set(id, { resolve, reject, onProgress: options.onProgress });
        });
    }

    /** Asks the worker to give up what it is doing. The request still gets its answer. */
    abort() {
        for (const id of this.pending.keys()) this.post({ type: 'abort', id });
    }

    release(table: string) {
        if (!this.failure) this.post({ type: 'release', table });
    }

    close(reason: Error) {
        if (this.failure) return;
        this.failure = reason;
        this.terminate();
        for (const { reject } of this.pending.values()) reject(reason);
        this.pending.clear();
    }

    /** Ends the worker, and its data on disk with it. */
    terminate() {
        this.worker.terminate();
        void deleteDatabase(this.databaseName);
    }

    private post(message: IEngineMessage, transfer: Transferable[] = []) {
        this.worker.postMessage(message, transfer);
    }

    private receive(reply: IEngineReply) {
        noteEngineActivity();
        const request = this.pending.get(reply.id);
        if (!request) return;
        if (reply.type === 'progress') {
            if (reply.done !== undefined) request.onProgress?.(reply.done);
            return;
        }
        this.pending.delete(reply.id);
        if (reply.type === 'done') request.resolve(reply.answer);
        else request.reject(reply.dataLost ? new DataLostError() : new Error(reply.message));
    }
}

/** Data that the worker can hold: rows of the page or a file. This side knows how to load it again when the worker lost it. */
export interface IEngineSource {
    /** Name of the table in the worker. The tables of a source with several are named after it. */
    readonly id: string;
    /** The tables that are still wanted. A source without any is closed. */
    readonly tables: Set<string>;
    /** Rows can be loaded again at any time, so only the last few such sources stay in the worker. */
    readonly evictable: boolean;
    holder: EngineConnection | null;
    failedLoads: number;
}

export type ILoadSource = (connection: EngineConnection) => Promise<void>;

interface IJob {
    source: IEngineSource;
    load: ILoadSource;
    run(connection: EngineConnection): Promise<any>;
    table?: string;
    background: boolean;
    cancelled: boolean;
    resolve(value: any): void;
    reject(error: unknown): void;
}

export interface IEngineQuery {
    source: IEngineSource;
    table: string;
    load: ILoadSource;
    payload: IDataQueryPayload;
    limits: IQueryLimits;
}

export interface IEngineClientOptions {
    /** Throws where workers are not available. */
    createWorker(): Worker;
    startTimeout?: number;
    /** Bytes the worker may keep in memory. */
    budget?: number;
}

/** Owns the worker: starts it when it is first needed, gives it one job at a time, and starts a new one after a crash. */
export class EngineClient {
    private connection: Promise<EngineConnection> | null = null;
    private live: EngineConnection | null = null;
    private hasStarted = false;
    private failedStarts = 0;
    private readonly queue: IJob[] = [];
    private running: IJob | null = null;
    /** Queries that wait or run, so that equal ones are computed once. */
    private readonly shared = new Map<string, { job: IJob; result: Promise<IQueryResult> }>();
    /** Loaded sources that may be dropped, least recently used first. */
    private readonly evictable = new Set<IEngineSource>();
    private nextTable = 1;
    private watchesPage = false;

    constructor(private readonly options: IEngineClientOptions) {}

    createSource(evictable: boolean): IEngineSource {
        const id = `t${this.nextTable++}`;
        return { id, tables: new Set([id]), evictable, holder: null, failedLoads: 0 };
    }

    /** Loads a source ahead of any query. */
    open(source: IEngineSource, load: ILoadSource, signal?: AbortSignal): Promise<void> {
        return new Promise((resolve, reject) => {
            const job: IJob = { source, load, run: async () => {}, background: false, cancelled: false, resolve, reject };
            const onAbort = () => {
                source.tables.clear();
                this.cancel(job, signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
            };
            if (signal?.aborted) return onAbort();
            signal?.addEventListener('abort', onAbort);
            job.resolve = () => (signal?.removeEventListener('abort', onAbort), resolve());
            job.reject = (error) => (signal?.removeEventListener('abort', onAbort), reject(error));
            this.enqueue(job);
        });
    }

    query(query: IEngineQuery): Promise<IRow[]> {
        const rows = this.compute(query).then(toRows);
        noteEngineQuery(rows);
        return rows;
    }

    private compute({ source, table, load, payload, limits }: IEngineQuery): Promise<IQueryResult> {
        const background = payload.tag === 'profiling';
        const plain = plainPayload(payload);
        const key = isJson(plain) ? `${table} ${JSON.stringify(limits)} ${JSON.stringify(plain)}` : null;
        const known = key !== null && this.shared.get(key);
        if (known) {
            known.job.background &&= background;
            return known.result;
        }
        let job!: IJob;
        const result = new Promise<IQueryResult>((resolve, reject) => {
            const run = (connection: EngineConnection) => connection.request<'query'>({ type: 'query', table, payload: plain, limits });
            job = { source, load, run, table, background, cancelled: false, resolve, reject };
        });
        if (key !== null) {
            const forget = () => this.shared.delete(key);
            this.shared.set(key, { job, result });
            result.then(forget, forget);
        }
        this.enqueue(job);
        return result;
    }

    /** Frees a table for good and fails the queries that still wait for it. */
    closeTable(source: IEngineSource, table: string) {
        if (!source.tables.delete(table)) return;
        const closed = new DatasetClosedError();
        for (const job of [...this.queue, this.running]) {
            if (job?.table === table) this.cancel(job, closed);
        }
        source.holder?.release(table);
    }

    /** Frees the worker's copy. It is loaded again when it is needed. */
    unload(source: IEngineSource) {
        if (this.running?.source === source) return;
        source.holder?.release(source.id);
        source.holder = null;
        this.evictable.delete(source);
    }

    private enqueue(job: IJob) {
        this.queue.push(job);
        void this.work();
    }

    private cancel(job: IJob, reason: unknown) {
        job.cancelled = true;
        const position = this.queue.indexOf(job);
        if (position >= 0) this.queue.splice(position, 1);
        else if (job === this.running) this.live?.abort();
        job.reject(reason);
    }

    private async work() {
        if (this.running) return;
        while (this.queue.length > 0) {
            const next = Math.max(
                0,
                this.queue.findIndex((job) => !job.background),
            );
            const job = (this.running = this.queue.splice(next, 1)[0]);
            try {
                job.resolve(await this.execute(job));
            } catch (error) {
                job.reject(error);
            }
            this.running = null;
        }
    }

    private async execute(job: IJob): Promise<unknown> {
        const { source } = job;
        for (let retried = false; ; retried = true) {
            const connection = await this.connect();
            if (job.cancelled) return;
            await this.ensureLoaded(job, connection);
            if (job.cancelled) return;
            try {
                return await job.run(connection);
            } catch (error) {
                if (!(error instanceof DataLostError) || retried) throw error;
                connection.release(source.id);
                source.holder = null;
            }
        }
    }

    private async ensureLoaded({ source, load }: IJob, connection: EngineConnection) {
        if (source.holder !== connection) {
            if (source.failedLoads >= MAX_FAILED_LOADS) throw new EngineStoppedError();
            if (source.evictable) this.makeRoom();
            try {
                await load(connection);
            } catch (error) {
                if (error instanceof EngineStoppedError) source.failedLoads++;
                else connection.release(source.id);
                throw error;
            }
            source.failedLoads = 0;
            if (source.tables.size === 0) return connection.release(source.id);
            source.holder = connection;
        }
        if (source.evictable) {
            this.evictable.delete(source);
            this.evictable.add(source);
        }
    }

    private makeRoom() {
        for (const source of this.evictable) {
            if (this.evictable.size < MAX_ROW_TABLES) break;
            this.unload(source);
        }
    }

    private connect(): Promise<EngineConnection> {
        if (this.failedStarts >= MAX_FAILED_STARTS) return Promise.reject(new EngineUnavailableError());
        this.connection ??= this.start().catch((error) => {
            this.connection = null;
            // The next query tries again, but those that waited already do not wait for that as well.
            this.queue.splice(0).forEach((job) => job.reject(error));
            throw error;
        });
        return this.connection;
    }

    private async start(): Promise<EngineConnection> {
        const { createWorker, startTimeout = START_TIMEOUT, budget } = this.options;
        const databaseName = newDatabaseName();
        let connection: EngineConnection | undefined;
        let timer: ReturnType<typeof setInterval> | undefined;
        let stepsLeft = START_STEPS;
        const lose = () => connection && this.lose(connection);
        try {
            connection = new EngineConnection(createWorker(), databaseName, lose);
            timer = setInterval(() => --stepsLeft === 0 && lose(), startTimeout / START_STEPS);
            await connection.request<'start'>({ type: 'start', databaseName, budget });
            this.live = connection;
            this.hasStarted = true;
            this.failedStarts = 0;
            this.watchPage();
            return connection;
        } catch {
            const error = new EngineUnavailableError();
            connection?.close(error);
            // A worker that fails at once has no better chance the next time, unless one could run here before.
            const mayStartLater = stepsLeft === 0 || this.hasStarted;
            this.failedStarts = mayStartLater ? this.failedStarts + 1 : MAX_FAILED_STARTS;
            throw error;
        } finally {
            clearInterval(timer);
        }
    }

    /** The worker died and everything in it is gone. Nothing is repeated here: the next query starts a new worker and loads its data again. */
    private lose(connection: EngineConnection) {
        const stopped = new EngineStoppedError();
        connection.close(stopped);
        if (this.live !== connection) return;
        this.live = null;
        this.connection = null;
        this.evictable.clear();
        this.queue.splice(0).forEach((job) => job.reject(stopped));
    }

    /** A page that is closed for good takes its data on disk along, as far as the browser still allows it. */
    private watchPage() {
        if (this.watchesPage || typeof window === 'undefined') return;
        this.watchesPage = true;
        window.addEventListener('pagehide', (event) => {
            if (!event.persisted) this.live?.terminate();
        });
    }
}

/** Only what a query consists of: filters of the store may carry more, which need not be cloneable. */
function plainPayload({ workflow, offset, limit }: IDataQueryPayload): IDataQueryPayload {
    const plainStep = (step: IDataQueryWorkflowStep): IDataQueryWorkflowStep =>
        step.type === 'filter' ? { type: 'filter', filters: step.filters.map(({ fid, rule }) => ({ fid, rule })) } : step;
    return { workflow: workflow.map(plainStep), offset, limit };
}

/** Whether JSON keeps the value as it is. Others, such as NaN, dates and sets, would look like values that mean something else in a filter. */
function isJson(value: unknown): boolean {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (Array.isArray(value)) return value.every(isJson);
    if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
    return Object.values(value!).every((item) => item === undefined || isJson(item));
}

function toRows({ rowCount, columns }: IQueryResult): IRow[] {
    const rows: IRow[] = new Array(rowCount);
    for (let i = 0; i < rowCount; i++) {
        const row: IRow = {};
        for (const { name, data } of columns) row[name] = valueAt(data, i);
        rows[i] = row;
    }
    return rows;
}
