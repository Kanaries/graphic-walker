import { createEngineHost } from './host';

const host = createEngineHost((reply, transfer) => self.postMessage(reply, { transfer }));

self.addEventListener('message', (event) => host(event.data), false);
