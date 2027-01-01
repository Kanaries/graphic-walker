import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { ChartRequest } from './native-renderer.fixture';

async function downloadCSV(page: Page) {
    const button = page.getByRole('button', { name: 'Export as csv', exact: true });
    await expect(button).toBeVisible();
    const [file] = await Promise.all([page.waitForEvent('download'), button.press('Enter')]);
    return (await readFile(await file.path(), 'utf8')).trim().split(/\r?\n/);
}

// An area on categories alone has no quantitative extent. The original editor
// still returns the categorical axes and the grouped (or raw) table.
async function read(page: Page, renderer: 'native' | 'vega-lite', aggregate: boolean) {
    // Each editor owns a throttled download button. Give the two renderers
    // separate page loads so a fast second export cannot be suppressed.
    await page.goto('/tests/e2e/native-renderer.html');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    const chart: ChartRequest = {
        name: 'Activity', geom: 'area', columns: ['Category'], rows: ['Region'], useSvg: true, renderer, aggregate,
    };
    await page.evaluate(c => window.gw.load([c]), chart);
    if (renderer === 'native') {
        await expect(page.getByTestId('worksheet-warnings')).toContainText(/category or bin axes.*export.*measure.*area/);
        await expect(page.getByTestId('worksheet-scroll')).toBeVisible();
    } else await expect(page.locator('.vega-embed')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    const image = await page.evaluate(() => window.gw.host.exportChart());
    expect(image.images).toBe(1);
    expect(image.data).toContain('East');
    expect(image.data).toContain('West');
    const [header, ...rows] = await downloadCSV(page);
    const fields = header.split(',');
    expect(fields.slice().sort()).toEqual(['Category', 'Region']);
    return rows.map(row => row.split(',')[fields.indexOf('Region')] + '/' + row.split(',')[fields.indexOf('Category')]).sort();
}

for (const aggregate of [true, false]) {
    test(`area charts without a continuous axis retain categorical exports, aggregate = ${aggregate}`, async ({ page }) => {
        const baseline = await read(page, 'vega-lite', aggregate);
        expect(baseline).toEqual(aggregate ? ['East/A', 'East/B', 'West/A', 'West/B']
            : ['East/A', 'East/A', 'East/A', 'East/B', 'West/A', 'West/A', 'West/B']);
        expect(await read(page, 'native', aggregate)).toEqual(baseline);
        await expect(page.locator('.vega-embed')).toHaveCount(0);
        expect(await page.evaluate(() => window.gw.saved()[0].config.geoms)).toEqual(['area']);
        await expect(page.getByTestId('worksheet-status')).toContainText(baseline.length + ' records');
        const view = page.getByTestId('worksheet-scroll');
        const svg = view.locator('svg');
        await expect(svg.locator('.mark-path path')).toHaveCount(0);
        const hits = svg.locator('.mark-symbol path[fill="transparent"][opacity="0"]');
        await expect(hits).toHaveCount(baseline.length);
        const position = await hits.first().evaluate(mark => {
            const frame = mark.closest('svg')!.getBoundingClientRect();
            const box = mark.getBoundingClientRect();
            return { x: box.x - frame.x + box.width / 2, y: box.y - frame.y + box.height / 2 };
        });
        await svg.hover({ position });
        await expect(view.getByRole('tooltip')).toContainText('Region: East');
        // A modifier click selects without opening the editor's action menu.
        const outlines = svg.locator('.mark-symbol path[stroke]');
        const image = () => page.evaluate(async () => (await window.gw.host.exportChart()).data);
        const initial = await image();
        await hits.last().click({ modifiers: ['ControlOrMeta'] });
        await expect(outlines).toHaveCount(1);
        await expect(page.getByText('View Data', { exact: true })).toHaveCount(0);
        expect(await image()).toBe(initial);
        await outlines.click({ modifiers: ['ControlOrMeta'] });
        await expect(hits).toHaveCount(baseline.length);
        await expect(outlines).toHaveCount(0);

        await page.evaluate(() => window.gw.setDisplay('useSvg', false));
        const canvas = view.locator('canvas');
        await expect(canvas).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const exportPNG = () => page.evaluate(async () => (await window.gw.host.exportResult('data-url')).charts[0].data);
        const png = await exportPNG();
        const hasAxisText = await page.evaluate(async source => {
            const image = new Image();
            image.src = source;
            await image.decode();
            const raster = document.createElement('canvas');
            raster.width = image.naturalWidth;
            raster.height = image.naturalHeight;
            const context = raster.getContext('2d')!;
            context.drawImage(image, 0, 0);
            const { data } = context.getImageData(0, 0, raster.width, raster.height);
            // The axis text is darker than the paper and grid.
            return image.src.startsWith('data:image/png;base64,') && data.some((value, i) => i % 4 === 0 && value < 120 && data[i + 3] > 128);
        }, png);
        expect(hasAxisText).toBe(true);
        const pixels = () => canvas.evaluate((node: HTMLCanvasElement, { x, y }) => {
            const scale = node.width / node.clientWidth;
            const { data } = node.getContext('2d')!.getImageData((x - 6) * scale, (y - 6) * scale, 12 * scale, 12 * scale);
            return Array.from(data);
        }, position);
        const blank = await pixels();
        await canvas.click({ position, modifiers: ['ControlOrMeta'] });
        await expect.poll(pixels).not.toEqual(blank);
        expect(await exportPNG()).toBe(png);
        await view.press('Escape');
        await expect.poll(pixels).toEqual(blank);
        await canvas.hover({ position });
        await expect(view.getByRole('tooltip')).toContainText('Category: A');
        await canvas.click({ position });
        await expect.poll(() => page.evaluate(() => window.gw.selected())).toMatchObject({ Region: 'East', Category: 'A' });
    });
}

test('adding a measure to a categorical area restores the fill in both adjacent facets', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    const view = page.getByTestId('worksheet-scroll');
    const warning = page.getByTestId('worksheet-warnings');
    const chart: ChartRequest = {
        name: 'Activity', geom: 'area', columns: ['Region', 'Category'], useSvg: true, renderer: 'native', aggregate: true,
    };
    await page.evaluate(c => window.gw.load([c]), chart);
    await expect(warning).toBeVisible();
    await expect(view.locator('svg .mark-symbol path[opacity="0"]')).toHaveCount(4);
    await expect(view.locator('svg .mark-path path')).toHaveCount(0);
    await page.evaluate(c => window.gw.load([{ ...c, rows: ['Sales'] }]), chart);
    await expect(warning).toHaveCount(0);
    const areas = view.locator('svg .mark-path path[fill][d*="L"]');
    await expect(areas).toHaveCount(2);
    const boxes = await areas.evaluateAll(paths => paths.map(path => path.getBoundingClientRect().toJSON()).sort((a, b) => a.x - b.x));
    expect(boxes.every(b => b.width > 0 && b.height > 0)).toBe(true);
    expect(boxes[0].right).toBeLessThanOrEqual(boxes[1].left);
    await expect(page.getByTestId('worksheet-status')).toContainText('4 marks');
    const image = await page.evaluate(() => window.gw.host.exportChart());
    expect(image.data).toContain('East');
    expect(image.data).toContain('West');
});
