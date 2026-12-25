import { FakeIndexedDB, FakeLocks, fakeEnvironment } from '../../../tests/fakeIndexedDB';
import { decodeColumn, encodeColumn, valueAt, type IColumnChunk } from './column';
import { ChunkStorage, newDatabaseName, sweepOrphanedStorage } from './storage';

const ROWS = 1000;
/** 8000 bytes. */
const numbers = (first: number) => encodeColumn(Array.from({ length: ROWS }, (_, i) => first + i));
const firstOf = (chunk: IColumnChunk) => valueAt(chunk, 0);
const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

function setup({ budget = 20_000, indexedDB = new FakeIndexedDB(), locks }: { budget?: number; indexedDB?: FakeIndexedDB; locks?: FakeLocks } = {}) {
    const databaseName = newDatabaseName();
    return { indexedDB, locks, databaseName, storage: new ChunkStorage({ databaseName, budget, environment: fakeEnvironment(indexedDB, locks) }) };
}

describe('ChunkStorage', () => {
    test('keeps everything in memory below the budget', async () => {
        const { storage, indexedDB } = setup();
        await storage.put('t', 'a', 0, numbers(0));
        await storage.put('t', 'a', 1, numbers(1));
        expect(storage.bytesInMemory).toBe(16_000);
        expect(indexedDB.databasesByName.size).toBe(0);
    });

    test('a write past the budget waits until memory is within it again, and every chunk reads back', async () => {
        const { storage, indexedDB } = setup();
        for (let i = 0; i < 20; i++) {
            await storage.put('t', 'a', i, numbers(i));
            expect(storage.bytesInMemory).toBeLessThanOrEqual(20_000);
        }
        for (let round = 0; round < 2; round++) {
            for (let i = 0; i < 20; i++) {
                expect(decodeColumn(await storage.get('t', 'a', i))).toEqual(decodeColumn(numbers(i)));
                expect(storage.bytesInMemory).toBeLessThanOrEqual(20_000);
            }
        }
        await settle();
        expect(indexedDB.writes).toBeLessThanOrEqual(20);
    });

    test('drops the least recently used chunk first', async () => {
        const { storage, indexedDB } = setup();
        await storage.put('t', 'a', 0, numbers(0));
        await storage.put('t', 'a', 1, numbers(1));
        await storage.get('t', 'a', 0);
        await storage.put('t', 'a', 2, numbers(2));
        await storage.get('t', 'a', 0);
        expect(indexedDB.reads).toBe(0);
        await storage.get('t', 'a', 1);
        expect(indexedDB.reads).toBe(1);
    });

    test('reads a chunk from disk once for several readers', async () => {
        const { storage, indexedDB } = setup({ budget: 0 });
        await storage.put('t', 'a', 0, numbers(7));
        const chunks = await Promise.all([storage.get('t', 'a', 0), storage.get('t', 'a', 0)]);
        expect(chunks.map(firstOf)).toEqual([7, 7]);
        expect(indexedDB.reads).toBe(1);
    });

    test('a replaced chunk never comes back, wherever the old one was', async () => {
        const { storage, indexedDB, databaseName } = setup({ budget: 0 });
        await storage.put('t', 'a', 0, numbers(1));
        const first = storage.put('t', 'a', 0, numbers(2));
        const second = storage.put('t', 'a', 0, numbers(3));
        await Promise.all([first, second]);
        expect(firstOf(await storage.get('t', 'a', 0))).toBe(3);
        await settle();
        expect(indexedDB.databasesByName.get(databaseName)!.size).toBe(1);
    });

    test('a full disk leaves everything in memory', async () => {
        const { storage, indexedDB } = setup();
        for (let i = 0; i < 3; i++) await storage.put('t', 'a', i, numbers(i));
        indexedDB.isFull = true;
        for (let i = 3; i < 10; i++) await storage.put('t', 'a', i, numbers(i));
        for (let i = 0; i < 10; i++) expect(firstOf(await storage.get('t', 'a', i))).toBe(i);
        expect(storage.bytesInMemory).toBeGreaterThan(20_000);
    });

    test('writes again once memory has grown further or a table was released', async () => {
        const { storage, indexedDB } = setup();
        await storage.put('small', 'a', 0, numbers(0));
        indexedDB.isFull = true;
        for (let i = 0; i < 4; i++) await storage.put('t', 'a', i, numbers(i));
        indexedDB.isFull = false;
        expect(storage.bytesInMemory).toBeGreaterThan(20_000);
        for (let i = 4; i < 7; i++) await storage.put('t', 'a', i, numbers(i));
        expect(storage.bytesInMemory).toBeLessThanOrEqual(20_000);
        for (let i = 0; i < 7; i++) expect(firstOf(await storage.get('t', 'a', i))).toBe(i);

        indexedDB.isFull = true;
        for (let i = 7; i < 10; i++) await storage.put('t', 'a', i, numbers(i));
        storage.release('t');
        indexedDB.isFull = false;
        for (let i = 0; i < 4; i++) {
            await storage.put('u', 'a', i, numbers(i));
            expect(storage.bytesInMemory).toBeLessThanOrEqual(20_000);
        }
    });

    test.each([true, false])('opens a new database when the browser has closed the old one (told: %s)', async (tellsConnections) => {
        const { storage, indexedDB } = setup({ locks: new FakeLocks() });
        for (let i = 0; i < 2; i++) await storage.put('t', 'a', i, numbers(i));
        for (let i = 0; i < 2; i++) await storage.put('other', 'a', i, numbers(i));
        storage.release('other');
        // From now on this one is on disk and in memory, the other one only on disk.
        await storage.get('t', 'a', 0);
        indexedDB.clearSiteData({ tellsConnections });
        await expect(storage.get('t', 'a', 1)).rejects.toThrow('The stored data is gone.');
        expect(firstOf(await storage.get('t', 'a', 0))).toBe(0);
        for (let i = 0; i < 8; i++) {
            await storage.put('u', 'a', i, numbers(i));
            expect(storage.bytesInMemory).toBeLessThanOrEqual(20_000);
        }
        for (let i = 0; i < 8; i++) expect(firstOf(await storage.get('u', 'a', i))).toBe(i);
        expect(firstOf(await storage.get('t', 'a', 0))).toBe(0);
    });

    test.each<[string, any]>([
        ['is missing', undefined],
        [
            'throws',
            {
                open: () => {
                    throw new Error('SecurityError');
                },
            },
        ],
    ])('works in memory where IndexedDB %s', async (_, indexedDB) => {
        const storage = new ChunkStorage({ databaseName: 'x', budget: 0, environment: { indexedDB } });
        for (let i = 0; i < 3; i++) await storage.put('t', 'a', i, numbers(i));
        expect(firstOf(await storage.get('t', 'a', 1))).toBe(1);
    });

    test('says so when stored data is gone', async () => {
        const { storage, indexedDB, databaseName } = setup({ budget: 0 });
        await storage.put('t', 'a', 0, numbers(0));
        indexedDB.databasesByName.get(databaseName)!.clear();
        await expect(storage.get('t', 'a', 0)).rejects.toThrow('The stored data is gone. Please load the file again.');
    });

    test('releasing one table frees its chunks, releasing the last one deletes the database', async () => {
        const locks = new FakeLocks();
        const { storage, indexedDB, databaseName } = setup({ budget: 0, locks });
        await storage.put('t', 'a', 0, numbers(0));
        await storage.put('u', 'a', 0, numbers(1));
        expect(locks.held.has(databaseName)).toBe(true);
        storage.release('t');
        await settle();
        expect(indexedDB.databasesByName.get(databaseName)!.size).toBe(1);
        await expect(storage.get('t', 'a', 0)).rejects.toThrow();
        storage.release('u');
        await settle();
        expect(indexedDB.databasesByName.size).toBe(0);
        expect(locks.held.size).toBe(0);
        await storage.put('v', 'a', 0, numbers(5));
        expect(firstOf(await storage.get('v', 'a', 0))).toBe(5);
    });

    test('releasing a table while it is written leaves nothing behind', async () => {
        const { storage, indexedDB, databaseName } = setup({ budget: 0 });
        await storage.put('u', 'a', 0, numbers(1));
        const written = storage.put('t', 'a', 0, numbers(0));
        storage.release('t');
        await written;
        await settle();
        expect(storage.bytesInMemory).toBe(0);
        expect(indexedDB.databasesByName.get(databaseName)!.size).toBe(1);
        expect(firstOf(await storage.get('u', 'a', 0))).toBe(1);
    });
});

test('a database that is about to be deleted gets no chunks of the next table', async () => {
    const { storage, indexedDB } = setup({ budget: 10_000, locks: new FakeLocks() });
    indexedDB.deletionDelay = 50;
    for (let i = 0; i < 3; i++) await storage.put('t', 'a', i, numbers(i));
    storage.release('t');
    // This has to wait for the deletion, and is released before its own database is open.
    const waiting = [0, 1].map((i) => storage.put('u', 'a', i, numbers(i)));
    await new Promise((resolve) => setImmediate(resolve));
    storage.release('u');
    await Promise.all(waiting);
    for (let i = 0; i < 5; i++) await storage.put('v', 'a', i, numbers(i));
    for (let i = 0; i < 5; i++) expect(firstOf(await storage.get('v', 'a', i))).toBe(i);
});

describe('sweepOrphanedStorage', () => {
    const databasesOf = (...names: string[]) => {
        const indexedDB = new FakeIndexedDB();
        names.forEach((name) => indexedDB.databasesByName.set(name, new Map()));
        return indexedDB;
    };

    test('deletes the databases whose lock is free and no others', async () => {
        const locks = new FakeLocks();
        const [open, orphan] = [newDatabaseName(), newDatabaseName()];
        locks.held.add(open);
        const indexedDB = databasesOf(open, orphan, 'of the host page');
        await sweepOrphanedStorage(fakeEnvironment(indexedDB, locks));
        expect([...indexedDB.databasesByName.keys()]).toEqual([open, 'of the host page']);
        expect([...locks.held]).toEqual([open]);
    });

    test('without locks, deletes only databases that are more than a week old', async () => {
        const recent = newDatabaseName();
        const old = recent.replace(/\d+/, String(Date.now() - 8 * 24 * 60 * 60 * 1000));
        const indexedDB = databasesOf(recent, old, 'of the host page');
        await sweepOrphanedStorage(fakeEnvironment(indexedDB));
        expect([...indexedDB.databasesByName.keys()]).toEqual([recent, 'of the host page']);
    });

    test('never fails', async () => {
        await sweepOrphanedStorage({});
        await sweepOrphanedStorage({ indexedDB: {} as IDBFactory });
        await sweepOrphanedStorage({
            indexedDB: {
                databases: () => {
                    throw new Error('SecurityError');
                },
            } as unknown as IDBFactory,
        });
    });
});
