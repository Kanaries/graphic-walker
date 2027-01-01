import { expect, test, type Page } from '@playwright/test';
import type { IChart } from '@kanaries/graphic-walker';
import type {} from './datasets.fixture';

type Channel = 'shape' | 'text' | 'theta' | 'radius' | 'line';

async function open(page: Page, channel: Channel, having: boolean) {
    await page.goto('/tests/e2e/datasets.html?boxes&vega');
    await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('<svg');
    await page.evaluate(({ channel, having }) => {
        const chart: IChart = JSON.parse(window.datasets.save());
        const e = chart.encodings;
        const [customer] = e.rows;
        const [total] = e.columns;
        const [order, region] = e.details.map(field => ({ ...field, joinPath: total.joinPath }));
        e.details = [];
        if (!having) e.filters = [];
        if (channel === 'line') {
            chart.config.geoms = ['line'];
            e.columns = [order];
            e.rows = [total];
            e.color = [customer];
        } else if (channel === 'shape' || channel === 'text') {
            chart.config.geoms = [channel === 'shape' ? 'point' : 'text'];
            e[channel] = [order];
        } else {
            chart.config.geoms = ['arc'];
            e.rows = [];
            e.columns = [];
            e.color = [region];
            e[channel] = [{ ...e.dimensions.find(f => f.fid === 'customer')!, semanticType: 'quantitative', joinPath: total.joinPath }];
            e[channel === 'theta' ? 'radius' : 'theta'] = [total];
        }
        window.datasets.reopen(JSON.stringify(chart));
    }, { channel, having });
}

for (const having of [false, true]) {
    for (const channel of ['shape', 'text', 'theta', 'radius'] as const) {
        test(`Vega selects the group on ${channel} (${having ? 'with' : 'without'} aggregate filter)`, async ({ page }) => {
            await open(page, channel, having);
            const svg = page.locator('.vega-embed svg');
            const radial = channel === 'theta' || channel === 'radius';
            const target = radial
                ? svg.locator('.mark-arc.role-mark path[aria-label*="Owner: 1"][aria-label*="Region: East"]')
                : svg.locator((channel === 'shape' ? '.mark-symbol.role-mark path' : '.mark-text.role-mark text') + '[aria-label*="sum(Total): 39"]');
            // Use the painted bounds for SVG text. The center of an arc's box may touch another slice.
            const position = await target.evaluate((mark, arc) => {
                const box = mark.getBoundingClientRect();
                const origin = mark.closest('svg')!.getBoundingClientRect();
                return { x: box.x + box.width / 2 - origin.x, y: box.y + box.height * (arc ? 2 / 3 : 1 / 2) - origin.y };
            }, radial);
            await svg.click({ position });
            await page.getByText('View Data', { exact: true }).click();
            const dialog = page.getByRole('dialog');
            if (radial) {
                // East includes 106 rows for Owner 1 and one unrelated row for Owner 2.
                await expect(dialog).toContainText('106 rows');
                await expect(dialog.locator('tbody tr').first()).toBeVisible();
                const query = await page.evaluate(() => window.datasets.queries.find(q =>
                    q.workflow.some(step => step.type === 'view' && step.query.some(view => view.op === 'raw'))
                ));
                expect(query?.workflow).toContainEqual(expect.objectContaining({
                    type: 'filter', filters: expect.arrayContaining([
                        { fid: 'customer', rule: { type: 'one of', value: [1] } },
                        { fid: 'region', rule: { type: 'one of', value: ['East'] } },
                    ]),
                }));
            } else {
                const rows = dialog.locator('tbody tr');
                await expect(rows).toHaveCount(3);
                await expect(rows.filter({ hasText: 'Alicia' }).filter({ hasText: 'Limes' })).toHaveCount(3);
            }
        });
    }

    test(`Vega line clicks keep series scope (${having ? 'with' : 'without'} aggregate filter)`, async ({ page }) => {
        await open(page, 'line', having);
        await page.locator('.vega-embed svg .mark-line.role-mark path[aria-label*="Figs"]').click();
        await page.getByText('View Data', { exact: true }).click();
        const dialog = page.getByRole('dialog');
        if (having) {
            await expect(dialog).toContainText('entire series');
            await expect(dialog).toContainText('Scatter');
            await expect(dialog.locator('tbody')).toHaveCount(0);
        } else {
            await expect(dialog).toContainText('109 rows');
        }
    });
}
