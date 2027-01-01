import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

const object = '{"id":1}';
const fixtures = [
    ['vega-lite', 'explain-members', [
        [10, { id: 1 }, object],
        [20, object, JSON.stringify(object)],
        [8, [], '[]'],
        [9, '[]', '"[]"'],
        [6, '"[]"', JSON.stringify('"[]"')],
        [15, '', '""'],
        [7, null, '(Empty)'],
    ]],
    ['native', 'typed-members', [
        [18, [1, 2], '[1,2]'],
        [20, '[1,2]', '"[1,2]"'],
        [16, null, '(Empty)'],
        [6, 'null', 'null'],
        [15, 'East', 'East'],
    ]],
] as const;

for (const [renderer, fixture, groups] of fixtures) test(`Interpret Data labels ${renderer} members without quoting the filters`, async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?' + fixture);
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(renderer => window.gw.load([{
        name: 'Groups', renderer, geom: 'bar', useSvg: true, rows: ['Region'], columns: ['Sales'],
    }]), renderer);
    const bars = renderer === 'native' ? page.getByTestId('worksheet-scroll').locator('svg .mark-rect').nth(1).locator('path')
        : page.locator('.vega-embed svg .mark-rect.role-mark path');
    await expect(bars).toHaveCount(groups.length);
    const dialog = page.getByRole('dialog', { name: 'Explain Data', exact: true });
    for (const [sales, value, label] of groups) {
        const start = await page.evaluate(() => window.gw.queries().length);
        await bars.and(page.locator(`[aria-label*="sum(Sales): ${sales}"]`)).click();
        await page.getByText('Interpret Data', { exact: true }).click();
        await expect(dialog.getByText(label, { exact: true })).toBeVisible();
        await expect(dialog).toHaveAccessibleDescription(label);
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
