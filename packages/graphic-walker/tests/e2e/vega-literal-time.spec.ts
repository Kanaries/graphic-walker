import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

for (const timezoneId of ['UTC', 'Asia/Shanghai']) test.describe(timezoneId, () => {
    test.use({ timezoneId });

    test('selecting a joined date on the time axis opens the original orders', async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html?dateOnly&dottedDate');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(() => window.gw.load([{
            name: 'Orders by date', renderer: 'vega-lite', geom: 'circle', useSvg: true, aggregate: true,
            columns: ['orders.date'], rows: ['Sales'],
        }]));
        const points = page.locator('.vega-embed svg .mark-symbol.role-mark path');
        await expect(points).toHaveCount(2);
        await page.locator('.vega-embed svg .mark-symbol.role-mark path[aria-label*="sum(Sales): 30"]').click();
        await page.getByText('View Data', { exact: true }).click();
        await expect.poll(() => page.evaluate(() => window.gw.selected())).toMatchObject({ 'orders.date': '2024-01-05' });
        const rows = page.getByRole('dialog').locator('tbody tr');
        await expect(rows).toHaveCount(2);
        await expect(rows.filter({ hasText: 'East' })).toHaveCount(2);
    });
});
