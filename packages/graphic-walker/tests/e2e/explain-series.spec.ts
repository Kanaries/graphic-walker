import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

test('Interpret Data explains how to group an entire path and recovers after adding Color', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?series');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    const dialog = page.getByRole('dialog', { name: 'Explain Data' });
    const advice = /Drag a dimension to Color/;
    for (const [geom, grouped] of [['area', true], ['area', false], ['line', false], ['trail', false], ['area', true]] as const) {
        await page.evaluate(({ geom, grouped }) => window.gw.load([{
            name: 'Dated sales', renderer: 'vega-lite', geom, useSvg: true, aggregate: true,
            columns: ['Recorded'], rows: ['Sales'], color: grouped ? ['Region'] : [],
        }]), { geom, grouped });
        const paths = page.locator(`.vega-embed svg .mark-${geom}.role-mark path`);
        await expect(paths).toHaveCount(grouped ? 2 : 1);
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        // A line or trail can have a large bounding box but a very thin painted stroke.
        const point = await paths.first().evaluate(mark => {
            const root = mark.getRootNode() as ShadowRoot;
            const box = mark.getBoundingClientRect();
            for (const fraction of [.5, .3, .7, .2, .8]) {
                const x = Math.round(box.left + fraction * box.width);
                for (let y = Math.ceil(box.top); y < box.bottom; y++) {
                    if (root.elementFromPoint(x, y) === mark) return { x, y };
                }
            }
            throw new Error('The path has no visible hit target');
        });
        await page.mouse.click(point.x, point.y);
        const interpret = page.getByText('Interpret Data', { exact: true });
        await expect(interpret).toBeVisible();
        const queries = await page.evaluate(() => window.gw.queries().length);
        await interpret.click();
        await expect(dialog).toBeVisible();
        const selected = await page.evaluate(() => window.gw.selected());
        if (grouped) {
            expect(selected).toEqual({ Region: expect.stringMatching(/^(East|West)$/) });
            await expect(dialog).toContainText(String(selected.Region));
            await expect(dialog).toHaveAccessibleDescription(String(selected.Region));
            await expect(dialog.getByRole('button', { name: /All ·/ })).toBeVisible();
            await expect(dialog).not.toContainText(advice);
        } else {
            expect(selected).toEqual({});
            await expect(dialog).toHaveAccessibleDescription(advice);
            await expect(dialog).not.toContainText(/East|West|Analyzing|All ·|No significant patterns/);
            await expect(dialog.locator('svg.marks, canvas')).toHaveCount(0);
            expect(await page.evaluate(() => window.gw.queries().length)).toBe(queries);
        }
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
    }
});
