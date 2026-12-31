import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const reference = process.env.GW_VEGA_BUILD;
export default defineConfig({
    root: __dirname,
    resolve: {
        dedupe: ['react', 'react-dom', 'styled-components'],
        alias: { '@': resolve(__dirname, '../../packages/graphic-walker/src'), ...(reference && { './renderer-reference': resolve(reference) }) },
    },
    define: { __SEPARATE_VEGA_BUILD__: Boolean(reference) },
    build: {
        outDir: resolve(__dirname, '../../node_modules/.cache', reference ? 'renderer-parity-legacy' : 'renderer-parity'),
        emptyOutDir: true,
    },
    preview: { host: '127.0.0.1', port: reference ? 4198 : 4197, strictPort: true },
});
