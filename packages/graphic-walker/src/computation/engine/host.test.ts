import { fakeEnvironment } from '../../../tests/fakeIndexedDB';
import { createEngineHost } from './host';
import type { IEngineReply } from './protocol';

afterEach(() => jest.restoreAllMocks());

/** Opens a file while the clock jumps ahead at every look, so that no pause or progress message is held back. */
async function openFile(text: string, onReply: (reply: IEngineReply, abort: () => void) => void): Promise<IEngineReply[]> {
    let now = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
    const replies: IEngineReply[] = [];
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const host = createEngineHost(
        (reply) => {
            replies.push(reply);
            onReply(reply, () => host({ type: 'abort', id: 2 }));
            if (reply.id === 2 && reply.type !== 'progress') finish();
        },
        { environment: fakeEnvironment() },
    );
    host({ type: 'request', id: 1, request: { type: 'start', databaseName: 'test' } });
    host({ type: 'request', id: 2, request: { type: 'openFile', table: 't', file: new Blob([text]), format: 'csv' } });
    await finished;
    return replies.filter(({ id }) => id === 2);
}

// The type of the column is known only after the last row, so all chunks before it are converted when the file has been read.
const lateText = `a\n${Array.from({ length: 200_000 }, (_, i) => i).join('\n')}\nx\n`;

test('a file can be given up after its last row was read', async () => {
    const replies = await openFile(lateText, (reply, abort) => {
        // Messages reach a worker between its tasks.
        if (reply.type === 'progress' && reply.done === 1) setImmediate(abort);
    });
    expect(replies[replies.length - 1]).toMatchObject({ type: 'failed', message: 'The request was cancelled.' });
});

test('every progress message tells how much of the file was read', async () => {
    const replies = await openFile(lateText, () => {});
    expect(replies[replies.length - 1].type).toBe('done');
    const shares = replies.flatMap((reply) => (reply.type === 'progress' ? [reply.done] : []));
    expect(shares.slice(shares.indexOf(1)).every((done) => done === 1)).toBe(true);
    expect(shares.filter((done) => done === 1).length).toBeGreaterThan(1);
});
