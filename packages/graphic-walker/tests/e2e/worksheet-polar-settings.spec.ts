import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

for (const scale of [
    { theta: { rangeMin: 0, rangeMax: 4 }, radius: { rangeMin: 20, rangeMax: 60, domainMax: 30 } },
    { theta: { rangeMin: 0 }, radius: { rangeMax: 50 } },
]) {
    test(`confirming chart settings preserves polar output ranges ${JSON.stringify(scale)}`, async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(scale => window.gw.load([{
            name: 'Sales', geom: 'arc', theta: ['Sales'], radius: ['Cost'], color: ['Category'], renderer: 'native', useSvg: true, scale,
        }]), scale);
        const exported = () => page.evaluate(async () => {
            const chart = await window.gw.host.exportChart();
            const doc = new DOMParser().parseFromString(chart.data, 'image/svg+xml');
            return Array.from(doc.querySelectorAll('path[d*="A"]'), p => p.getAttribute('d'));
        });
        await expect(page.getByTestId('worksheet-scroll')).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const before = await exported();
        expect(before.length).toBeGreaterThan(0);
        await page.evaluate(() => window.gw.openSettings());
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('button', { name: 'Confirm' }).click();
        await expect(dialog).toHaveCount(0);
        const saved = await page.evaluate(() => window.gw.saved()[0].layout.scale);
        expect(saved?.theta).toEqual(scale.theta);
        expect(saved?.radius).toEqual(scale.radius);
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        expect(await exported()).toEqual(before);

        if (scale.radius.domainMax != null) {
            await page.evaluate(() => window.gw.openSettings());
            const maximum = dialog.locator('input[type="number"][value="30"]');
            await maximum.fill('45');
            await dialog.getByRole('button', { name: 'Confirm' }).click();
            await expect(dialog).toHaveCount(0);
            const edited = await page.evaluate(() => window.gw.saved()[0].layout.scale);
            expect(edited?.theta).toEqual(scale.theta);
            expect(edited?.radius).toEqual({ ...scale.radius, domainMax: 45 });
            await expect.poll(exported).not.toEqual(before);
        }
    });
}
