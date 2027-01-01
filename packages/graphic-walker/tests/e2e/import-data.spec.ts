import { expect, test, type Locator, type Page } from '@playwright/test';
import { waitForAnimations } from './issue-501.helpers';
import legacy from '../fixtures/spec-compat/stoinfo-old.input.json';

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
    // The centered dialog can move after the buttons appear. Let the
    // independent row and count queries populate the preview before clicking.
    await expect(dialog.locator('tbody[aria-busy="false"] tr').first()).toBeVisible();
    await expect(dialog.getByRole('navigation', { name: 'Pagination' })).toBeVisible();
    await waitForAnimations(dialog);
    return dialog;
}

// The first cell of a row is its number.
const column = (dialog: Locator, index: number) => dialog.locator(`tbody tr td:nth-child(${index + 2})`);
const typeOf = (dialog: Locator, index: number) => dialog.getByTestId('data-table-semantic-type').nth(index);

test('a legacy notebook with charts only on the second dataset opens and switches both ways', async ({ page }) => {
    const notebook = {
        ...legacy,
        datasets: [
            { id: 'meta-city', name: 'Cities', dsId: 'cities', rawFields: [{ fid: 'city', name: 'City', semanticType: 'nominal', analyticType: 'dimension' }] },
            ...legacy.datasets,
        ],
        dataSources: [{ id: 'cities', data: [{ city: 'Paris' }] }, ...legacy.dataSources],
    };
    await page.goto('/tests/e2e/import-data.html');
    await page.locator('input[type=file]').setInputFiles({ name: 'notebook.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(notebook)) });
    const chart = () => page.evaluate(() => {
        const current = window.imported?.store()?.vizList[0];
        return current && { visId: current.visId, field: current.encodings.dimensions[0]?.fid };
    });
    await expect.poll(async () => (await chart())?.field).toBe('city');
    const placeholderId = (await chart())!.visId;
    await page.getByRole('combobox').filter({ hasText: 'Cities' }).click();
    await page.getByRole('option', { name: 'Sales Dataset' }).click();
    await expect.poll(async () => (await chart())?.visId).toBe('gw-old-app-chart');
    await expect(page.getByTestId('worksheet-scroll')).toBeVisible();
    await page.getByRole('combobox').filter({ hasText: 'Sales Dataset' }).click();
    await page.getByRole('option', { name: 'Cities' }).click();
    await expect.poll(async () => (await chart())?.visId).toBe(placeholderId);
});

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

test('a file large enough for the engine is read by the same rules, and again for another type', async ({ page }) => {
    // More than 8 MB. The value that decides on a column can be the last one.
    const rowCount = 150_000;
    const filler = 'x'.repeat(40);
    const lines = Array.from({ length: rowCount }, (_, i) => {
        const zip = i === rowCount - 1 ? '02139' : String(10001 + (i % 80000));
        const amount = i % 3 === 0 ? 'NA' : `"1,${200 + (i % 2)}"`;
        return `${zip},${amount},0${1 + (i % 2)}/03/2024,${filler}`;
    });
    const dialog = await upload(page, 'large.csv', ['zip,amount,day,note', ...lines].join('\n'));
    await expect(dialog.getByText('150,000 rows · 4 fields')).toBeVisible();
    await expect(column(dialog, 0).first()).toHaveText('10001');
    await expect(column(dialog, 1).nth(0)).toHaveText('null');
    await expect(column(dialog, 1).nth(1)).toHaveText('1201');
    await expect(column(dialog, 2).first()).toHaveText(/^2024-01-03/);
    for (const [i, type] of ['nominal', 'quantitative', 'temporal', 'nominal'].entries()) await expect(typeOf(dialog, i)).toHaveAttribute('title', type);

    await dialog.getByTestId('import-notices').getByRole('button', { name: 'Read as day/month/year' }).click();
    await expect(column(dialog, 2).first()).toHaveText(/^2024-03-01/);
    await typeOf(dialog, 1).click();
    await page.getByRole('menuitemradio', { name: 'nominal' }).or(page.getByRole('menuitem', { name: 'nominal' })).click();
    await expect(column(dialog, 1).nth(1)).toHaveText('1,201');
    await expect(column(dialog, 2).first()).toHaveText(/^2024-03-01/);
    await typeOf(dialog, 1).click();
    await page.getByRole('menuitemradio', { name: 'quantitative' }).or(page.getByRole('menuitem', { name: 'quantitative' })).click();
    await expect(column(dialog, 1).nth(1)).toHaveText('1201');
    await expect(dialog.getByRole('alert')).toHaveCount(0);

    await dialog.getByRole('button', { name: 'Use This Dataset' }).click();
    await expect(dialog).toBeHidden();
    const [amount] = await page.evaluate(async () => {
        const measures = (['mean', 'count'] as const).map((agg) => ({ field: 'gwc_1', agg, asFieldKey: agg }));
        return window.imported!.computation({ workflow: [{ type: 'view', query: [{ op: 'aggregate', groupBy: [], measures }] }] });
    });
    expect(amount).toEqual({ mean: 1200.5, count: rowCount });
});
