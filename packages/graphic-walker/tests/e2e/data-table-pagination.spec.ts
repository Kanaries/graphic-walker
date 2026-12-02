import { expect, test } from '@playwright/test';

test('jumping and changing page size keeps the table, row numbers and footer in sync', async ({ page }) => {
    await page.goto('/tests/e2e/issue-501.html?mode=table&fullscreen=1');
    const size = page.getByLabel('Rows per page');
    const jump = page.getByLabel('Go to page', { exact: true });
    const go = page.getByRole('button', { name: 'Go', exact: true });
    const rows = page.locator('tbody tr');

    async function expectRows(from: number, to: number) {
        await expect(rows).toHaveCount(to - from + 1);
        await expect(rows.first().getByRole('cell').first()).toHaveText(String(from));
        // The fixture's Amount column is seven times the one-based row number.
        await expect(rows.first().getByRole('cell').last()).toHaveText(String(from * 7));
        await expect(rows.last().getByRole('cell').last()).toHaveText(String(to * 7));
        await expect(page.getByText(`${from}–${to} of 120`, { exact: true })).toBeVisible();
    }

    await expectRows(1, 7);
    await expect(size).toHaveValue('7');
    await expect(size.getByRole('option')).toHaveText(['7', '10', '25', '50', '100']);
    await expect(page.getByRole('button', { name: 'Previous' })).toBeDisabled();

    await jump.fill('13');
    await jump.press('Enter');
    await expectRows(85, 91);

    for (const invalid of ['', '0', '1.5', '19', 'abc']) {
        await jump.fill(invalid);
        await expect(go).toBeDisabled();
        await jump.press('Enter');
        await expectRows(85, 91);
    }

    await size.selectOption('25');
    await expectRows(76, 100);
    await expect(page.getByRole('button', { name: '4', exact: true })).toHaveAttribute('aria-current', 'page');

    await jump.fill('5');
    await go.click();
    await expectRows(101, 120);
    await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled();

    await size.selectOption('7');
    await expectRows(99, 105);
    await page.getByRole('button', { name: 'Next' }).click();
    await expectRows(106, 112);
    await page.getByRole('button', { name: 'Previous' }).click();
    await expectRows(99, 105);
});
