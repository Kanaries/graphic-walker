import { expect, test } from '@playwright/test';
import type {} from './datasets.fixture';

test('a joined chart renders, saves original fields and reopens with the same query', async ({ page }) => {
    const warnings: string[] = [];
    page.on('console', (msg) => { if (/colType/i.test(msg.text())) warnings.push(msg.text()); });
    await page.goto('/tests/e2e/datasets.html');
    const sheet = page.getByTestId('worksheet-scroll');
    await expect(sheet).toBeVisible();
    const svg = () => page.evaluate(() => window.datasets.svg());
    await expect.poll(svg).toContain('Alicia');
    expect(await svg()).toContain('Figs');
    await expect(page.locator('[coltype]')).toHaveCount(0);
    expect(warnings).toEqual([]);
    await expect(page.getByText('Customers · Name', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Orders · Name', { exact: true }).first()).toBeVisible();
    const { text, query, queries } = await page.evaluate(() => ({ text: window.datasets.save(), query: window.datasets.query(), queries: window.datasets.queries }));
    expect(query.datasets).toEqual(['customers', 'orders']);
    expect(queries.some((q) => q.datasets?.length === 2 && q.workflow[0].type === 'join')).toBeTruthy();
    expect(JSON.parse(text).encodings.rows.map((f: { fid: string }) => f.fid)).toEqual(['name', 'name']);
    expect(text).not.toContain('originalFid');
    await page.evaluate((s) => window.datasets.reopen(s), text);
    expect(await page.evaluate(() => window.datasets.query())).toEqual(query);
    await expect.poll(svg).toContain('Bruno');
});

test('read-only Vega renderer requests a join with the saved aliases', async ({ page }) => {
    await page.goto('/tests/e2e/datasets.html?pure&vega');
    await expect(page.locator('.vega-embed canvas, .vega-embed svg').first()).toBeVisible();
    const { queries, saved } = await page.evaluate(() => ({ queries: window.datasets.queries, saved: window.datasets.savedQuery }));
    expect(queries[0].workflow).toEqual(saved.workflow);
    expect(queries[0].datasets).toEqual(saved.datasets);
});

test('the table switches datasets without mixing identically named columns', async ({ page }) => {
    await page.goto('/tests/e2e/datasets.html?table');
    await expect(page.getByText('Alicia', { exact: true }).first()).toBeVisible();
    await page.getByRole('combobox', { name: 'Dataset' }).selectOption('orders');
    await expect(page.getByText('Figs', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Alicia', { exact: true })).toHaveCount(0);
});

test('a host can link two sources without preconfigured foreign keys from the field menu', async ({ page }) => {
    await page.goto('/tests/e2e/datasets.html?unlinked');
    await page.getByText('Orders · Owner', { exact: true }).first().click({ button: 'right' });
    await page.getByText('Link field to', { exact: true }).hover();
    await page.getByText('Customers', { exact: true }).hover();
    await page.getByText('ID', { exact: true }).click();
    expect(await page.evaluate(() => window.datasets.changes)).toEqual([
        { id: '["customer","orders"]', diff: { foreign: { dataset: 'customers', fid: 'id' } } },
    ]);
    await page.evaluate(() => window.datasets.addFields());
    const svg = () => page.evaluate(() => window.datasets.svg());
    await expect.poll(svg).toContain('Figs');
    const saved = await page.evaluate(() => window.datasets.save());
    expect(JSON.parse(saved).encodings.rows[1].joinPath).toEqual([{ from: 'orders', fid: 'customer', to: 'customers', tid: 'id' }]);
    await page.evaluate((text) => window.datasets.reopen(text), saved);
    expect(await page.evaluate(() => window.datasets.query())).toEqual(await page.evaluate(() => window.datasets.savedQuery));
    await expect.poll(svg).toContain('Bruno');
});

test('view data keeps the joined columns and the selected mark', async ({ page }) => {
    await page.goto('/tests/e2e/datasets.html');
    await expect(page.getByTestId('worksheet-scroll')).toBeVisible();
    await page.evaluate(() => window.datasets.inspect());
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('tbody')).toContainText('Alicia');
    await expect(dialog.locator('tbody')).toContainText('Figs');
    await expect(dialog.locator('tbody')).not.toContainText('Bruno');
});

test('an aggregated filter is profiled at the joined view grain', async ({ page }) => {
    await page.goto('/tests/e2e/datasets.html');
    await expect(page.getByTestId('worksheet-scroll')).toBeVisible();
    await page.evaluate(() => window.datasets.aggregateFilter());
    await expect.poll(() => page.evaluate(() => window.datasets.queries.some((q) =>
        q.workflow[0]?.type === 'join' && q.datasets?.length === 2 && q.workflow.filter((s) => s.type === 'view').length > 1
    ))).toBe(true);
});
