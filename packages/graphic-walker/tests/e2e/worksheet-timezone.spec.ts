import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

test.use({ timezoneId: 'America/Los_Angeles' });

for (const [engine, aggregate] of [['rows', false], ['columnar', true]] as const) {
    test(`worksheet plots equivalent ISO offsets together and keeps their original keys (aggregate = ${aggregate})`, async ({ page }) => {
        // The chart is opened in summer, but the sale was recorded in winter.
        await page.clock.setFixedTime(new Date('2024-07-01T12:00:00Z'));
        await page.goto(`/tests/e2e/native-renderer.html?board-dates=${engine}&iso-offsets=filter`);
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(aggregate => window.gw.load([{
            name: 'Same instant', renderer: 'native', geom: 'point', useSvg: true, aggregate,
            columns: ['Recorded'], rows: ['Cost'], color: ['Region'],
        }]), aggregate);
        const sheet = page.getByTestId('worksheet-scroll');
        const points = sheet.locator('svg g.mark-symbol').first().locator('path');
        await expect(points).toHaveCount(6);
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        // Four explicit offsets, Z and a local date in the field's zone refer to the same instant.
        const xs = await points.evaluateAll(paths => paths.map(path => {
            const rect = path.getBoundingClientRect();
            return rect.x + rect.width / 2;
        }));
        expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(0.01);
        const point = points.first();
        await point.hover();
        await expect(sheet.getByRole('tooltip')).toContainText('14:15');
        await point.click();
        await page.getByText('View Data', { exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.locator('tbody tr td:nth-child(2)')).toHaveText(['2024-02-29 14:15:00']);
        await expect(dialog.locator('tbody tr td:last-child')).toHaveText(['0']);
        expect(await page.evaluate(() => window.gw.selected().Recorded)).toBe('2024-03-01T00:15:00+02:00');
    });
    test(`worksheet preserves a fixed recording clock in the browser DST gap (aggregate = ${aggregate})`, async ({ page }) => {
        await page.clock.setFixedTime(new Date('2024-01-15T12:00:00Z'));
        await page.goto(`/tests/e2e/native-renderer.html?board-dates=${engine}&iso-offsets=dst-gap-filter`);
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(aggregate => window.gw.load([{
            name: 'Fixed recording clock', renderer: 'native', geom: 'point', useSvg: true, aggregate,
            columns: ['Recorded'], rows: ['Cost'], color: ['Region'],
        }]), aggregate);
        const sheet = page.getByTestId('worksheet-scroll');
        const points = sheet.locator('svg g.mark-symbol').first().locator('path');
        await expect(points).toHaveCount(4);
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        // Zoned and unzoned records refer to 07:30 UTC, not the adjacent 08:30 UTC.
        const xs = await points.evaluateAll(paths => paths.map(path => {
            const rect = path.getBoundingClientRect();
            return rect.x + rect.width / 2;
        }));
        expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(0.01);
        const point = points.first();
        await point.click();
        await page.getByText('View Data', { exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.locator('tbody tr td:nth-child(2)')).toHaveText(['2024-03-09 23:30:00']);
        await expect(dialog.locator('tbody tr td:last-child')).toHaveText(['0']);
        expect(await page.evaluate(() => window.gw.selected().Recorded)).toBe('2024-03-10T02:30:00');
    });
}
