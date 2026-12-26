/** Longest delay timers support; a longer one would fire at once. */
const MAX_DELAY = 2 ** 31 - 1;

/** A computation that runs against the clock. */
interface ITimedCall {
    /** Queries to the engine that it still waits for. */
    engineQueries: number;
    lastAnswer: number;
}

let lastActivity = -Infinity;
/** The computations that are being called right now, one inside the other. */
const callStack: ITimedCall[] = [];

/** Called for every sign of life of the engine worker. */
export function noteEngineActivity() {
    lastActivity = Date.now();
}

/** Called for every query to the engine, as soon as it is issued. The computations that are being called wait for its result. */
export function noteEngineQuery(result: Promise<unknown>) {
    for (const call of callStack) {
        const onAnswer = () => {
            call.engineQueries--;
            call.lastAnswer = Date.now();
        };
        call.engineQueries++;
        result.then(onAnswer, onAnswer);
    }
}

/**
 * Runs a computation that fails with `message` when it takes longer than `timeout` ms. Queries to the engine wait for each other and for the
 * data to be loaded, so for a computation that waits for the engine the time counts from the last progress the engine made.
 * Only queries that are issued before `compute` returns are known to belong to it.
 */
export function computeWithin<T>(timeout: number, compute: () => Promise<T>, message: string): Promise<T> {
    if (timeout === Infinity) return compute();
    const call: ITimedCall = { engineQueries: 0, lastAnswer: -Infinity };
    let result: Promise<T>;
    callStack.push(call);
    try {
        result = compute();
    } finally {
        callStack.pop();
    }
    return new Promise((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout>;
        const wait = (delay: number) => {
            timer = setTimeout(
                () => {
                    const lastProgress = call.engineQueries > 0 ? lastActivity : call.lastAnswer;
                    const left = timeout - (Date.now() - lastProgress);
                    if (left > 0) wait(left);
                    else reject(new Error(message));
                },
                Math.min(delay, MAX_DELAY),
            );
        };
        wait(timeout);
        Promise.resolve(result)
            .then(resolve, reject)
            .finally(() => clearTimeout(timer));
    });
}
