import { expect, test, type Locator, type Page } from '@playwright/test';

const CSV = [
    'zip,amount,day,when,year,score,note',
    '02139,"1,200",01/02/2024,,2019,1,a',
    '10001,,03/04/2024,2024-01-05 10:30,2020,2,',
    '94105,"$300",,2024-01-06 11:00,2021,3,c',
    '60601,60,05/06/2024,2024-01-07 12:00,2019,4,d',
    '73301,40,07/08/2024,2024-01-08 13:00,2020,oops,e',
].join('\n');

async function upload(page: Page, name = 'sales.csv', text = CSV): Promise<Locator> {
    await page.goto('/tests/e2e/import-data.html');
    await page.getByRole('button', { name: 'Create Dataset' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
    await expect(dialog.getByRole('button', { name: 'Use This Dataset' })).toBeVisible();
    return dialog;
}

// The first cell of a row is its number.
const column = (dialog: Locator, index: number) => dialog.locator(`tbody tr td:nth-child(${index + 2})`);
const typeOf = (dialog: Locator, index: number) => dialog.getByTestId('data-table-semantic-type').nth(index);

test('a file is read without inventing or losing values', async ({ page }) => {
    const dialog = await upload(page);
    await expect(column(dialog, 0)).toHaveText(['02139', '10001', '94105', '60601', '73301']);
    await expect(column(dialog, 1)).toHaveText(['1200', 'null', '300', '60', '40']);
    await expect(column(dialog, 2).first()).toHaveText(/^2024-01-02/);
    await expect(column(dialog, 3).nth(0)).toHaveText('null');
    await expect(column(dialog, 3).nth(1)).toHaveText('2024-01-05 10:30:00');

    const types = ['nominal', 'quantitative', 'temporal', 'temporal', 'ordinal', 'nominal', 'nominal'];
    for (const [i, type] of types.entries()) await expect(typeOf(dialog, i)).toHaveAttribute('title', type);
});

test('the preview asks about unclear columns and reads them the other way', async ({ page }) => {
    const dialog = await upload(page);
    const notices = dialog.getByTestId('import-notices').getByRole('listitem');
    await expect(notices).toHaveCount(2);

    await notices.filter({ hasText: 'day' }).getByRole('button', { name: 'Read as day/month/year' }).click();
    await expect(column(dialog, 2).first()).toHaveText(/^2024-02-01/);

    await notices.filter({ hasText: 'score' }).getByRole('button', { name: 'Convert to numbers' }).click();
    await expect(column(dialog, 5)).toHaveText(['1', '2', '3', '4', 'null']);
    await expect(typeOf(dialog, 5)).toHaveAttribute('title', 'quantitative');

    await notices.filter({ hasText: 'score' }).getByRole('button', { name: 'Keep as text' }).click();
    await expect(column(dialog, 5)).toHaveText(['1', '2', '3', '4', 'oops']);
});

test('a filter does not outlive the values it was made for, and a dismissed file is forgotten', async ({ page }) => {
    const dialog = await upload(page);
    // the first value in the profile of "score"; this header row has no cell for the row numbers
    await dialog.locator('thead tr').last().locator('th').nth(5).locator('button[aria-pressed]').first().click();
    await expect(column(dialog, 0)).toHaveCount(1);
    await dialog.getByTestId('import-notices').getByRole('button', { name: 'Convert to numbers' }).click();
    await expect(column(dialog, 0)).toHaveCount(5);

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Create Dataset' }).click();
    await expect(dialog.locator('input[type=file]')).toBeAttached();
    await expect(dialog.getByRole('button', { name: 'Use This Dataset' })).toHaveCount(0);
});

test('a type picked in the table header converts the values, and back', async ({ page }) => {
    const dialog = await upload(page);
    await typeOf(dialog, 0).click();
    await page.getByRole('menuitemradio', { name: 'quantitative' }).or(page.getByRole('menuitem', { name: 'quantitative' })).click();
    await expect(column(dialog, 0).first()).toHaveText('2139');
    await typeOf(dialog, 0).click();
    await page.getByRole('menuitemradio', { name: 'nominal' }).or(page.getByRole('menuitem', { name: 'nominal' })).click();
    await expect(column(dialog, 0).first()).toHaveText('02139');
});

test('the imported dataset draws a chart and averages the values that are there', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const dialog = await upload(page);
    await dialog.getByRole('button', { name: 'Use This Dataset' }).click();
    await expect(dialog).toBeHidden();
    await page.waitForFunction(() => window.imported?.meta.length === 7 && window.imported.store()?.dimensions.length);

    const mean = await page.evaluate(async () => {
        const { meta, computation } = window.imported!;
        const field = meta.find((f) => f.name === 'amount')!.fid;
        const [row] = await computation({
            workflow: [{ type: 'view', query: [{ op: 'aggregate', groupBy: [], measures: [{ field, agg: 'mean', asFieldKey: 'mean' }] }] }],
        });
        return row.mean;
    });
    expect(mean).toBe(400);

    await page.evaluate(() => {
        const store = window.imported!.store()!;
        const at = (list: 'dimensions' | 'measures', name: string) => store.currentVis.encodings[list].findIndex((f) => f.name === name);
        store.moveField('dimensions', at('dimensions', 'day'), 'columns', 0);
        store.moveField('measures', at('measures', 'amount'), 'rows', 0);
    });
    await expect(page.locator('canvas, svg.marks, [data-testid=worksheet]').first()).toBeVisible();
    await expect(page.getByText('Oops!')).toHaveCount(0);
    expect(errors).toEqual([]);
});

test('records with missing parts are imported', async ({ page }) => {
    const dialog = await upload(page, 'people.json', JSON.stringify([{ a: 1 }, { a: 2, who: { name: 'Ann' } }, { a: null, who: null }]));
    await expect(column(dialog, 0)).toHaveText(['1', '2', 'null']);
    await expect(column(dialog, 1)).toHaveText(['null', 'Ann', 'null']);
});
