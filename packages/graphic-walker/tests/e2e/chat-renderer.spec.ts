import { expect, test, type Page } from '@playwright/test';
import type {} from './native-renderer.fixture';

const chat = (page: Page) => page.getByRole('tab', { name: 'Chat' });
const editor = (page: Page) => page.getByRole('tab', { name: 'Visualization' });
const sheet = (page: Page) => page.getByTestId('worksheet-scroll');
const status = (page: Page) => page.evaluate(() => window.gw.host.status());
const queries = (page: Page) => page.evaluate(() => window.gw.queries().length);

async function ask(page: Page, renderer: string, fail = false) {
    await page.goto('/tests/e2e/native-renderer.html?chat=' + renderer);
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await chat(page).click();
    if (fail) await page.evaluate(() => window.gw.failQueries(true));
    await page.getByPlaceholder('Ask question about your data').fill('Show sales by region');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('Viz.GPT')).toBeVisible();
}

test('a follow-up edit generates a worksheet card alongside the original response', async ({ page }) => {
    await ask(page, 'inherit');
    await expect(page.locator('.vega-embed canvas')).toBeVisible();
    await editor(page).click();
    await expect(sheet(page)).toBeVisible();
    await page.evaluate(() => window.gw.setGeom('line'));
    await expect.poll(() => status(page)).toBe('idle');
    const before = await queries(page);
    await chat(page).click();
    await expect(page.getByText('Viz.GPT')).toHaveCount(2);
    await expect(page.getByTestId('chart-notice')).toHaveCount(0);
    await expect(page.getByTestId('worksheet-status')).toContainText('2 marks');
    await expect(sheet(page).locator('canvas')).toBeVisible();
    await expect(page.locator('.vega-embed canvas')).toBeVisible();
    expect(await queries(page) - before).toBe(2);
    expect(await status(page)).toBe('idle');
    const [saved] = await page.evaluate(() => window.gw.saved());
    expect(saved.layout.renderer).toBe('native');
    expect(saved.config.geoms).toEqual(['line']);
});

test('a native response sizes to its card without rerunning queries or taking over host exports', async ({ page }) => {
    await ask(page, 'native');
    const canvas = sheet(page).locator('canvas');
    await expect(page.getByTestId('worksheet-status')).toContainText('2 marks');
    await expect(canvas).toBeVisible();
    await expect(page.locator('.vega-embed')).toHaveCount(0);
    const width = () => canvas.evaluate(el => el.clientWidth);
    await expect.poll(width).toBeGreaterThan(600);
    await page.setViewportSize({ width: 520, height: 740 });
    await expect.poll(width).toBeLessThan(520);
    expect(await width()).toBeGreaterThan(200);
    await page.getByPlaceholder('Ask question about your data').fill('Make another chart');
    expect(await queries(page)).toBe(1);
    expect(await page.evaluate(async () => (await window.gw.host.exportChart()).images)).toBe(0);
    await editor(page).click();
    await expect.poll(() => status(page)).toBe('idle');
    await expect.poll(() => page.evaluate(async () => (await window.gw.host.exportChart()).images)).toBe(1);
    expect((await page.evaluate(() => window.gw.host.exportChart())).chartType).toBe('worksheet');
});

test('a failed native card retries locally without switching renderers', async ({ page }) => {
    await ask(page, 'native', true);
    const dialog = page.getByRole('dialog').filter({ hasText: 'Computation service' });
    await dialog.getByRole('button', { name: 'Close' }).first().click();
    await expect(page.getByTestId('chart-notice')).toHaveAttribute('data-state', 'failed');
    await expect(page.getByTestId('chart-notice-reason')).toContainText('The data source is offline.');
    await expect(page.locator('.vega-embed')).toHaveCount(0);
    expect(await status(page)).toBe('idle');
    await page.evaluate(() => window.gw.failQueries(false));
    await page.getByTestId('chart-notice-retry').click();
    await expect(page.getByTestId('worksheet-status')).toContainText('2 marks');
    await expect(sheet(page).locator('canvas')).toBeVisible();
    await expect(page.getByTestId('chart-notice')).toHaveCount(0);
    expect(await queries(page)).toBe(2);
});

for (const renderer of ['vega-lite', 'observable-plot']) {
    test(`a ${renderer} response keeps its declared renderer`, async ({ page }) => {
        await ask(page, renderer);
        const chart = renderer === 'vega-lite' ? page.locator('.vega-embed canvas') : page.locator('svg[class^="plot-"], figure[class^="plot-"]');
        await expect(chart.first()).toBeVisible();
        await expect(sheet(page)).toHaveCount(0);
        expect((await page.evaluate(() => window.gw.saved()))[0].layout.renderer).toBe(renderer);
    });
}

test('an unsupported native preview explains the issue before querying', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?chat=native');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await chat(page).click();
    await page.evaluate(() => {
        window.gw.load([{ name: 'No measure', rows: ['Region'], renderer: 'native', geom: 'bar' }]);
        window.gw.setGeom('boxplot');
    });
    await expect(page.getByTestId('chart-notice')).toHaveAttribute('data-state', 'unsupported');
    await expect(page.getByTestId('chart-notice-reason')).toContainText('continuous axis');
    await expect(page.locator('.vega-embed')).toHaveCount(0);
    expect(await queries(page)).toBe(0);
    expect(await status(page)).toBe('idle');
});

test('a late preview query cannot replace the active editor chart or its error state', async ({ page }) => {
    await ask(page, 'native&hold');
    await expect.poll(() => queries(page)).toBe(1);
    await page.evaluate(() => window.gw.load([{ name: 'No measure', rows: ['Region'], renderer: 'native', geom: 'boxplot' }]));
    await editor(page).click();
    await expect(page.getByTestId('chart-notice')).toHaveAttribute('data-state', 'unsupported');
    await expect.poll(() => status(page)).toBe('error');
    await page.evaluate(async () => {
        await window.gw.releaseQueries();
        await new Promise(resolve => requestAnimationFrame(resolve));
    });
    expect(await status(page)).toBe('error');
    await expect(sheet(page)).toHaveCount(0);
    expect((await page.evaluate(() => window.gw.host.exportChart())).images).toBe(0);
});

test('a pre-layout chat response keeps its original preview while an edit uses the host renderer', async ({ page }) => {
    await ask(page, 'legacy');
    await expect(page.locator('.vega-embed canvas')).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
    await editor(page).click();
    await expect(page.getByTestId('worksheet-status')).toContainText('2 marks');
});

test('generated previews retain the host’s explicit Vega default', async ({ page }) => {
    await ask(page, 'inherit&vega');
    await editor(page).click();
    await expect(page.locator('.vega-embed canvas')).toBeVisible();
    await page.evaluate(() => window.gw.setGeom('line'));
    await chat(page).click();
    await expect(page.locator('.vega-embed canvas')).toHaveCount(2);
    await expect(sheet(page)).toHaveCount(0);
    expect((await page.evaluate(() => window.gw.saved()))[0].layout.renderer).toBe('vega-lite');
});

test('a pending map cannot mount the previous Vega chart as a native preview or export its image', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?holdMap');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([
        { name: 'Bars', renderer: 'vega-lite', geom: 'bar', rows: ['Region'], columns: ['Sales'] },
        { name: 'Places', renderer: 'native', map: true },
    ]));
    await expect(page.locator('.vega-embed')).toBeVisible();
    await expect.poll(() => status(page)).toBe('idle');
    const before = await queries(page);
    await page.evaluate(() => { window.gw.host.openChart(1); });
    const pending = () => page.evaluate(n => window.gw.queries().slice(n).map(q => JSON.stringify(q.workflow)), before);
    await expect.poll(pending).toEqual(expect.arrayContaining([expect.stringContaining('"Lat"')]));
    await expect(page.locator('.vega-embed')).toHaveCount(0);
    await expect(sheet(page)).toHaveCount(0);
    expect((await pending()).some(q => q.includes('"Sales"'))).toBe(false);
    expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ images: 0 });
    await page.evaluate(() => window.gw.releaseQueries());
    await expect(page.locator('.leaflet-container')).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
});

test('a native preview receives the same host scales as its editor chart', async ({ page }) => {
    await ask(page, 'native&palette');
    const bars = sheet(page).locator('svg .mark-rect').nth(1).locator('path');
    await expect(bars).toHaveCount(2);
    const count = await queries(page);
    await page.evaluate(() => window.gw.setScales({
        color: { domain: ['East', 'West'], range: ['#114466', '#bb6622'] },
        column: ({ values }) => {
            document.body.dataset.previewValues = JSON.stringify(values);
            return { domain: [0, 100], range: [0, 200] };
        },
    }));
    const values = () => page.evaluate(() => JSON.parse(document.body.dataset.previewValues ?? 'null'));
    await expect.poll(values).toEqual([47, 28]);
    await expect.poll(() => bars.evaluateAll(nodes => nodes.map(n => (n as SVGGraphicsElement).getBBox().width))).toEqual([94, 56]);
    await expect(bars.first()).toHaveCSS('fill', 'rgb(17, 68, 102)');
    await expect(bars.last()).toHaveCSS('fill', 'rgb(187, 102, 34)');
    expect(await queries(page)).toBe(count);
    await page.evaluate(() => { delete document.body.dataset.previewValues; });
    await editor(page).click();
    await expect.poll(values).toEqual([47, 28]);
    await expect.poll(() => status(page)).toBe('idle');
});

test('a chat preview and its editor use the same host color scale', async ({ page }) => {
    await ask(page, 'native&palette');
    const bars = sheet(page).locator('svg .mark-rect').nth(1).locator('path');
    await expect(bars).toHaveCount(2);
    const count = await queries(page);
    await page.evaluate(() => window.gw.setColorScale({ domain: ['East', 'West'], range: ['#114466', '#bb6622'] }));
    await expect(bars.first()).toHaveCSS('fill', 'rgb(17, 68, 102)');
    await expect(bars.last()).toHaveCSS('fill', 'rgb(187, 102, 34)');
    expect(await queries(page)).toBe(count);
    await editor(page).click();
    await expect.poll(() => status(page)).toBe('idle');
    await expect(bars.first()).toHaveCSS('fill', 'rgb(17, 68, 102)');
    await expect(bars.last()).toHaveCSS('fill', 'rgb(187, 102, 34)');
});

test('a preview with an unused field explains the correction without exposing controls for the active chart', async ({ page }) => {
    await ask(page, 'native&chatWarning');
    const warnings = page.getByTestId('worksheet-warnings');
    await expect(sheet(page)).toBeVisible();
    await expect(warnings.getByRole('status')).toContainText('Cost');
    await warnings.getByRole('button', { name: /Details/ }).press('Enter');
    await expect(warnings).toContainText('source chart');
    await expect(warnings.getByRole('button', { name: 'Open chart settings' })).toHaveCount(0);
    await editor(page).click();
    await expect(warnings.getByRole('button', { name: /Details/ })).toBeVisible();
    await warnings.getByRole('button', { name: /Details/ }).press('Enter');
    await expect(warnings.getByRole('button', { name: 'Open chart settings' })).toBeVisible();
});
