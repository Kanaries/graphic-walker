import { createEngineHost } from '../src/computation/engine/host';
import type { IEngineMessage, IEngineRequest } from '../src/computation/engine/protocol';
import type { IStorageOptions } from '../src/computation/engine/storage';

const soon = (run: () => void) => void setImmediate(run);

/** Runs the real worker code in this thread, behind the interface of a worker. */
export class InProcessWorker {
    onmessage: ((event: any) => void) | null = null;
    onerror: ((event: any) => void) | null = null;
    onmessageerror: ((event: any) => void) | null = null;
    readonly requests: IEngineRequest[] = [];
    /** Tables that are complete and not released. */
    readonly tables = new Set<string>();
    maxTables = 0;
    terminated = false;
    /** Called before a request reaches the host. */
    onRequest?: (request: IEngineRequest) => void;
    private readonly host: (message: IEngineMessage) => void;

    constructor(storageOptions?: Partial<IStorageOptions>) {
        this.host = createEngineHost((reply, transfer) => {
            const data = structuredClone(reply, { transfer });
            soon(() => !this.terminated && this.onmessage?.({ data }));
        }, storageOptions);
    }

    postMessage(message: IEngineMessage, transfer: Transferable[] = []) {
        const copy = structuredClone(message, { transfer });
        soon(() => {
            if (this.terminated) return;
            this.observe(copy);
            if (!this.terminated) this.host(copy);
        });
    }

    terminate() {
        this.terminated = true;
    }

    /** What an uncaught error or a lack of memory does to a worker. */
    crash() {
        this.onerror?.({ type: 'error' });
    }

    countOf(type: IEngineRequest['type']) {
        return this.requests.filter((request) => request.type === type).length;
    }

    private observe(message: IEngineMessage) {
        if (message.type === 'release') this.tables.delete(message.table);
        if (message.type !== 'request') return;
        this.requests.push(message.request);
        if (message.request.type === 'finishRows' || message.request.type === 'openFile') this.tables.add(message.request.table);
        this.maxTables = Math.max(this.maxTables, this.tables.size);
        this.onRequest?.(message.request);
    }
}
