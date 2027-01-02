import { expect, test } from '@playwright/test';

test('the table can scroll within the available height of its container', async ({ page }) => {
    await page.goto('/tests/e2e/issue-501.html?mode=table&fullscreen=1');
    await page.getByLabel('Rows per page').selectOption('100');
    await expect(page.locator('tbody tr')).toHaveCount(100);

    const scrollArea = page.getByRole('table').locator('..');
    await expect(scrollArea).toHaveCSS('max-height', '600px');
    const height = () => scrollArea.evaluate((node) => node.clientHeight);
    const defaultHeight = await height();

    await page.locator('#root').evaluate((node) => node.style.setProperty('--gw-table-max-height', 'none'));
    await expect(scrollArea).toHaveCSS('max-height', 'none');
    await expect.poll(height).toBeGreaterThan(defaultHeight);
    const expandedHeight = await height();

    await page.setViewportSize({ width: 1200, height: 720 });
    await expect.poll(height).toBeLessThan(expandedHeight);
    await expect.poll(() => scrollArea.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0);
});
