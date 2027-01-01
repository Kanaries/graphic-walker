import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

test('Interpret Data distinguishes structured members from their literal titles without quoting the filters', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?explain-members');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Groups', renderer: 'vega-lite', geom: 'bar', useSvg: true, rows: ['Region'], columns: ['Sales'],
    }]));
    const bars = page.locator('.vega-embed svg .mark-rect.role-mark path');
    await expect(bars).toHaveCount(7);
    const dialog = page.getByRole('dialog', { name: 'Explain Data' });
    const object = '{"id":1}';
    for (const [sales, value, label] of [
        [10, { id: 1 }, object],
        [20, object, JSON.stringify(object)],
        [8, [], '[]'],
        [9, '[]', '"[]"'],
        [6, '"[]"', JSON.stringify('"[]"')],
        [15, '', '""'],
        [7, null, '(Empty)'],
    ] as const) {
        const start = await page.evaluate(() => window.gw.queries().length);
        await bars.and(page.locator(`[aria-label*="sum(Sales): ${sales};"]`)).click();
        await page.getByText('Interpret Data', { exact: true }).click();
        await expect(dialog.getByText(label, { exact: true })).toBeVisible();
        expect(await page.evaluate(() => window.gw.selected().Region)).toEqual(value);
        await expect.poll(() => page.evaluate(start => window.gw.queries().slice(start).flatMap(query =>
            query.workflow.flatMap(step => step.type === 'filter' ? step.filters.flatMap(f =>
                f.fid === 'Region' && f.rule.type === 'one of' ? [f.rule.value] : []
            ) : [])
        ), start)).toContainEqual([value]);
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
    }
});
