import type { IStorageEnvironment } from '../src/computation/engine/storage';

const soon = (run: () => void) => void setImmediate(run);

/** The few parts of IndexedDB the engine uses. Values are cloned on the way in and out, and transactions end after their requests. */
export class FakeIndexedDB {
    readonly databasesByName = new Map<string, Map<number, any>>();
    /** Makes every transaction that writes fail at its end, as a full disk does. */
    isFull = false;
    writes = 0;
    reads = 0;
    /** Rounds of the event loop that a deletion takes. */
    deletionDelay = 1;
    private readonly connections = new Set<{ close(): void; onclose?: () => void }>();

    open(name: string) {
        const request: any = {};
        soon(() => {
            const isNew = !this.databasesByName.has(name);
            if (isNew) this.databasesByName.set(name, new Map());
            request.result = this.connection(name);
            if (isNew) request.onupgradeneeded?.();
            request.onsuccess?.();
        });
        return request;
    }

    deleteDatabase(name: string) {
        const request: any = {};
        let left = this.deletionDelay;
        const step = () => {
            if (--left > 0) return soon(step);
            this.databasesByName.delete(name);
            request.onsuccess?.();
        };
        soon(step);
        return request;
    }

    /** What the browser does when the user clears the data of the site. The event may come late or never. */
    clearSiteData({ tellsConnections = true } = {}) {
        this.databasesByName.clear();
        for (const connection of this.connections) {
            connection.close();
            if (tellsConnections) connection.onclose?.();
        }
    }

    async databases() {
        return [...this.databasesByName.keys()].map((name) => ({ name, version: 1 }));
    }

    private connection(name: string) {
        let closed = false;
        const values = this.databasesByName.get(name)!;
        const connection = {
            name,
            createObjectStore: () => ({}),
            close: () => {
                closed = true;
                this.connections.delete(connection);
            },
            transaction: (_store: string, mode: string) => {
                if (closed) throw new Error('InvalidStateError');
                const changes: (() => void)[] = [];
                const transaction: any = { error: null };
                transaction.objectStore = () => ({
                    put: (value: any, key: number) => {
                        const copy = structuredClone(value);
                        this.writes++;
                        changes.push(() => values.set(key, copy));
                    },
                    delete: (key: number) => changes.push(() => values.delete(key)),
                    get: (key: number) => {
                        const request: any = {};
                        this.reads++;
                        soon(() => {
                            request.result = structuredClone(values.get(key));
                            request.onsuccess?.();
                        });
                        return request;
                    },
                });
                soon(() => {
                    if (mode === 'readwrite' && this.isFull) {
                        transaction.error = new Error('QuotaExceededError');
                        transaction.onabort?.();
                        return;
                    }
                    changes.forEach((change) => change());
                    transaction.oncomplete?.();
                });
                return transaction;
            },
        };
        this.connections.add(connection);
        return connection;
    }
}

export class FakeLocks {
    readonly held = new Set<string>();

    async request(name: string, optionsOrRun: any, maybeRun?: any) {
        const run = maybeRun ?? optionsOrRun;
        const { ifAvailable = false } = maybeRun ? optionsOrRun : {};
        while (this.held.has(name)) {
            if (ifAvailable) return run(null);
            await new Promise((resolve) => setImmediate(resolve));
        }
        this.held.add(name);
        try {
            return await run({ name });
        } finally {
            this.held.delete(name);
        }
    }
}

export function fakeEnvironment(indexedDB = new FakeIndexedDB(), locks?: FakeLocks): IStorageEnvironment {
    return { indexedDB: indexedDB as unknown as IDBFactory, locks: locks as unknown as LockManager | undefined };
}
