import { chunkBytes, type IColumnChunk } from './column';

const DATABASE_PREFIX = 'graphic-walker-spill-';
const STORE = 'chunks';
const DEFAULT_BUDGET = 256 * 1024 * 1024;
/** The browser copies what is written, so one write must stay small next to the budget. */
const MAX_WRITE_BYTES = 32 * 1024 * 1024;
/** Without Web Locks nobody can tell whether the page that made a database is still open, so only old ones are deleted. */
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;

/** The browser features the storage needs. Each may be missing. */
export interface IStorageEnvironment {
    indexedDB?: IDBFactory;
    locks?: LockManager;
}

/** Stored chunks could not be read back, for example because the user cleared the data of the site. */
export class DataLostError extends Error {
    constructor() {
        super('The stored data is gone. Please load the file again.');
        this.name = 'DataLostError';
    }
}

/** Sandboxed frames throw when these properties are read. */
function readSafely<T>(read: () => T): T | undefined {
    try {
        return read();
    } catch {
        return undefined;
    }
}

function browserEnvironment(): IStorageEnvironment {
    return {
        indexedDB: readSafely(() => globalThis.indexedDB),
        locks: readSafely(() => globalThis.navigator?.locks),
    };
}

/** The creation time is part of the name, see `isAbandoned`. */
export function newDatabaseName(): string {
    return `${DATABASE_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function isAbandoned(name: string): boolean {
    const createdAt = Number(name.slice(DATABASE_PREFIX.length).split('-')[0]);
    return Date.now() - createdAt > MAX_AGE;
}

/** Best effort: never throws. */
export function deleteDatabase(name: string, factory = browserEnvironment().indexedDB): Promise<void> {
    return new Promise((resolve) => {
        const request = readSafely(() => factory?.deleteDatabase(name));
        if (!request) return resolve();
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
    });
}

/** Deletes the databases of pages that are gone. A page holds a lock with the name of its database for as long as it lives. */
export async function sweepOrphanedStorage(environment = browserEnvironment()): Promise<void> {
    const { indexedDB, locks } = environment;
    try {
        const names = ((await indexedDB?.databases?.()) ?? []).flatMap(({ name }) => (name?.startsWith(DATABASE_PREFIX) ? [name] : []));
        for (const name of names) {
            if (locks) {
                await locks.request(name, { ifAvailable: true }, (lock) => (lock ? deleteDatabase(name, indexedDB) : undefined));
            } else if (isAbandoned(name)) {
                await deleteDatabase(name, indexedDB);
            }
        }
    } catch {
        // Whatever is left is tried again by the next page.
    }
}

/** Resolves with a function that gives the lock back. */
function takeLock(locks: LockManager, name: string): Promise<() => void> {
    return new Promise((resolve, reject) => {
        locks.request(name, () => new Promise<void>((release) => resolve(release))).catch(reject);
    });
}

function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = factory.open(name, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

/** Chunks on disk, by number. */
class SpillDatabase {
    private constructor(
        private readonly factory: IDBFactory,
        private readonly database: IDBDatabase,
        private readonly releaseLock: () => void,
        private readonly onLost: () => void,
    ) {
        database.onclose = onLost;
    }

    /** `onLost` is called when the browser has closed the database, for example because the user cleared the data of the site. */
    static async open(name: string, { indexedDB, locks }: IStorageEnvironment, onLost: () => void): Promise<SpillDatabase> {
        if (!indexedDB) throw new Error('IndexedDB is not available');
        // The lock comes first: another page would delete a database whose lock is free.
        const releaseLock = locks ? await takeLock(locks, name) : () => {};
        try {
            return new SpillDatabase(indexedDB, await openDatabase(indexedDB, name), releaseLock, onLost);
        } catch (error) {
            releaseLock();
            throw error;
        }
    }

    private begin(mode: IDBTransactionMode): IDBTransaction {
        try {
            return this.database.transaction(STORE, mode, { durability: 'relaxed' });
        } catch (error) {
            this.onLost();
            throw error;
        }
    }

    /** Settles when the data is really stored: a full disk shows only when the transaction ends, not in the single requests. */
    private change(run: (store: IDBObjectStore) => void): Promise<void> {
        return new Promise((resolve, reject) => {
            const transaction = this.begin('readwrite');
            transaction.oncomplete = () => resolve();
            transaction.onabort = () => reject(transaction.error);
            run(transaction.objectStore(STORE));
        });
    }

    write(entries: { id: number; data: IColumnChunk }[]): Promise<void> {
        return this.change((store) => entries.forEach(({ id, data }) => store.put(data, id)));
    }

    remove(ids: number[]): Promise<void> {
        return this.change((store) => ids.forEach((id) => store.delete(id)));
    }

    read(id: number): Promise<IColumnChunk | undefined> {
        return new Promise((resolve, reject) => {
            const request = this.begin('readonly').objectStore(STORE).get(id);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    async destroy(): Promise<void> {
        this.database.close();
        await deleteDatabase(this.database.name, this.factory);
        this.releaseLock();
    }
}

interface IEntry {
    id: number;
    bytes: number;
    /** `null` while the chunk is only on disk. */
    data: IColumnChunk | null;
    stored: boolean;
    released: boolean;
    reading?: Promise<IColumnChunk>;
}

export interface IStorageOptions {
    databaseName: string;
    /** Bytes that all tables together may take in memory. */
    budget?: number;
    environment?: IStorageEnvironment;
}

/**
 * The chunks of all tables. Past the memory budget the least recently used ones are written to IndexedDB, once each, and dropped.
 * Where that is not possible everything stays in memory.
 */
export class ChunkStorage {
    private readonly databaseName: string;
    private readonly budget: number;
    private readonly environment: IStorageEnvironment;
    private readonly tables = new Map<string, Map<string, IEntry>>();
    /** Entries with data in memory, least recently used first. */
    private readonly resident = new Set<IEntry>();
    private residentBytes = 0;
    private nextId = 1;
    private database: Promise<SpillDatabase> | null = null;
    /** Bytes in memory past which chunks are written: the budget, or more after a write has failed. */
    private limit: number;
    private spilling = false;
    private waiting: (() => void)[] = [];

    constructor(options: IStorageOptions) {
        this.databaseName = options.databaseName;
        this.budget = options.budget ?? DEFAULT_BUDGET;
        this.limit = this.budget;
        this.environment = options.environment ?? browserEnvironment();
    }

    get bytesInMemory(): number {
        return this.residentBytes;
    }

    /** Settles once memory is within the budget again. */
    async put(table: string, column: string, chunk: number, data: IColumnChunk): Promise<void> {
        let entries = this.tables.get(table);
        if (!entries) this.tables.set(table, (entries = new Map()));
        const key = entryKey(column, chunk);
        const replaced = entries.get(key);
        const entry: IEntry = { id: this.nextId++, bytes: chunkBytes(data), data: null, stored: false, released: false };
        entries.set(key, entry);
        if (replaced) this.discard([replaced]);
        this.keep(entry, data);
        this.shrink();
        if (this.isFull()) await new Promise<void>((resolve) => this.waiting.push(resolve));
    }

    async get(table: string, column: string, chunk: number): Promise<IColumnChunk> {
        const entry = this.tables.get(table)?.get(entryKey(column, chunk));
        if (!entry) throw new DataLostError();
        if (entry.data) {
            this.resident.delete(entry);
            this.resident.add(entry);
            return entry.data;
        }
        entry.reading ??= this.readBack(entry).finally(() => (entry.reading = undefined));
        return entry.reading;
    }

    /** Frees a table. The database goes away with the last one. */
    release(table: string): void {
        const entries = this.tables.get(table);
        if (!entries) return;
        this.tables.delete(table);
        // There may be room on the disk again.
        this.limit = this.budget;
        this.discard([...entries.values()]);
        if (this.tables.size === 0) this.dropDatabase();
    }

    private isFull(): boolean {
        return this.residentBytes > this.limit;
    }

    private keep(entry: IEntry, data: IColumnChunk) {
        entry.data = data;
        this.resident.add(entry);
        this.residentBytes += entry.bytes;
    }

    private drop(entry: IEntry) {
        if (!this.resident.delete(entry)) return;
        entry.data = null;
        this.residentBytes -= entry.bytes;
    }

    private discard(entries: IEntry[]) {
        for (const entry of entries) {
            entry.released = true;
            this.drop(entry);
        }
        this.removeStored(entries);
        this.shrink();
    }

    private removeStored(entries: IEntry[]) {
        const ids = entries.filter((entry) => entry.stored).map((entry) => entry.id);
        // What cannot be removed goes with the whole database.
        if (ids.length > 0) this.database?.then((database) => database.remove(ids)).catch(() => {});
    }

    private async readBack(entry: IEntry): Promise<IColumnChunk> {
        const data = await this.database?.then((database) => database.read(entry.id)).catch(() => undefined);
        if (!data) throw new DataLostError();
        if (!entry.released) {
            this.keep(entry, data);
            this.shrink();
        }
        return data;
    }

    /** Brings memory back within the budget: drops what is on disk already, then starts writing the rest. */
    private shrink() {
        for (const entry of this.resident) {
            if (this.residentBytes <= this.budget) break;
            if (entry.stored) this.drop(entry);
        }
        if (this.isFull()) {
            if (!this.spilling) void this.spill();
            return;
        }
        this.waiting.splice(0).forEach((resolve) => resolve());
    }

    private async spill() {
        this.spilling = true;
        const database = (this.database ??= this.openDatabase());
        try {
            const target = await database;
            const entries = this.oldestUnsaved();
            await target.write(entries.map((entry) => ({ id: entry.id, data: entry.data! })));
            // Otherwise the database was given up in the meantime, together with what has just been written.
            if (this.database === database) {
                entries.forEach((entry) => (entry.stored = true));
                this.removeStored(entries.filter((entry) => entry.released));
            }
            this.limit = this.budget;
        } catch {
            // Most likely the disk is full. That may change, so there is another try when a table is released or memory has grown further.
            this.limit = this.residentBytes + this.budget;
        }
        this.spilling = false;
        this.shrink();
    }

    /** A bit more than needed, so that not every new chunk starts a write of its own. */
    private oldestUnsaved(): IEntry[] {
        const wanted = Math.min(MAX_WRITE_BYTES, this.residentBytes - this.budget * 0.875);
        const entries: IEntry[] = [];
        let bytes = 0;
        for (const entry of this.resident) {
            if (bytes >= wanted) break;
            if (entry.stored) continue;
            entries.push(entry);
            bytes += entry.bytes;
        }
        return entries;
    }

    private openDatabase(): Promise<SpillDatabase> {
        const onLost = () => {
            if (this.database !== database) return;
            this.dropDatabase();
            // What is still in memory has to be written again.
            this.resident.forEach((entry) => (entry.stored = false));
        };
        const database = SpillDatabase.open(this.databaseName, this.environment, onLost);
        database.catch(onLost);
        return database;
    }

    private dropDatabase() {
        this.database?.then((database) => database.destroy()).catch(() => {});
        this.database = null;
    }
}

function entryKey(column: string, chunk: number): string {
    return `${chunk}/${column}`;
}
