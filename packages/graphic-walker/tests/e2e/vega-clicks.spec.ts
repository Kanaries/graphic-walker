import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

for (const surface of ['svg', 'canvas']) {
    test(`Vega opens View Data for the first and subsequent bar clicks (${surface})`, async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(() => window.gw.load([{
            name: 'By region', renderer: 'vega-lite', geom: 'bar', useSvg: true, aggregate: true,
            columns: ['Sales'], rows: ['Region'], color: ['Category'],
        }]));
        // Locate both bars on the identical SVG layout, then hit the requested surface.
        const bars = page.locator('.vega-embed svg .mark-rect.role-mark path');
        await expect(bars).toHaveCount(4);
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const positions = await bars.evaluateAll(paths => paths.map(path => {
            const rect = path.getBoundingClientRect();
            const origin = path.closest('svg')!.getBoundingClientRect();
            return { x: rect.x + rect.width / 2 - origin.x, y: rect.y + rect.height / 2 - origin.y };
        }));
        if (surface === 'canvas') await page.evaluate(() => window.gw.setDisplay('useSvg', false));
        const view = page.locator('.vega-embed ' + surface);
        await expect(view).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const dialog = page.getByRole('dialog');
        for (const [index, region, category, count] of [[0, 'East', 'A', 3], [3, 'West', 'B', 1]] as const) {
            await view.click({ position: positions[index] });
            await page.getByText('View Data', { exact: true }).click();
            const orders = dialog.locator('tbody tr');
            await expect(orders).toHaveCount(count);
            await expect(orders.filter({ hasText: region })).toHaveCount(count);
            await expect.poll(() => page.evaluate(() => window.gw.selected())).toMatchObject({ Region: region, Category: category });
            await page.keyboard.press('Escape');
            await expect(dialog).toBeHidden();
        }
    });
}

test('selection matches literal headers even when a path parser would drop punctuation', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?punctuation');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Orders', renderer: 'vega-lite', geom: 'bar', useSvg: true, aggregate: true,
        columns: ['Sales'], rows: ['No.'], color: ['a..b'],
    }]));
    const bars = page.locator('.vega-embed svg .mark-rect.role-mark path');
    await expect(bars).toHaveCount(4);
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    await bars.first().click();
    await page.getByText('View Data', { exact: true }).click();
    await expect(page.getByRole('dialog').locator('tbody tr')).toHaveCount(3);
    await expect.poll(() => page.evaluate(() => window.gw.selected())).toMatchObject({ 'No.': 'East', 'a..b': 'A' });
});

test('clicking a coloured line keeps its facet and all positions in that series', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Sales', renderer: 'vega-lite', geom: 'line', useSvg: true, aggregate: true,
        rows: ['Region', 'Sales'], columns: ['Subcategory'], color: ['Category'],
    }]));
    const paths = page.locator('.vega-embed svg .mark-line.role-mark path');
    await expect(paths.first()).toBeAttached();
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    const point = await paths.evaluateAll(nodes => {
        const path = (nodes as SVGPathElement[]).find(node => node.getTotalLength() > 1)!;
        const p = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()!);
        return { x: p.x, y: p.y };
    });
    await page.mouse.click(point.x, point.y);
    await page.getByText('View Data', { exact: true }).click();
    const orders = page.getByRole('dialog').locator('tbody tr');
    await expect(orders).toHaveCount(3);
    await expect(orders.filter({ hasText: 'East' })).toHaveCount(3);
    await expect.poll(() => page.evaluate(() => window.gw.selected())).toEqual({ Region: 'East', Category: 'A' });
});
