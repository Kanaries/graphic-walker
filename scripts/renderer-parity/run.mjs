// Run from a workspace with the lockfile installed. No changes to the library build.
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '../..');
const temp = await mkdtemp(join(here, '.parity-'));
try {
    await build({
        entryPoints: [join(here, 'compare.ts')],
        outfile: join(temp, 'compare.cjs'),
        bundle: true,
        platform: 'node',
        format: 'cjs',
        jsx: 'automatic',
        packages: 'external',
        alias: { '@': join(root, 'packages/graphic-walker/src'), '@kanaries/worksheet-renderer': join(root, 'packages/worksheet-renderer/src/index.ts') },
    });
    const { run } = await import(join(temp, 'compare.cjs'));
    await run(process.argv.slice(2));
} finally {
    await rm(temp, { recursive: true, force: true });
}
