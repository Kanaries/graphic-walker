import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

for (const aggregate of [false, true]) {
    test(`trail paths export, and vertices keep their own tooltips and selection, aggregate = ${aggregate}`, async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html?dates');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(aggregate => window.gw.load([{
            name: 'History', geom: 'trail', columns: ['Date'], rows: ['Sales'], color: ['Region'],
            sizeFields: ['Cost'], useSvg: true, aggregate,
        }]), aggregate);
        const view = page.getByTestId('worksheet-scroll');
        const svg = view.locator('svg');
        await expect(svg).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const paths = svg.locator('.mark-path path[d*="C"]');
        await expect(paths).toHaveCount(2);
        expect(new Set(await paths.evaluateAll(nodes => nodes.map(n => n.getAttribute('fill')))).size).toBe(2);
        const vertices = svg.locator('.mark-symbol path[fill="transparent"]');
        await expect(vertices).toHaveCount(7);
        const position = await vertices.nth(1).evaluate(mark => {
            const frame = mark.closest('svg')!.getBoundingClientRect();
            const box = mark.getBoundingClientRect();
            return { x: box.x - frame.x + box.width / 2, y: box.y - frame.y + box.height / 2 };
        });
        const sales = aggregate ? 'sum(Sales): 20' : 'Sales: 20';
        await svg.hover({ position });
        await expect(view.getByRole('tooltip')).toContainText(sales);
        await expect(view.getByRole('tooltip')).toContainText(aggregate ? 'sum(Cost): 9' : 'Cost: 9');
        const image = await page.evaluate(() => window.gw.host.exportChart());
        expect(image.chartType).toBe('worksheet');
        expect(image.data).toMatch(/<path[^>]+d="M[^"]*C/);
        expect(image.data).not.toMatch(/NaN|Infinity/);
        await page.evaluate(() => window.gw.setDisplay('useSvg', false));
        const canvas = view.locator('canvas');
        await expect(canvas).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const png = await page.evaluate(async () => (await window.gw.host.exportResult('data-url')).charts[0].data);
        expect(png).toMatch(/^data:image\/png;base64,/);
        await canvas.hover({ position });
        await expect(view.getByRole('tooltip')).toContainText(sales);
        await canvas.click({ position });
        await expect.poll(() => page.evaluate(() => window.gw.selected())).toMatchObject({ Region: 'East', Date: Date.UTC(2024, 1, 1) });
        await expect(page.getByText('View Data', { exact: true })).toBeVisible();
    });
}
