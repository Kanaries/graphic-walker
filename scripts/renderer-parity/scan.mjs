// Run after run.mjs, with the preview server up. Use the CLI from the workspace's Playwright lockfile.
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { noImage } from './signals.mjs';

const [browser = 'chrome', ...args] = process.argv.slice(2);
if (!['chrome', 'firefox', 'webkit'].includes(browser)) throw new Error('Choose chrome, firefox or webkit');
const legacy = args.includes('--legacy');
const useDefaults = args.includes('--default');
const pixels = args.includes('--pixels');
const replay = args.includes('--replay');
const recordQueries = args.includes('--queries');
if (useDefaults && !legacy) throw new Error('--default requires --legacy');
const demos = args.includes('--demos');
const auto = args.includes('--auto-viz');
const columnar = args.includes('--columnar');
if ((demos && auto) || (legacy && (demos || columnar))) throw new Error('Unsupported combination of fixture suite, reference and engine');
const pick = args.filter(
    (arg) => !['--legacy', '--demos', '--auto-viz', '--columnar', '--failures', '--no-image', '--default', '--queries', '--pixels', '--replay'].includes(arg)
);
const base = 'output/renderer-parity';
const { results, acceptance } = JSON.parse(await readFile(join(base, demos ? 'demos.json' : auto ? 'auto-viz.json' : 'results.json'), 'utf8'));
if (replay) {
    if (args.length !== 1) throw new Error('Use --replay alone to test the saved review inputs');
    const { visible, failedWithSVG } = JSON.parse(await readFile(join(base, 'review.json'), 'utf8'));
    pick.push(...visible, ...failedWithSVG);
    if (!pick.length) {
        console.log('No review inputs');
        process.exit(0);
    }
}
if (args.includes('--no-image')) {
    if (legacy || demos || auto || columnar) throw new Error('--no-image needs the same-version main scan');
    const scan = JSON.parse(await readFile(join(base, browser + '.json'), 'utf8'));
    for (const { id } of scan.filter(noImage)) if (!pick.includes(id)) pick.push(id);
    if (!pick.length && !args.includes('--failures')) {
        console.log('No candidates to capture');
        process.exit(0);
    }
}
if (args.includes('--failures')) {
    if (!acceptance) throw new Error('--failures applies only to the main matrix');
    for (const id of acceptance.failures) if (!pick.includes(id)) pick.push(id);
    if (!pick.length) {
        console.log('No failed cases to capture');
        process.exit(0);
    }
}
if (pixels && !pick.length) {
    for (const r of results) {
        if (r.vega.state === 'drawn' && (r.native.state !== 'drawn' || acceptance?.failures.includes(r.id))) pick.push(r.id);
    }
    if (!pick.length) {
        console.log('No flagged cases for pixel checks');
        process.exit(0);
    }
}
const available = results.filter((r) => r.bucket !== 'baseline-error').map((r) => r.id);
if (pick.some((id) => !available.includes(id))) throw new Error('Unknown case or invalid Vega-Lite baseline');
const ids = pick.length ? pick : available;
if (replay) {
    const cases = [];
    for (const id of ids) {
        const { chart, fields, data, scales } = JSON.parse(await readFile(join(base, 'inputs', id.replaceAll('/', '-') + '.json'), 'utf8'));
        const [input] = chart;
        if (JSON.stringify(fields) !== JSON.stringify([...input.encodings.dimensions, ...input.encodings.measures]))
            throw new Error('Unexpected fields for ' + id);
        if (Object.values(scales ?? {}).some((v) => typeof v === 'string')) throw new Error('Function scales require the interactive preview');
        cases.push({ id, chart: input, data, scales });
    }
    await writeFile('node_modules/.cache/renderer-parity/replay.json', JSON.stringify(cases));
}
const stem =
    (demos ? 'demos-' : auto ? 'auto-viz-' : '') +
    (useDefaults ? 'default-' : legacy ? 'legacy-' : columnar ? 'columnar-' : '') +
    browser +
    (replay ? '-replay' : pixels ? '-pixels' : pick.length ? '-selected' : '');
const filename = join(base, stem + '.json');
const session = '--session=gwparity' + process.pid;
const core = dirname(createRequire(import.meta.url).resolve('playwright-core/package.json'));
const client = join(core, 'lib/tools/cli-client/cli.js');
const url = 'http://127.0.0.1:' + (legacy ? 4198 : 4197) + '/';
const query = new URLSearchParams();
if (replay) query.set('replay', '1');
if (useDefaults) query.set('default', '1');
if (columnar) query.set('columnar', '1');
if (auto) query.set('auto', '1');
if (demos) query.set('demos', '1');
const screenshots = join('output/playwright', stem);
if (pick.length && !pixels && !replay) await mkdir(screenshots, { recursive: true });
function cli(...args) {
    const output = execFileSync(process.execPath, [client, session, ...args], { encoding: 'utf8', timeout: 120000, maxBuffer: 8 << 20 });
    if (output.includes('### Error')) throw new Error(output.slice(0, 800));
    return output;
}

// Runs in Playwright CLI. Counts refer to SVG primitives, not comparable mark totals across engines.
async function inspect(page, batch, capture, recordQueries, pixels) {
    const records = [];
    const menu = page.getByRole('combobox', { name: 'Case' });
    for (const id of batch) {
        await menu.selectOption(id, { timeout: 6000 });
        await page.waitForFunction(
            (key) => {
                const labels = [...document.querySelectorAll('section > header > output')];
                return document.querySelector('select').value === key && labels.length === 2 && labels.every((o) => o.textContent !== 'Loading…');
            },
            id,
            { timeout: 17000 }
        );
        const [vega, worksheet] = await page.locator('main > section').evaluateAll(
            (sections, record) =>
                sections.map((section) => {
                    const root = section.querySelector('.mount').shadowRoot;
                    const log = section.querySelector('pre').textContent;
                    const start = log.indexOf('<svg');
                    const svg = start === -1 ? '' : log.slice(start);
                    const dom = new DOMParser().parseFromString('<div>' + svg + '</div>', 'text/html');
                    const primitives = [...dom.querySelectorAll('.role-mark > *')].filter(
                        (el) => el.getAttribute('opacity') !== '0' && (el.getAttribute('d') || el.textContent || el.hasAttribute('x2'))
                    );
                    const summary = root.querySelector('[data-testid=worksheet-status]')?.textContent;
                    const reason = root.querySelector('[data-testid=chart-notice-reason]')?.textContent;
                    const marks = summary?.match(/(\d+) marks/)?.[1];
                    const state = section.querySelector('output').textContent;
                    const queries = record ? JSON.parse(start === -1 ? log : log.slice(0, start)) : undefined;
                    return { state, primitives: primitives.length, marks: marks === undefined ? undefined : Number(marks), reason, queries };
                }),
            recordQueries
        );
        // Same SVG, size and browser, with and without Vega's data-mark groups. This
        // removes axes and legends from the comparison and catches zero-area paths.
        if (pixels)
            vega.dataPixels = await page
                .locator('main > section pre')
                .first()
                .evaluate(async (element) => {
                    const text = element.textContent;
                    const start = text.indexOf('<svg');
                    if (start < 0) return 0;
                    let count = 0;
                    for (const part of text.slice(start).split(/\n(?=<svg\b)/)) {
                        const doc = new DOMParser().parseFromString(part, 'image/svg+xml');
                        if (doc.querySelector('parsererror')) throw new Error('Invalid Vega SVG');
                        const svg = doc.documentElement;
                        const canvas = document.createElement('canvas');
                        canvas.width = Math.ceil(svg.width.baseVal.value);
                        canvas.height = Math.ceil(svg.height.baseVal.value);
                        if (!canvas.width || !canvas.height || canvas.width * canvas.height > 16e6) throw new Error('Unexpected Vega export size');
                        const ctx = canvas.getContext('2d', { willReadFrequently: true });
                        const raster = async () => {
                            const image = new Image();
                            image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
                            await image.decode();
                            ctx.clearRect(0, 0, canvas.width, canvas.height);
                            ctx.drawImage(image, 0, 0);
                            return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                        };
                        const drawn = await raster();
                        svg.querySelectorAll('.role-mark').forEach((g) => g.setAttribute('display', 'none'));
                        const guides = await raster();
                        for (let i = 0; i < drawn.length; i += 4) {
                            for (let k = 0; k < 4; k++) {
                                if (Math.abs(drawn[i + k] - guides[i + k]) > 8) {
                                    count++;
                                    break;
                                }
                            }
                        }
                    }
                    return count;
                });
        records.push({ id, vega, worksheet });
        if (capture) await page.screenshot({ path: capture + '/' + id.replaceAll('/', '-') + '.png' });
    }
    return records;
}

const completed = [];
try {
    cli('open', url + '?' + query, '--browser=' + browser);
    const snapshot = cli(
        'run-code',
        "async page => { const headings = page.getByRole('heading', {level: 2}); await headings.first().waitFor({timeout:10000}); return headings.allTextContents() }"
    );
    if (!snapshot.includes(useDefaults ? 'External default' : legacy ? 'Vega-Lite (external build)' : '"Vega-Lite"'))
        throw new Error('Unexpected preview build: ' + snapshot.slice(0, 400));
    for (let i = 0; i < ids.length; i += 25) {
        const batch = ids.slice(i, i + 25);
        const code =
            'async page => (' +
            inspect.toString() +
            ')(page,' +
            JSON.stringify(batch) +
            ',' +
            JSON.stringify(!pixels && !replay && pick.length ? screenshots : null) +
            ',' +
            recordQueries +
            ',' +
            pixels +
            ')';
        const raw = cli('run-code', code);
        const records = JSON.parse(raw.split('### Result\n')[1].split('\n')[0]);
        if (JSON.stringify(records.map((record) => record.id)) !== JSON.stringify(batch)) throw new Error('Incomplete scan at ' + batch[0]);
        completed.push(...records);
        console.log(stem, completed.length, '/', ids.length);
    }
    if (recordQueries) {
        const logs = completed.map(({ id, vega, worksheet }) => {
            const queries = { id, vega: vega.queries, worksheet: worksheet.queries };
            delete vega.queries;
            delete worksheet.queries;
            return queries;
        });
        await writeFile(join(base, stem + '-queries.json'), JSON.stringify(logs) + '\n');
    }
    await writeFile(filename, JSON.stringify(completed, null, 2) + '\n');
    const unfinished = completed.filter((r) => [r.vega, r.worksheet].some((side) => !/^(idle|error) · \d+ SVG/.test(side.state)));
    if (unfinished.length) throw new Error('Check unexpected host states in ' + filename + ': ' + unfinished.map((r) => r.id).join(', '));
    if (replay) {
        const full = new Map(JSON.parse(await readFile(join(base, browser + '.json'), 'utf8')).map((r) => [r.id, r]));
        const changed = completed.filter((r) => JSON.stringify(r) !== JSON.stringify(full.get(r.id)));
        if (changed.length) throw new Error('Review data-prop differences: ' + changed.map((r) => r.id).join(', '));
    }
    console.log(filename);
} finally {
    cli('close');
}
