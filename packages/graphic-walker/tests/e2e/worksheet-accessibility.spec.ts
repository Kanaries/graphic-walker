import { expect, test, type Page } from '@playwright/test';
import type {} from './native-renderer.fixture';

async function bars(page: Page, query = '') {
    await page.goto('/tests/e2e/native-renderer.html?viewer' + query);
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Sales by region', renderer: 'native', geom: 'bar', rows: ['Region'], columns: ['Sales'], useSvg: true,
    }]));
    const view = page.getByTestId('worksheet-scroll');
    await expect(view.locator('svg')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    return view.locator('[role="graphics-document"]');
}

test('switching renderers keeps the worksheet name and restores SVG mark descriptions without exposing them in exports', async ({ page }) => {
    const chart = await bars(page);
    const marks = chart.locator('svg [role="graphics-symbol"][aria-label]');
    const title = 'Worksheet chart, 1 visible pane.';
    const values = ['Region: East\nsum(Sales): 47', 'Region: West\nsum(Sales): 28'];
    await expect(chart).toHaveAttribute('aria-label', title);
    await expect(marks).toHaveCount(2);
    await expect(marks.first()).toHaveAttribute('aria-label', values[0]);
    const original = await page.evaluate(async () => (await window.gw.host.exportChart()).data);
    await marks.first().click();
    await expect.poll(() => page.evaluate(() => window.gw.selected().Region)).toBe('East');
    for (const svg of [false, true]) {
        await page.evaluate(svg => window.gw.setDisplay('useSvg', svg), svg);
        await expect(chart.locator(svg ? 'svg' : 'canvas')).toBeVisible();
        await expect(chart).toHaveAttribute('aria-label', title);
        await expect(marks).toHaveCount(svg ? 2 : 0);
    }
    expect(await marks.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))).toEqual(values);
    const { data } = await page.evaluate(() => window.gw.host.exportChart());
    expect(data).toBe(original);
    expect(data).toContain('<svg');
    expect(data).not.toMatch(/aria-label=|Region: East|selection|tooltip/);
});

test('the worksheet names the current data after a scroll and has no marks for an empty result', async ({ page }) => {
    const chart = await bars(page, '&long');
    const member = (n: number) => chart.locator(`svg [aria-label*="Member ${n}"]`);
    await expect(member(100)).toHaveCount(1);
    await expect(member(179)).toHaveCount(0);
    await page.getByTestId('worksheet-scroll').evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(member(179)).toHaveCount(1);
    await expect(member(100)).toHaveCount(0);
    const empty = await bars(page, '&no-data');
    await expect(empty).toHaveAttribute('aria-label', 'Worksheet chart, 0 visible panes.');
    await expect(empty.locator('svg [aria-label]')).toHaveCount(0);
});
