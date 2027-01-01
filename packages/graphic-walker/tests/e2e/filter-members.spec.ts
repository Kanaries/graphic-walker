import { expect, test } from '@playwright/test';
import { openFilterDialog, selectTab } from './issue-501.helpers';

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
