import { expect, test, type Page } from '@playwright/test';
import type { IChart } from '@kanaries/graphic-walker';
import type {} from './datasets.fixture';

async function openExplanation(page: Page, saved: string, renderer: 'native' | 'vega-lite', joined: boolean) {
    const marks = renderer === 'native' ? page.getByTestId('worksheet-scroll').locator('svg .mark-rect path[aria-label]')
        : page.locator('.vega-embed svg .mark-rect.role-mark path');
    await page.evaluate(({ saved, joined, renderer }) => {
        const chart: IChart = JSON.parse(saved);
        const [customer, item] = chart.encodings.rows;
        chart.config.geoms = ['bar'];
        chart.layout = { ...chart.layout, renderer, useSvg: true };
        chart.encodings.rows = [joined ? customer : item];
        chart.encodings.details = joined ? [item] : [];
        window.datasets.reopen(JSON.stringify(chart));
    }, { saved, joined, renderer });
    const bar = marks.and(page.locator(`[aria-label*="${joined ? 'Alicia' : 'Figs'}"]`));
    await expect(marks).toHaveCount(2);
    if (!joined) await expect(marks.and(page.locator('[aria-label*="Alicia"]'))).toHaveCount(0);
    await bar.click();
    const start = await page.evaluate(() => window.datasets.queries.length);
    await page.getByText('Interpret Data', { exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Explain Data' });
    await expect(dialog).toHaveAccessibleDescription(joined ? 'Alicia · Figs' : 'Figs');
    await expect(dialog.getByRole('button', { name: /All ·/ })).toBeVisible();
    return { dialog, start };
}

for (const renderer of ['native', 'vega-lite'] as const) {
    test(`Interpret Data keeps both Name fields when switching between joined and single-table bars in ${renderer}`, async ({ page }) => {
        await page.goto('/tests/e2e/datasets.html');
        await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('Alicia');
        const saved = await page.evaluate(() => window.datasets.save());
        for (const joined of [true, false, true]) {
            const { dialog, start } = await openExplanation(page, saved, renderer, joined);
            const { requests, members, rows } = await page.evaluate(async n => {
                const requests = window.datasets.queries.slice(n);
                const raw = requests.find(q => q.workflow.some(s => s.type === 'view' && s.query.some(v => v.op === 'raw')));
                const members = raw?.workflow.flatMap(s => s.type === 'filter' ? s.filters : []);
                return { requests, members, rows: raw && await window.datasets.compute(raw) };
            }, start);
            for (const request of requests) {
                expect(request.datasets).toEqual(joined ? ['customers', 'orders'] : ['orders']);
                expect(request.workflow.filter(step => step.type === 'join')).toHaveLength(joined ? 1 : 0);
            }
            const total = joined ? 'kst0mw452o.total' : 'total';
            const names = joined ? { 'wvjl67o803.name': 'Alicia', 'kst0mw452o.name': 'Figs' } : { name: 'Figs' };
            expect(members).toEqual(Object.entries(names).map(([fid, value]) => ({ fid, rule: { type: 'one of', value: [value] } })));
            expect(rows?.map(row => row[total])).toEqual([10, 20]);
            await page.keyboard.press('Escape');
            await expect(dialog).toBeHidden();
        }
    });
}

test('joined evidence distinguishes same-named columns and retains unknown and single-table keys', async ({ page }) => {
    await page.goto('/tests/e2e/datasets.html?explain-outlier');
    await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('Alicia');
    const saved = await page.evaluate(() => window.datasets.save());
    for (const joined of [true, false]) {
        const { dialog } = await openExplanation(page, saved, 'native', joined);
        const table = dialog.getByRole('table');
        await expect(table).toBeVisible();
        const headers = await table.getByRole('columnheader').allTextContents();
        const values = await table.getByRole('cell').allTextContents();
        const row = Object.fromEntries(headers.map((key, i) => [key, values[i]]));
        // Region exists in the raw record but isn't in this chart's field metadata.
        expect(row).toMatchObject(joined
            ? { 'Customers · Name': 'Alicia', 'Orders · Name': 'Figs', 'Orders · Total': '9000', 'kst0mw452o.region': 'East' }
            : { name: 'Figs', total: '9000', region: 'East' });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
    }
});
