import { expect, test } from '@playwright/test';
import { openFilterDialog, selectTab } from './issue-501.helpers';
import type {} from './native-renderer.fixture';

test('a profile filter can select and clear an object containing a BigInt', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?nested-members');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await selectTab(page, 'Data');
    const rows = page.locator('tbody tr');
    await expect(rows).toHaveCount(7);
    const profile = page.locator('thead tr').last().locator('th').first().locator('button[aria-pressed]').first();
    await profile.click();
    await expect(rows).toHaveCount(4);
    await expect(profile).toHaveAttribute('aria-pressed', 'true');
    await profile.click();
    await expect(rows).toHaveCount(7);
});

for (const renderer of ['native', 'vega-lite'] as const) {
    for (const include of [true, false]) test(`${renderer} can ${include ? 'include' : 'exclude'} a BigInt object in a shelf filter`, async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html?nested-members');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(renderer => window.gw.load([{
            name: 'Filtered orders', geom: 'bar', rows: ['Category'], columns: ['Sales'], useSvg: true, renderer,
        }]), renderer);
        const bars = renderer === 'native' ? page.getByTestId('worksheet-scroll').locator('svg .mark-rect').nth(1).locator('path')
            : page.locator('.vega-embed svg .mark-rect.role-mark path');
        await expect(bars).toHaveCount(2);
        const pill = page.locator('div.output');
        await pill.click();
        const dialog = page.getByRole('dialog');
        if (include) await dialog.getByRole('button', { name: 'Unselect All' }).click();
        const bigint = dialog.getByRole('checkbox', { name: / 4$/ });
        const text = dialog.getByRole('checkbox', { name: / 3$/ });
        const save = dialog.getByRole('button', { name: 'Confirm' });
        await bigint.click();
        await save.click();
        await expect(pill).toContainText(`${include ? 'oneOf' : 'notIn'}: [{"id":"BigInt(1)"}]`);
        await expect(bars).toHaveCount(1);
        await expect(bars).toHaveAttribute('aria-label', include ? /Category: East/ : /Category: West/);
        expect(await page.evaluate(() => window.gw.queries().some(query =>
            query.workflow.some(step => step.type === 'filter' && step.filters.some(f =>
                f.fid === 'Region' && (f.rule.type === 'one of' || f.rule.type === 'not in') && f.rule.value[0]?.id === BigInt(1)
            ))
        ))).toBe(true);
        await pill.click();
        await expect(bigint).toBeChecked({ checked: include });
        await expect(text).toBeChecked({ checked: !include });
        await bigint.click();
        await text.click();
        await save.click();
        await expect(pill).toContainText('{"id":"1n"}');
        await expect(bars).toHaveCount(1);
        await expect(bars).toHaveAttribute('aria-label', include ? /Category: West/ : /Category: East/);
    });
}

for (const include of [true, false]) {
    test(`a saved ${include ? 'one of' : 'not in'} filter can remove a bin after its values are refetched`, async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html?typed-members');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await selectTab(page, 'Data');
        const host = page.locator('#root > div');
        const rows = host.locator('tbody tr');
        await expect(rows).toHaveCount(7);
        const dialog = await openFilterDialog(page, host);
        const bin = dialog.locator('[role=checkbox][title="1,2"]');
        const text = dialog.locator('[role=checkbox][title="[1,2]"]');
        const save = dialog.getByRole('button', { name: 'Confirm' });
        const totals = (members: number) => dialog.getByText(`${members} items selected`, { exact: true }).locator('+ label');
        await expect(bin).toBeChecked();
        if (include) await dialog.getByRole('button', { name: 'Unselect All' }).click();
        await bin.click();
        await text.click();
        await expect(totals(include ? 2 : 3)).toHaveText(include ? '3' : '4');
        await save.click();
        await expect(rows).toHaveCount(include ? 3 : 4);

        await openFilterDialog(page, host);
        await expect(bin).toBeChecked({ checked: include });
        await expect(totals(include ? 2 : 3)).toHaveText(include ? '3' : '4');
        await bin.click();
        await expect(bin).toBeChecked({ checked: !include });
        await expect(text).toBeChecked({ checked: include });
        await expect(totals(include ? 1 : 4)).toHaveText(include ? '1' : '6');
        await save.click();
        await expect(rows).toHaveCount(include ? 1 : 6);
        if (include) await expect(rows).toContainText('[1,2]');
    });
}

test('the null checkbox and its literal label remain independent', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?typed-members');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await selectTab(page, 'Data');
    const host = page.locator('#root > div');
    const rows = host.locator('tbody tr');
    await expect(rows).toHaveCount(7);
    const dialog = await openFilterDialog(page, host);
    const missing = dialog.getByRole('checkbox', { name: 'null 2', exact: true });
    const text = dialog.getByRole('checkbox', { name: 'null 1', exact: true });
    await expect(missing).toBeChecked();
    await dialog.getByRole('button', { name: 'Unselect All' }).click();
    await text.click();
    await expect(missing).not.toBeChecked();
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('null');
});

test('changing a saved filter between members with the same JSON refreshes the native chart', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?cache-members');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Typed filters', geom: 'bar', rows: ['Category'], columns: ['Sales'], useSvg: true, renderer: 'native',
    }]));
    const bars = page.getByTestId('worksheet-scroll').locator('svg .mark-rect').nth(1).locator('path');
    await expect(bars).toHaveCount(7);
    const members = [null, NaN, Infinity, -Infinity, new Date(1), new Date(1).toISOString()];
    for (const [index, value] of members.entries()) {
        await page.evaluate(v => window.gw.setMember(v), value);
        await expect(bars).toHaveCount(1);
        await expect(bars).toHaveAttribute('aria-label', new RegExp('Category: choice-' + index));
    }
});
