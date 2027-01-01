import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

test('opening Interpret Data preserves the selected integer even past the safe number range', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/tests/e2e/native-renderer.html?bigint-members');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Orders', geom: 'bar', rows: ['Region'], columns: ['Sales'], useSvg: true, renderer: 'native',
    }]));
    const view = page.getByTestId('worksheet-scroll');
    const bars = view.locator('svg .mark-rect').nth(1).locator('path');
    await expect(bars).toHaveCount(2);
    for (const [index, id] of ['9007199254740992', '9007199254740993'].entries()) {
        const start = await page.evaluate(() => window.gw.queries().length);
        await bars.nth(index).click();
        await page.getByText('Interpret Data', { exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText(id);
        await expect.poll(() => page.evaluate(first => window.gw.queries().slice(first).some(query =>
            query.workflow.some(step => step.type === 'filter' && step.filters.some(f =>
                f.fid === 'Region' && f.rule.type === 'one of' && typeof f.rule.value[0] === 'bigint'
                && f.rule.value[0] === window.gw.selected().Region
            ))
        ), start)).toBe(true);
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
    }
    expect(errors).toEqual([]);
});
