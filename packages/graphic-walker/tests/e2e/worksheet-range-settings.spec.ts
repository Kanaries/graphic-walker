import { expect, test, type Page } from '@playwright/test';
import type { ChartRequest } from './native-renderer.fixture';

const point: ChartRequest = {
    name: 'Sales', geom: 'point', renderer: 'native', useSvg: true, columns: ['Sales'], rows: ['Cost'],
    color: ['Category'], sizeFields: ['Sales'], opacity: ['Cost'], aggregate: true,
};

const idle = (page: Page) => expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');

async function load(page: Page, charts: ChartRequest[]) {
    await page.goto('/tests/e2e/native-renderer.html');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(charts => window.gw.load(charts), charts);
    await idle(page);
}

async function settings(page: Page) {
    await page.evaluate(() => window.gw.openSettings());
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    return dialog;
}

async function confirm(page: Page) {
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog).toHaveCount(0);
    await idle(page);
    return page.evaluate(() => window.gw.saved()[window.gw.host.chartIndex()].layout.scale);
}

const marks = (page: Page) => page.evaluate(async () => {
    const chart = await window.gw.host.exportChart();
    const doc = new DOMParser().parseFromString(chart.data, 'image/svg+xml');
    return Array.from(doc.querySelectorAll('.mark-symbol.role-mark path[opacity]'), p => ({
        d: p.getAttribute('d'), opacity: p.getAttribute('opacity'), position: p.getAttribute('transform'),
    }));
});

for (const renderer of ['native', 'vega-lite'] as const) {
    test(`${renderer} keeps one-sided size and opacity ranges on confirm`, async ({ page }) => {
        const scale = { size: { rangeMin: 60 }, opacity: { rangeMax: 0.5 } };
        await load(page, [{ ...point, renderer, scale }]);
        await expect.poll(() => marks(page)).toHaveLength(2);
        const before = await marks(page);
        await settings(page);
        const saved = await confirm(page);
        expect.soft(saved?.size).toEqual(scale.size);
        expect.soft(saved?.opacity).toEqual(scale.opacity);
        expect(await marks(page)).toEqual(before);
    });
}

test('Vega keeps existing pixel output limits on both numeric axes', async ({ page }) => {
    const scale = { column: { rangeMin: 0, rangeMax: 220 }, row: { rangeMin: 140 }, color: { rangeMin: 0 } };
    await load(page, [{ ...point, renderer: 'vega-lite', scale }]);
    await expect.poll(() => marks(page)).toHaveLength(2);
    const before = await marks(page);
    await settings(page);
    const saved = await confirm(page);
    expect.soft(saved?.column).toEqual(scale.column);
    expect.soft(saved?.row).toEqual(scale.row);
    expect.soft(saved?.color).toEqual(scale.color);
    expect(await marks(page)).toEqual(before);
});

test('changing a domain or one slider thumb leaves the opposite automatic limit untouched', async ({ page }) => {
    await load(page, [{ ...point, scale: { size: { rangeMin: 0 }, opacity: { rangeMax: 0.5, domainMin: 0 } } }]);
    const dialog = await settings(page);
    await dialog.locator('#min_domain_opacity').click();
    await dialog.locator('#max_domain_size').click();
    const low = dialog.locator('[role="slider"][aria-valuemax="100"]').first();
    await expect(low).toHaveAttribute('aria-valuenow', '0');
    await low.press('ArrowRight');
    await expect(low).toHaveAttribute('aria-valuenow', '1');
    const saved = await confirm(page);
    expect(saved?.size).toEqual({ rangeMin: 1, domainMax: 100 });
    expect(saved?.opacity).toEqual({ rangeMax: 0.5 });

    await settings(page);
    const high = dialog.locator('[role="slider"][aria-valuemax="100"]').last();
    await high.press('ArrowLeft');
    await dialog.locator('#range_opacity').click();
    const edited = await confirm(page);
    expect(edited?.size).toEqual({ rangeMin: 1, rangeMax: 99, domainMax: 100 });
    expect(edited?.opacity).toEqual({});

    await settings(page);
    await dialog.getByRole('button', { name: 'Customize channels' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Opacity' }).click();
    await dialog.locator('#range_opacity').click();
    const enabled = await confirm(page);
    expect(enabled?.opacity).toEqual({ rangeMin: 0.3, rangeMax: 0.8 });
});

test('settings follow chart switches and host scale changes while the dialog is open', async ({ page }) => {
    const first = { size: { rangeMin: 20 }, opacity: { rangeMax: 0.5 } };
    const second = { size: { rangeMax: 64 }, opacity: { rangeMin: 0, rangeMax: 0.9 } };
    await load(page, [{ ...point, scale: first }, { ...point, name: 'Second', scale: second }]);
    const dialog = await settings(page);
    const high = dialog.locator('[role="slider"][aria-valuemax="100"]').last();
    await expect(high).toHaveAttribute('aria-valuenow', '100');
    await page.evaluate(() => window.gw.host.openChart(1));
    await expect.poll(() => page.evaluate(() => window.gw.host.chartIndex())).toBe(1);
    await expect(high).toHaveAttribute('aria-valuenow', '64');
    const saved = await confirm(page);
    expect(saved?.size).toEqual(second.size);
    expect(saved?.opacity).toEqual(second.opacity);
    expect(await page.evaluate(() => window.gw.saved()[0].layout.scale)).toEqual(first);

    await settings(page);
    const replacement = { size: { rangeMax: 78 }, opacity: { rangeMin: 0 } };
    await page.evaluate(scale => window.gw.setScale(scale), replacement);
    await expect(high).toHaveAttribute('aria-valuenow', '78');
    const updated = await confirm(page);
    expect(updated?.size).toEqual(replacement.size);
    expect(updated?.opacity).toEqual(replacement.opacity);
});
