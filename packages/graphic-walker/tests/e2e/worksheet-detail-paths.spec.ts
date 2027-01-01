import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

for (const geom of ['line', 'auto', 'trail']) {
    test(`${geom} can split an existing path by Details, save it and restore the original`, async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html?dates');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(geom => window.gw.load([{
            name: 'Orders', geom, columns: ['Date'], rows: ['Sales'], details: ['Region'], useSvg: true,
        }]), geom);
        const split = page.getByRole('checkbox', { name: 'Split paths by Details' });
        const paths = page.getByTestId('worksheet-scroll').locator(`svg .mark-path path[d*="${geom === 'trail' ? 'C' : 'L'}"]`);
        await expect(split).not.toBeChecked();
        await expect(paths).not.toHaveCount(0);
        const combined = await paths.count();
        await split.check();
        await expect(paths).toHaveCount(combined + 1);
        expect(await page.evaluate(() => window.gw.saved()[0].layout.splitPathsByDetails)).toBe(true);
        await page.evaluate(() => window.gw.setRenderer('vega-lite'));
        await expect(split).toHaveCount(0);
        await page.evaluate(() => window.gw.setRenderer('native'));
        await expect(split).toBeChecked();
        await expect(paths).toHaveCount(combined + 1);
        await split.uncheck();
        await expect(paths).toHaveCount(combined);
    });
}
