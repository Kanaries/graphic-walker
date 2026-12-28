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
