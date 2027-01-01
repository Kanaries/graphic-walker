import { expect, test, type Page } from '@playwright/test';
import type { IChart } from '@kanaries/graphic-walker';
import type {} from './datasets.fixture';

type Channel = 'shape' | 'text' | 'theta' | 'radius' | 'line' | 'area' | 'trail';

type Scenario = 'plain' | 'aggregate filter' | 'aggregate color' | 'imputed' | 'limited raw';

async function open(page: Page, channel: Channel, scenario: Scenario) {
    await page.goto('/tests/e2e/datasets.html?boxes&vega');
    await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('<svg');
    await page.evaluate(({ channel, scenario }) => {
        const having = scenario === 'aggregate filter';
        const chart: IChart = JSON.parse(window.datasets.save());
        const e = chart.encodings;
        const [customer] = e.rows;
        const [total] = e.columns;
        const owner = { ...e.dimensions.find(f => f.fid === 'customer')!, semanticType: 'quantitative' as const, joinPath: total.joinPath };
        const [order, region] = e.details.map(field => ({ ...field, joinPath: total.joinPath }));
        e.details = [];
        if (!having) e.filters = [];
        if (channel === 'line' || channel === 'area' || channel === 'trail') {
            chart.config.geoms = [channel];
            e.columns = [order];
            e.rows = [total];
            e.color = [customer];
            // Only Figs/East and Limes/West qualify for Alicia. Both are on one path.
            if (having && channel === 'area') e.text = [region];
            if (having && channel === 'trail') e.details = [region];
            if (scenario === 'aggregate color') e.color = [{ ...owner, analyticType: 'measure', aggName: 'max' }];
            if (scenario === 'imputed') e.rows = [{ ...total, aggName: 'mean' }];
            if (scenario === 'limited raw') {
                chart.config.defaultAggregated = false;
                chart.config.limit = 2;
                e.columns = [total];
                e.rows = [owner];
            }
        } else if (channel === 'shape' || channel === 'text') {
            chart.config.geoms = [channel === 'shape' ? 'point' : 'text'];
            e[channel] = [order];
        } else {
            chart.config.geoms = ['arc'];
            e.rows = [];
            e.columns = [];
            e.color = [region];
            e[channel] = [owner];
            e[channel === 'theta' ? 'radius' : 'theta'] = [total];
        }
        window.datasets.reopen(JSON.stringify(chart));
    }, { channel, scenario });
}

for (const having of [false, true]) {
    for (const channel of ['shape', 'text', 'theta', 'radius'] as const) {
        test(`Vega selects the group on ${channel} (${having ? 'with' : 'without'} aggregate filter)`, async ({ page }) => {
            await open(page, channel, having ? 'aggregate filter' : 'plain');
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
}

async function expectIncompleteSeries(page: Page, before: number) {
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('entire series');
    await expect(dialog).toContainText('Scatter');
    await expect(dialog.locator('tbody')).toHaveCount(0);
    expect(await page.evaluate(n => window.datasets.queries.slice(n).some(q =>
        q.workflow.some(step => step.type === 'view' && step.query.some(view => view.op === 'raw'))
    ), before)).toBe(false);
}

for (const geom of ['line', 'area', 'trail'] as const) {
    for (const scenario of ['plain', 'aggregate filter', 'aggregate color'] as const) {
        test(`Vega ${geom} clicks keep series scope (${scenario})`, async ({ page }) => {
            await open(page, geom, scenario);
            // Stacking can add an empty Figs observation to Bruno's area, too.
            const target = page.locator(`.vega-embed svg .mark-${geom}.role-mark path[aria-label*="sum(Total): 556"]`);
            await expect(target).toBeVisible();
            const before = await page.evaluate(() => window.datasets.queries.length);
            if (geom === 'area') {
                // Click inside the triangle under the slope between Figs and Limes.
                const box = (await target.boundingBox())!;
                await page.mouse.click(box.x + box.width / 8, box.y + box.height * 3 / 4);
            } else {
                await target.click();
            }
            await page.getByText('View Data', { exact: true }).click();
            const dialog = page.getByRole('dialog');
            if (scenario === 'plain') {
                await expect(dialog).toContainText('109 rows');
                await expect(dialog.locator('tbody tr').first()).toContainText('Alicia');
                await dialog.getByRole('button', { name: 'Next' }).click();
                await expect(dialog.locator('tbody')).toContainText('Limes');
                await expect(dialog.locator('tbody')).not.toContainText('Bruno');
            } else {
                await expectIncompleteSeries(page, before);
            }
        });
    }
}

test('a stacked Vega area keeps its joined customer when the first observation is imputed', async ({ page }) => {
    await open(page, 'area', 'imputed');
    // Bruno has only Plums. The stacked area starts at a synthetic zero for Figs.
    const area = page.locator('.vega-embed svg .mark-area.role-mark path[aria-label*="mean(Total): 0"]');
    await expect(area).toBeVisible();
    const box = (await area.boundingBox())!;
    await page.mouse.click(box.x + box.width * 7 / 8, box.y + box.height * 3 / 4);
    await page.getByText('View Data', { exact: true }).click();
    const rows = page.getByRole('dialog').locator('tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Bruno');
    await expect(rows.first()).toContainText('Plums');
});

test('a limited raw area cannot expand its two plotted orders to all 109 for the customer', async ({ page }) => {
    await open(page, 'area', 'limited raw');
    const area = page.locator('.vega-embed svg .mark-area.role-mark path[aria-label*="Alicia"]');
    await expect(area).toBeVisible();
    const before = await page.evaluate(() => window.datasets.queries.length);
    await area.click();
    await page.getByText('View Data', { exact: true }).click();
    await expectIncompleteSeries(page, before);
});
