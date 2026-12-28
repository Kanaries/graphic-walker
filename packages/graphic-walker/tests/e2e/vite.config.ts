import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const packageRoot = path.resolve(__dirname, '../..');
const workspaceRoot = path.resolve(packageRoot, '../..');

export default defineConfig({
    root: packageRoot,
    publicDir: false,
    logLevel: 'error',
    plugins: [react()],
    resolve: {
        alias: {
            '@': path.resolve(packageRoot, 'src'),
            // Resolve the bundled worksheet runtime just as the library build does.
            '@kanaries/worksheet-renderer': path.resolve(packageRoot, '../worksheet-renderer/src/index.ts'),
        },
    },
    build: {
        outDir: path.resolve(workspaceRoot, 'node_modules/.cache/graphic-walker-e2e'),
        emptyOutDir: true,
        // Files a fixture loads by URL stay files, so a test fetches them over HTTP as a user's browser would.
        assetsInlineLimit: 0,
        rollupOptions: {
            input: ['issue-501', 'datasets', 'native-renderer', 'geo-map', 'import-data', 'large-dataset'].map((page) => path.resolve(__dirname, `${page}.html`)),
        },
    },
    preview: {
        host: '127.0.0.1',
        port: 4175,
        strictPort: true,
    },
});
