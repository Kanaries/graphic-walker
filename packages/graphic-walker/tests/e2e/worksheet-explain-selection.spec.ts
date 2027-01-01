import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

for (const [fixture, ids] of [
    ['bigint-members', ['9007199254740992', '9007199254740993']],
    ['millisecond-members', ['1970-01-01T00:00:00.001Z', '1970-01-01T00:00:00.002Z']],
] as const) test('opening Interpret Data preserves the selected member for ' + fixture, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/tests/e2e/native-renderer.html?' + fixture);
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Orders', geom: 'bar', rows: ['Region'], columns: ['Sales'], useSvg: true, renderer: 'native',
    }]));
    const view = page.getByTestId('worksheet-scroll');
    const bars = view.locator('svg .mark-rect').nth(1).locator('path');
    await expect(bars).toHaveCount(2);
    for (const [index, id] of ids.entries()) {
        const start = await page.evaluate(() => window.gw.queries().length);
        await bars.nth(index).click();
        await page.getByText('Interpret Data', { exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText(id);
        await expect.poll(() => page.evaluate(({ start, id }) => window.gw.queries().slice(start).some(query =>
            query.workflow.some(step => step.type === 'filter' && step.filters.some(f => {
                if (f.fid !== 'Region' || f.rule.type !== 'one of') return false;
                const value = f.rule.value[0];
                return value instanceof Date ? value.toJSON() === id : typeof value === 'bigint' && String(value) === id;
            }))
        ), { start, id })).toBe(true);
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
    }
    expect(errors).toEqual([]);
});
