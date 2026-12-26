import { writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { IDataQueryPayload } from '../../src/interfaces';
import { COLUMNS, REGIONS, salesCsv, unitsByRegion } from './large-dataset.data';

// Files and rows large enough for the columnar engine, in its real worker and with the real IndexedDB of the browser.

const LARGE_FILE_SIZE = 8 * 1024 * 1024;

async function open(page: Page) {
    await page.goto('/tests/e2e/large-dataset.html');
    await expect(page.getByRole('button', { name: 'Create Dataset' })).toBeVisible();
}
const dialog = (page: Page) => page.getByRole('dialog', { name: 'New Data Source' });
const dropZone = (page: Page) => dialog(page).getByRole('button', { name: 'Drop your CSV or JSON file here' });
const useData = (page: Page) => dialog(page).getByRole('button', { name: 'Use This Dataset' });

async function openDialog(page: Page) {
    await page.getByRole('button', { name: 'Create Dataset' }).click();
    await expect(dropZone(page)).toBeVisible();
}
const upload = (page: Page, file: Parameters<ReturnType<Page['locator']>['setInputFiles']>[0]) =>
    dialog(page).locator('input[type="file"]').setInputFiles(file);
const csvFile = (name: string, rowCount: number) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(salesCsv(rowCount)) });

test('a large CSV file goes through the upload dialog into a chart', async ({ page }) => {
    const rowCount = 170_000;
    const file = csvFile('sales.csv', rowCount);
    expect(file.buffer.length).toBeGreaterThan(LARGE_FILE_SIZE);
    await open(page);
    await openDialog(page);
    await upload(page, file);

    await expect(dialog(page).getByText(`170,000 rows · ${COLUMNS.length} fields`)).toBeVisible();
    await expect(dialog(page).getByRole('textbox', { name: 'Dataset Name' })).toHaveValue('sales');
    const firstRow = dialog(page).locator('tbody tr').first();
    await expect(firstRow).toContainText('sale-00000000');
    await expect(firstRow).toContainText('München');
    // One worker read the file and answers all queries of the preview. Rows would take one for every step of a query.
    expect(await page.evaluate(() => window.large.workersStarted())).toBe(1);

    await useData(page).click();
    await expect(dialog(page)).toHaveCount(0);
    const editor = page.getByTestId('editor');
    await expect(editor).toHaveAttribute('data-dataset', 'sales');
    await expect(editor).toHaveAttribute('data-fields', COLUMNS.join());

    await expect
        .poll(() =>
            page
                .evaluate(() => window.large.drawBars('Region', 'Units'))
                .then(
                    () => true,
                    () => false,
                ),
        )
        .toBe(true);
    const bars = editor.locator('.vega-embed svg [aria-roledescription="bar"]');
    await expect(bars).toHaveCount(REGIONS.length);
    const labels = await bars.evaluateAll((marks) => marks.map((mark) => mark.getAttribute('aria-label')));
    const drawn = labels.map((label) => /Region: (\w+); .*?: ([\d,]+)/.exec(label ?? '')?.slice(1) ?? [label]);
    expect(Object.fromEntries(drawn.map(([region, total]) => [region, Number(total!.replace(/,/g, ''))]))).toEqual(unitsByRegion(rowCount));
});

test('queries on many rows give the same results as the row operators', async ({ page }) => {
    const view = (query: object) => ({ type: 'view', query: [query] });
    const queries = [
        { workflow: [], offset: 45_000, limit: 20 },
        {
            workflow: [
                view({
                    op: 'aggregate',
                    groupBy: ['Region', 'City'],
                    measures: ['sum', 'mean', 'count', 'min', 'max', 'median', 'stdev', 'variance', 'distinctCount'].map((agg) => ({
                        field: 'Price',
                        agg,
                        asFieldKey: agg,
                    })),
                }),
                { type: 'sort', by: ['sum'], sort: 'descending' },
            ],
        },
        {
            workflow: [
                {
                    type: 'filter',
                    filters: [
                        { fid: 'City', rule: { type: 'not in', value: ['Łódź'] } },
                        { fid: 'Price', rule: { type: 'range', value: [100, 750.5] } },
                    ],
                },
                {
                    type: 'transform',
                    transform: [
                        {
                            key: 'month',
                            expression: {
                                op: 'dateTimeDrill',
                                as: 'month',
                                params: [
                                    { type: 'field', value: 'Day' },
                                    { type: 'value', value: 'month' },
                                ],
                            },
                        },
                        { key: 'revenue', expression: { op: 'expr', as: 'revenue', params: [{ type: 'sql', value: '"Price" * "Units"' }] } },
                        { key: 'bucket', expression: { op: 'bin', as: 'bucket', num: 5, params: [{ type: 'field', value: 'Price' }] } },
                    ],
                },
                view({ op: 'aggregate', groupBy: ['month', 'bucket'], measures: [{ field: 'revenue', agg: 'sum', asFieldKey: 'total' }] }),
            ],
        },
        // Rows without units show how each kind of missing value is treated.
        { workflow: [view({ op: 'aggregate', groupBy: ['Units'], measures: [{ field: '*', agg: 'count', asFieldKey: 'rows' }] })] },
        { workflow: [{ type: 'sort', by: ['Units', 'Id'], sort: 'ascending' }], offset: 3000, limit: 50 },
        { workflow: [{ type: 'sort', by: ['Units'], sort: 'descending' }], limit: 50 },
    ] as IDataQueryPayload[];
    await open(page);
    const { rows, auto, workersForRows, workersForAuto } = await page.evaluate((list) => window.large.compareEngines(50_000, list), queries);
    rows.forEach((result) => expect(result.length).toBeGreaterThan(100));
    expect(auto).toEqual(rows);
    expect(workersForAuto).toBe(1);
    expect(workersForRows).toBeGreaterThan(queries.length);
});

test('data beyond the memory budget is stored on disk and read back unchanged', async ({ page }) => {
    const rowCount = 200_000;
    await open(page);
    const report = await page.evaluate((count) => window.large.spill(count, 2 * 1024 * 1024), rowCount);
    expect(report.rowCount).toBe(rowCount);
    expect(report.checkedRows).toBe(rowCount);
    expect(report.wrongRows).toEqual([]);
    expect(report.unitsByRegion).toEqual(unitsByRegion(rowCount));
    expect(report.chunksOnDisk).toBeGreaterThan(COLUMNS.length);
    expect(report.databasesAfterwards).toEqual([]);
});

test('closing the dialog stops a file that is still being read', async ({ page }, testInfo) => {
    // Large enough that reading it takes much longer than closing the dialog.
    const path = testInfo.outputPath('huge.csv');
    await writeFile(path, salesCsv(1_500_000));
    await open(page);
    await openDialog(page);
    await upload(page, path);
    await expect(dialog(page).getByText(/^Reading huge\.csv…/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);

    // The next file is read as usual, and nothing of the first one shows up or stays behind.
    await openDialog(page);
    await upload(page, csvFile('next.csv', 170_000));
    await expect(dialog(page).getByRole('textbox', { name: 'Dataset Name' })).toHaveValue('next');
    await expect(dialog(page).getByText(`170,000 rows · ${COLUMNS.length} fields`)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.large.spillDatabases())).toEqual([]);
});
