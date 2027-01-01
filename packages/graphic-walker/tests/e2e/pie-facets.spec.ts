import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

test('a legacy pie keeps one chart until the editor explicitly splits it by rows and columns', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Orders', geom: 'arc', columns: ['Region'], rows: ['Cost'],
        theta: ['Sales'], color: ['Category'], useSvg: true,
    }]));
    const split = page.getByRole('checkbox', { name: 'Split pies by rows and columns' });
    const sectors = page.getByTestId('worksheet-scroll').locator('svg .mark-path path[d*="A"]');
    await expect(split).not.toBeChecked();
    await expect(sectors).toHaveCount(2);
    await split.focus();
    await page.keyboard.press('Space');
    await expect(split).toBeChecked();
    await expect(sectors).toHaveCount(4);
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    expect(await page.evaluate(() => window.gw.saved()[0].layout.pieFacets)).toBe(true);
    // A dimension partitions one measure view into panes. Export both panes inside that view.
    const labels = await page.evaluate(async () => {
        const result = await window.gw.host.exportResult('svg');
        const svg = new DOMParser().parseFromString(result.charts[0].data, 'image/svg+xml');
        return Array.from(svg.querySelectorAll('text'), t => t.textContent);
    });
    expect(labels).toEqual(expect.arrayContaining(['East', 'West']));
    await page.evaluate(() => window.gw.setRenderer('vega-lite'));
    await expect(split).toHaveCount(0);
    await expect(page.locator('.vega-embed svg .mark-arc.role-mark path')).toHaveCount(2);
    await page.evaluate(() => window.gw.setRenderer('native'));
    await expect(split).toBeChecked();
    await expect(sectors).toHaveCount(4);
    await split.uncheck();
    await expect(sectors).toHaveCount(2);
    const saved = await page.evaluate(() => window.gw.saved()[0]);
    expect(saved.layout.pieFacets).toBe(false);
    expect(saved.encodings.columns[0].fid).toBe('Region');
    expect(saved.encodings.rows[0].fid).toBe('Cost');
});

test('turning off pie facets clears a failure specific to the grouped query', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Orders', geom: 'arc', columns: ['Region'], theta: ['Sales'], color: ['Category'], useSvg: true,
    }]));
    const split = page.getByRole('checkbox', { name: 'Split pies by rows and columns' });
    const sectors = page.getByTestId('worksheet-scroll').locator('svg .mark-path path[d*="A"]');
    await expect(sectors).toHaveCount(2);
    await page.evaluate(() => window.gw.failQueries(true));
    await split.check();
    await expect(page.getByTestId('chart-notice')).toHaveAttribute('data-state', 'failed');
    const dialog = page.getByRole('dialog').filter({ hasText: 'Computation service' });
    await dialog.getByRole('button', { name: 'Close' }).first().click();
    await expect(dialog).toHaveCount(0);
    await page.evaluate(() => window.gw.failQueries(false));
    await split.uncheck();
    await expect(sectors).toHaveCount(2);
    await expect(page.getByTestId('chart-notice')).toHaveCount(0);
    // Re-enabling the original query must not resurrect the previous failure.
    await split.check();
    await expect(sectors).toHaveCount(4);
    await expect(page.getByTestId('chart-notice')).toHaveCount(0);
});
