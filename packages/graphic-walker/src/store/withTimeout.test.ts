import { noteEngineActivity, noteEngineQuery } from '../computation/engine/activity';
import { DatasetClosedError } from '../computation/engine/client';
import { withErrorReport, withTimeout } from '.';

const pending = () => new Promise<string>(() => {});
const pendingInEngine = () => {
    const result = pending();
    noteEngineQuery(result);
    return result;
};
const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('withTimeout', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    const start = (computation: () => Promise<unknown>) => {
        const failed = jest.fn();
        withTimeout(computation, 1000)().catch(failed);
        return failed;
    };
    const keepEngineBusy = () => {
        for (let i = 0; i < 5; i++) {
            jest.advanceTimersByTime(900);
            noteEngineActivity();
        }
    };

    test('gives the result and leaves no timer behind', async () => {
        expect(await withTimeout(async (x: number) => x + 1, 1000)(1)).toBe(2);
        await expect(withTimeout(() => Promise.reject(new Error('broken')), 1000)()).rejects.toThrow('broken');
        await Promise.resolve();
        expect(jest.getTimerCount()).toBe(0);
    });

    test('fails when nothing happens for too long', async () => {
        const result = withTimeout(pending, 1000)();
        jest.advanceTimersByTime(1000);
        await expect(result).rejects.toThrow('timeout');
    });

    test.each<[string, () => Promise<unknown>]>([
        ['', pendingInEngine],
        [' for a wrapped computation', async () => [await pendingInEngine()]],
        [' for a computation with a time limit of its own', withTimeout(pendingInEngine, 5000)],
    ])('goes on while the engine is at work%s', async (_, computation) => {
        const failed = start(computation);
        keepEngineBusy();
        jest.advanceTimersByTime(999);
        await settle();
        expect(failed).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        await settle();
        expect(failed).toHaveBeenCalledTimes(1);
    });

    test('takes no notice of the engine in a computation that does not use it', async () => {
        const failed = start(pending);
        start(pendingInEngine);
        noteEngineActivity();
        jest.advanceTimersByTime(900);
        noteEngineActivity();
        jest.advanceTimersByTime(99);
        await settle();
        expect(failed).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        await settle();
        expect(failed).toHaveBeenCalledTimes(1);
    });

    test('counts from the answer of the engine once it is there', async () => {
        let answer!: () => void;
        const failed = start(async () => {
            const result = new Promise<void>((resolve) => (answer = resolve));
            noteEngineQuery(result);
            await result;
            return pending();
        });
        jest.advanceTimersByTime(900);
        answer();
        await settle();
        keepEngineBusy();
        await settle();
        expect(failed).toHaveBeenCalledTimes(1);
    });
});

describe('withErrorReport', () => {
    test('reports errors, but not that the dataset was closed', async () => {
        const report = jest.fn();
        const broken = new Error('broken');
        const closed = new DatasetClosedError();
        await expect(withErrorReport(() => Promise.reject(broken), report)()).rejects.toBe(broken);
        await expect(withErrorReport(() => Promise.reject(closed), report)()).rejects.toBe(closed);
        expect(report.mock.calls).toEqual([[broken]]);
    });
});
