import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

for (const renderer of ['native', 'vega-lite'] as const) for (const geom of ['point', 'bar']) {
    test(`Interpret Data skips ungrouped raw ${geom} marks in ${renderer}`, async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(({ renderer, geom }) => window.gw.load([{
            name: 'Raw sales', renderer, geom, aggregate: false, useSvg: true,
            rows: geom === 'point' ? ['Cost'] : [], columns: ['Sales'],
        }]), { renderer, geom });
        const layer = geom === 'point' ? '.mark-symbol' : '.mark-rect';
        const marks = renderer === 'native'
            ? page.getByTestId('worksheet-scroll').locator(`svg ${layer} path[aria-label]`)
            : page.locator(`.vega-embed svg ${layer}.role-mark path`);
        await expect(marks).toHaveCount(7);
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        await marks.first().click();
        const selected = await page.evaluate(() => window.gw.selected());
        expect(selected).toEqual(geom === 'point' ? { Sales: expect.any(Number), Cost: expect.any(Number) } : { Sales: expect.any(Number) });
        const start = await page.evaluate(() => window.gw.queries().length);
        await page.getByText('Interpret Data', { exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Explain Data', exact: true });
        await expect(dialog).toHaveAccessibleDescription(/Drag a dimension to Color/);
        await expect(dialog).not.toContainText(/Analyzing|All ·|No significant patterns/);
        expect(await page.evaluate(() => window.gw.queries().length)).toBe(start);
        expect(await page.evaluate(() => window.gw.selected())).toEqual(selected);
    });
}
