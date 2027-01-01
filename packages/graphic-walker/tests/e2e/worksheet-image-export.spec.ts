import { expect, test, type Page } from '@playwright/test';
import type { ChartRequest } from './native-renderer.fixture';
import { exportChartList } from './native-renderer.helpers';

// Headless Chromium hides scrollbars by default, masking changes to a chart's available width.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

async function open(page: Page, chart: ChartRequest, query = '') {
    await page.goto('/tests/e2e/native-renderer.html' + query);
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(c => window.gw.load([c]), chart);
    await expect(page.getByTestId('worksheet-scroll')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
}

async function inspect(page: Page, mode: 'svg' | 'data-url') {
    return page.evaluate(async mode => {
        const queries = window.gw.queries().length;
        const result = await window.gw.host.exportResult(mode);
        const read = async (data: string) => {
            if (mode === 'svg') {
                const root = new DOMParser().parseFromString(data, 'image/svg+xml').documentElement;
                if (root.localName !== 'svg') throw new Error('Invalid exported SVG');
                return {
                    width: Number(root.getAttribute('width')), height: Number(root.getAttribute('height')),
                    labels: Array.from(root.querySelectorAll('text'), node => node.textContent),
                };
            }
            const image = new Image();
            image.src = data;
            await image.decode();
            return { width: image.naturalWidth, height: image.naturalHeight, labels: [] };
        };
        const images = await Promise.all(result.charts.map(async chart => ({
            index: [chart.rowIndex, chart.colIndex],
            width: chart.width, height: chart.height, canvasWidth: chart.canvasWidth, canvasHeight: chart.canvasHeight,
            mounted: chart.canvas()?.localName ?? null,
            image: await read(chart.data),
        })));
        return {
            type: result.chartType, rows: result.nRows, cols: result.nCols, images,
            distinct: new Set(result.charts.map(c => c.data)).size,
            combined: await read(result.combinedData!), firstIsWhole: result.charts[0].data === result.combinedData,
            extraQueries: window.gw.queries().length - queries,
        };
    }, mode);
}

const measures = ['Sales', 'Cost'];
for (const aggregate of [true, false]) {
    test(`${aggregate ? 'aggregated' : 'raw'} point matrix exports four complete cells and the whole sheet without requerying`, async ({ page }) => {
        await open(page, { name: 'Matrix', renderer: 'native', geom: 'point', rows: measures, columns: measures, color: ['Region'], aggregate });
        for (const mode of ['svg', 'data-url'] as const) {
            const grid = await inspect(page, mode);
            expect(grid).toMatchObject({ type: 'worksheet', rows: 2, cols: 2, distinct: 4, firstIsWhole: false, extraQueries: 0 });
            expect(grid.images.map(c => c.index)).toEqual([[0, 0], [0, 1], [1, 0], [1, 1]]);
            for (const cell of grid.images) {
                expect(cell.mounted).toBeNull();
                expect(cell.width).toBeGreaterThan(0);
                expect(cell.height).toBeGreaterThan(0);
                expect(cell.canvasWidth).toBe(cell.width);
                expect(cell.canvasHeight).toBe(cell.height);
                const scale = mode === 'svg' ? 1 : 2;
                expect(cell.image.width).toBe(Math.floor(cell.width * scale));
                expect(cell.image.height).toBe(Math.floor(cell.height * scale));
                expect(grid.combined.width).toBeGreaterThan(cell.image.width);
                expect(grid.combined.height).toBeGreaterThan(cell.image.height);
                if (mode === 'svg') {
                    const name = (i: number) => aggregate ? `sum(${measures[i]})` : measures[i];
                    const axes = cell.image.labels.filter(label => label === name(0) || label === name(1));
                    expect(axes).toEqual(cell.index.map(name));
                    expect(cell.image.labels).toEqual(expect.arrayContaining(['Region', 'East', 'West']));
                }
            }
        }
    });
}

test('raw repeated bars keep dimension members together in each row image', async ({ page }) => {
    await open(page, { name: 'Bars', renderer: 'native', geom: 'bar', rows: measures, columns: ['Region'], aggregate: false });
    for (const mode of ['svg', 'data-url'] as const) {
        const grid = await inspect(page, mode);
        expect(grid).toMatchObject({ rows: 2, cols: 1, distinct: 2, firstIsWhole: false, extraQueries: 0 });
        expect(grid.images.map(c => c.index)).toEqual([[0, 0], [1, 0]]);
        if (mode === 'svg') {
            expect(grid.combined.labels).toEqual(expect.arrayContaining(measures));
            grid.images.forEach(({ image }, i) => {
                expect(image.labels).toEqual(expect.arrayContaining([measures[i], 'East', 'West']));
                expect(image.labels).not.toContain(measures[1 - i]);
            });
        }
    }
});

test('a single view with multiple facets exports the mounted sheet once', async ({ page }) => {
    await open(page, { name: 'Facets', renderer: 'native', rows: ['Region', 'Category'], columns: ['Sales'] });
    for (const mode of ['svg', 'data-url'] as const) {
        const grid = await inspect(page, mode);
        expect(grid).toMatchObject({ rows: 1, cols: 1, distinct: 1, firstIsWhole: true, extraQueries: 0 });
        expect(grid.images).toMatchObject([{ index: [0, 0], mounted: 'canvas' }]);
    }
});

test('exporting a list keeps the grid of each chart and restores the original tab', async ({ page }) => {
    await open(page, { name: 'Single', renderer: 'native', rows: ['Region'], columns: ['Sales'] });
    await page.evaluate(() => window.gw.load([
        { name: 'Single', renderer: 'native', rows: ['Region'], columns: ['Sales'] },
        { name: 'Repeated columns', renderer: 'native', geom: 'bar', rows: ['Region'], columns: ['Sales', 'Cost'] },
        { name: 'Matrix', renderer: 'native', geom: 'point', rows: ['Sales', 'Cost'], columns: ['Sales', 'Cost'] },
    ]));
    await expect.poll(() => page.evaluate(() => window.gw.host.chartCount())).toBe(3);
    const list = await exportChartList(page);
    expect(list.map(c => [c.index, c.title, c.images])).toEqual([[0, 'Single', 1], [1, 'Repeated columns', 2], [2, 'Matrix', 4]]);
    expect(await page.evaluate(() => window.gw.host.chartIndex())).toBe(0);
});

test('PureRenderer still downloads the entire repeated worksheet in a single SVG', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?pure=1&repeat=1');
    await expect(page.getByTestId('worksheet-scroll')).toBeVisible();
    await expect.poll(() => page.evaluate(async () => {
        const images = await window.pureExport();
        return [images.length, images[0]?.includes('sum(Sales)'), images[0]?.includes('sum(Cost)')];
    })).toEqual([1, true, true]);
});

test('a completed query with no rows keeps its empty message and exports decodable images', async ({ page }) => {
    await open(page, { name: 'Empty bars', renderer: 'native', geom: 'bar', rows: measures, columns: ['Region'] }, '?no-data=1');
    const empty = page.getByText('No data matches these filters.');
    await expect(empty).toBeVisible();
    for (const mode of ['svg', 'data-url'] as const) {
        const grid = await inspect(page, mode);
        expect(grid).toMatchObject({ rows: 2, cols: 1, extraQueries: 0 });
        expect(grid.images.map(c => c.index)).toEqual([[0, 0], [1, 0]]);
        for (const image of [grid.combined, ...grid.images.map(c => c.image)]) {
            expect(image.width).toBeGreaterThan(0);
            expect(image.height).toBeGreaterThan(0);
            if (mode === 'svg') expect(image.labels).toContain('No data matches these filters.');
        }
    }
    await expect(empty).toBeVisible();
    expect(await page.evaluate(() => window.gw.host.status())).toBe('idle');
});

for (const mode of ['fixed', 'full'] as const) {
    test(`${mode} exports preserve horizontal plot space with three levels of nested headers`, async ({ page }) => {
        await open(page, {
            name: 'Nested repeated bars', renderer: 'native', geom: 'bar',
            rows: ['Region', 'Category', 'Subcategory'], columns: measures, size: { mode, width: 320, height: 200 },
        });
        const widths = await page.evaluate(async () => {
            const result = await window.gw.host.exportResult('svg');
            return result.charts.map(({ data }) => {
                const root = new DOMParser().parseFromString(data, 'image/svg+xml').documentElement;
                const svg = document.importNode(root, true);
                svg.style.position = 'fixed';
                svg.style.visibility = 'hidden';
                document.body.appendChild(svg);
                try {
                    const marks = svg.querySelectorAll('.mark-rect')[1].querySelectorAll('path');
                    return Math.max(...Array.from(marks, p => p.getBBox().width));
                } finally {
                    svg.remove();
                }
            });
        });
        expect(widths).toHaveLength(2);
        for (const width of widths) expect(width).toBeGreaterThan(45);
        const png = await inspect(page, 'data-url');
        expect(png.images).toHaveLength(2);
        expect(png.images.every(c => c.image.width > 0 && c.image.height > 0)).toBe(true);
    });
}

for (const mode of ['fixed', 'full', 'auto'] as const) {
    test(`${mode} image exports keep the chart size with notes closed, expanded or absent`, async ({ page, browserName }) => {
        // Reproduce an export before the inner scroll host reports that the scrollbar is gone.
        const deferResize = mode === 'fixed' && browserName === 'chromium';
        if (deferResize) await page.addInitScript(() => {
            window.ResizeObserver = class extends ResizeObserver {
                constructor(callback: ResizeObserverCallback) {
                    super((entries, observer) => {
                        if (!entries[0].target.hasAttribute('data-defer-resize')) callback(entries, observer);
                    });
                }
            };
        });
        const chart: ChartRequest = {
            name: 'Sales', renderer: 'native', geom: 'area', columns: ['Region'], rows: mode === 'full' ? measures : ['Sales'],
            size: { mode, width: 560, height: 168 }, format: { numberFormat: 'invalid-pattern' }, color: ['Subcategory'],
        };
        // GraphicRenderer can be mounted without a container height. Its auto
        // size must stay independent of how many lines the notes take.
        await open(page, chart, mode === 'auto' ? '?viewer' : '');
        const warnings = page.getByTestId('worksheet-warnings');
        const scroll = page.getByTestId('worksheet-scroll');
        // The fixed chart can fit its legend until the notes expand. Give the scrollbar
        // a non-overlay width even on platforms that normally draw over the sheet.
        await scroll.evaluate(el => {
            const style = document.createElement('style');
            style.textContent = '[data-testid=worksheet-scroll]::-webkit-scrollbar { width: 20px; }';
            (el.getRootNode() as ShadowRoot).appendChild(style);
        });
        await page.evaluate(() => window.gw.setColorScale(() => {
            document.body.dataset.paletteCalls = String(Number(document.body.dataset.paletteCalls ?? 0) + 1);
            return { domain: ['a1', 'a2', 'b1'], range: ['#00aaaa', '#aa00aa', '#aabb00'] };
        }));
        const paletteCalls = () => page.evaluate(() => Number(document.body.dataset.paletteCalls));
        await expect.poll(paletteCalls).toBeGreaterThan(0);
        const dimensions = async () => {
            const before = await paletteCalls();
            const results: { width: number; height: number; cells: number[][] }[] = [];
            for (const imageMode of ['svg', 'data-url'] as const) {
                const result = await inspect(page, imageMode);
                expect(result.extraQueries).toBe(0);
                expect(result.images).toHaveLength(chart.rows!.length);
                const { width, height } = result.combined;
                expect(width).toBeGreaterThan(0);
                expect(height).toBeGreaterThan(0);
                results.push({ width, height, cells: result.images.map(i => [i.width, i.height, i.image.width, i.image.height]) });
            }
            expect(await paletteCalls()).toBe(before);
            return results;
        };
        const visibleHeight = () => scroll.evaluate(el => el.clientHeight);
        const original = await visibleHeight();
        const collapsed = await dimensions();
        await warnings.getByRole('button', { name: /Details/ }).press('Enter');
        await expect(warnings.getByRole('button', { name: 'Collapse' })).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        expect(await dimensions()).toEqual(collapsed);
        await expect.poll(visibleHeight).toBeLessThan(original);
        if (deferResize) {
            await expect.poll(() => scroll.locator('.marks').evaluate(el => el.clientWidth)).toBe(collapsed[0].width - 20);
            await scroll.evaluate(el => el.setAttribute('data-defer-resize', ''));
        }
        await page.evaluate(c => window.gw.load([c]), { ...chart, format: {} });
        await expect(warnings).toHaveCount(0);
        await expect.poll(visibleHeight).toBeGreaterThan(original);
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        expect(await dimensions()).toEqual(collapsed);
    });
}

test('legend links and format notes do not change the exported plot', async ({ page }) => {
    await page.setViewportSize({ width: 200, height: 680 });
    await page.goto('/tests/e2e/native-renderer.html?viewer');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    const chart: ChartRequest = {
        name: 'Prices', renderer: 'native', geom: 'circle', columns: ['Region', 'Cost'], rows: ['Sales'],
        color: ['Category'], resolve: { color: true }, size: { mode: 'auto', width: 200, height: 600 },
    };
    const load = async (format: ChartRequest['format']) => {
        await page.evaluate(c => window.gw.load([c]), { ...chart, format });
        await expect(page.getByTestId('worksheet-legend')).toBeVisible();
        await expect(page.getByTestId('worksheet-warnings')).toHaveCount(format?.numberFormat ? 1 : 0);
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        return page.evaluate(async () => {
            const result = await window.gw.host.exportChart();
            const doc = new DOMParser().parseFromString(result.data, 'image/svg+xml');
            return { height: doc.documentElement.getAttribute('height'), width: doc.documentElement.getAttribute('width'),
                points: Array.from(doc.querySelectorAll('g.mark-symbol path'), p => p.getAttribute('transform')) };
        });
    };
    const before = await load({ numberFormat: 'invalid-pattern' });
    expect(before.points.length).toBeGreaterThan(0);
    expect(await load({})).toEqual(before);
});
