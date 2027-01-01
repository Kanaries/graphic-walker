import { expect, test, type Page } from '@playwright/test';
import type { IChart, IViewField } from '@kanaries/graphic-walker';
import type {} from './datasets.fixture';

type Channel = 'shape' | 'text' | 'theta' | 'radius' | 'line' | 'area' | 'trail';

type Scenario = 'plain' | 'aggregate filter' | 'aggregate color' | 'imputed' | 'limited raw' | 'limited aggregate' | 'unique raw' | 'shifted year';

async function open(page: Page, channel: Channel, scenario: Scenario, pairs?: 'unique' | 'duplicate') {
    await page.goto('/tests/e2e/datasets.html?boxes&vega' + (pairs ? '&pairs=' + pairs : ''));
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
            if (scenario === 'imputed' || scenario === 'shifted year') e.rows = [{ ...total, aggName: 'mean' }];
            if (scenario === 'shifted year') {
                const year: IViewField = {
                    ...region, fid: 'Year]', name: 'Year]', semanticType: 'temporal', timeUnit: 'year', computed: true, offset: 0,
                    expression: { op: 'expr', as: 'Year]', params: [{ type: 'sql', value: '1704067200000 + (Owner - 1) * 31622400000' }] },
                };
                e.dimensions.push(year);
                e.color = [year];
                chart.config.timezoneDisplayOffset = 480;
                chart.config.limit = 3;
            }
            if (scenario === 'limited aggregate') {
                chart.config.limit = 2;
                e.columns = [{ ...order, sort: 'descending' }];
                e.color = [];
            }
            if (scenario === 'limited raw' || scenario === 'unique raw') {
                if (scenario === 'unique raw') e.details = [region];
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
    for (const scenario of ['plain', 'aggregate filter', 'aggregate color', 'limited aggregate'] as const) {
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
            const picker = dialog.getByRole('combobox', { name: 'Matching group' });
            if (scenario === 'aggregate filter' && geom !== 'line') {
                // Region on Text or Details contributes to the query, but does not split the path.
                await expect(picker.locator('option')).toHaveCount(2);
                await expect(picker.locator('option:checked')).toContainText('Figs');
                await expect(picker.locator('option:checked')).toContainText('East');
                await expect(dialog).toContainText('105 rows');
                await dialog.getByRole('button', { name: 'Next' }).click();
                await expect(dialog.locator('tbody tr')).toHaveCount(5);
                await picker.selectOption({ index: 1 });
                await expect(dialog.locator('tbody tr')).toHaveCount(2);
                await expect(dialog.locator('tbody tr').filter({ hasText: 'Limes' }).filter({ hasText: 'West' })).toHaveCount(2);
            } else {
                // Sorted by total, the top two orders are Figs and Plums, excluding Limes.
                const limited = scenario === 'limited aggregate';
                await expect(dialog).toContainText(limited ? '107 rows' : '109 rows');
                await expect(picker).toHaveCount(0);
                await expect(dialog.locator('tbody tr').first()).toContainText('Figs');
                await dialog.getByRole('button', { name: 'Next' }).click();
                await expect(dialog.locator('tbody')).toContainText(limited ? 'Plums' : 'Limes');
                await expect(dialog.locator('tbody')).not.toContainText(limited ? 'Limes' : 'Plums');
            }
            const queries = await page.evaluate(n => window.datasets.queries.slice(n), before);
            for (const query of queries) {
                const joined = scenario === 'plain' || scenario === 'aggregate filter';
                expect(query.workflow.filter(s => s.type === 'join')).toHaveLength(joined ? 1 : 0);
                // No repeated grouped query, unbounded scan, or aggregate alias in source filters.
                expect(query.workflow.some(s => s.type === 'view' && s.query.some(v => v.op === 'aggregate' && v.groupBy.length))).toBe(false);
                if (query.workflow.some(s => s.type === 'view' && s.query.some(v => v.op === 'raw'))) {
                    expect(query.limit).toBe(100);
                    expect(query.workflow.some(s => s.type === 'filter' && s.filters.length)).toBe(true);
                    expect(JSON.stringify(query)).not.toContain('customer_max');
                    expect(JSON.stringify(query)).not.toContain('__gw_path_row');
                }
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
    // Total 2 also occurs in an unplotted West order with the same projected values.
    const before = await page.evaluate(() => window.datasets.queries.length);
    await area.click();
    await page.getByText('View Data', { exact: true }).click();
    await expectIncompleteSeries(page, before);
});

for (const scenario of ['plain', 'aggregate filter'] as const) {
    test(`reopening the same chart discards the previous path members until another click (${scenario})`, async ({ page }) => {
        await open(page, 'trail', scenario);
        const click = async () => {
            await page.locator('.vega-embed svg .mark-trail.role-mark path[aria-label*="sum(Total): 556"]').click();
            await page.getByText('View Data', { exact: true }).click();
            await expect(page.getByRole('dialog')).toContainText(scenario === 'plain' ? '109 rows' : '105 rows');
        };
        await click();
        const saved = await page.evaluate(() => window.datasets.save());
        expect(saved).not.toContain('__gw_path_row');
        const before = await page.evaluate(() => window.datasets.queries.length);
        await page.evaluate(chart => window.datasets.reopen(chart), saved);
        await expectIncompleteSeries(page, before);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toBeHidden();
        await click();
    });
}

test('a limited raw path can show its two orders when its projected fields distinguish them', async ({ page }) => {
    await open(page, 'area', 'unique raw');
    await page.locator('.vega-embed svg .mark-area.role-mark path[aria-label*="Alicia"]').click();
    await page.getByText('View Data', { exact: true }).click();
    const rows = page.getByRole('dialog').locator('tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'East' })).toHaveCount(2);
    await expect(rows.last().getByRole('cell').last()).toHaveText('2');
});

for (const pairs of ['unique', 'duplicate'] as const) {
    test(`a limited raw area verifies ${pairs} pairs even when the host counts cross-combinations first`, async ({ page }) => {
        await open(page, 'area', 'unique raw', pairs);
        const area = page.locator('.vega-embed svg .mark-area.role-mark path[aria-label*="Alicia"]');
        await expect(area).toBeVisible();
        const before = await page.evaluate(() => window.datasets.queries.length);
        await area.click();
        await page.getByText('View Data', { exact: true }).click();
        if (pairs === 'duplicate') {
            await expectIncompleteSeries(page, before);
            return;
        }
        const dialog = page.getByRole('dialog');
        const picker = dialog.getByRole('combobox', { name: 'Matching group' });
        await expect(picker.locator('option')).toHaveCount(2);
        const rows = dialog.locator('tbody tr');
        for (const [index, item, region, total] of [[0, 'Figs', 'East', '16'], [1, 'Limes', 'West', '20']] as const) {
            if (index) await picker.selectOption({ index });
            await expect(rows).toHaveCount(1);
            await expect(rows.first()).toContainText(item);
            await expect(rows.first()).toContainText(region);
            await expect(rows.first().getByRole('cell').last()).toHaveText(total);
        }
        const queries = await page.evaluate(n => window.datasets.queries.slice(n), before);
        const checks = queries.filter(q => q.workflow.some(s => s.type === 'view' && s.query.some(v => v.op === 'aggregate' && v.groupBy.length)));
        expect(checks).toHaveLength(1);
        expect(checks[0].limit).toBeLessThanOrEqual(5);
    });
}

for (const kind of ['tick', 'point'] as const) {
    test(`a limited raw Auto ${kind} with Row count still identifies its source row`, async ({ page }) => {
        await page.goto('/tests/e2e/datasets.html?boxes&vega');
        await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('<svg');
        await page.evaluate(kind => {
            const chart: IChart = JSON.parse(window.datasets.save());
            const e = chart.encodings;
            chart.config.geoms = ['auto'];
            chart.config.defaultAggregated = false;
            chart.config.limit = 10;
            e.columns = [kind === 'tick' ? e.rows[0] : e.columns[0]];
            e.rows = [e.measures.find(f => f.fid === 'gw_count_fid')!];
            e.details = [];
            e.filters = [];
            window.datasets.reopen(JSON.stringify(chart));
        }, kind);
        const selector = kind === 'tick' ? '.mark-rect.role-mark path[aria-label*="Name: Alicia"]' : '.mark-symbol.role-mark path[aria-label^="Total: 1;"]';
        const target = page.locator('.vega-embed svg ' + selector);
        await expect(target).toBeVisible();
        // The tick is one CSS pixel tall. WebKit can round its fractional center outside the mark.
        const box = (await target.boundingBox())!;
        await page.mouse.click(Math.round(box.x + box.width / 2), kind === 'tick' ? Math.ceil(box.y) : Math.round(box.y + box.height / 2));
        await page.getByText('View Data', { exact: true }).click();
        const rows = page.getByRole('dialog').locator('tbody tr');
        await expect(rows).toHaveCount(1);
        await expect(rows.first()).toContainText(kind === 'tick' ? 'Alicia' : 'Figs');
    });
}

for (const label of ['total', 'Total', 'customer', 'Owner']) {
    test(`a limited raw Auto tick uses the folded measure labelled ${label}`, async ({ page }) => {
        await page.goto('/tests/e2e/datasets.html?boxes&vega');
        await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('<svg');
        await page.evaluate(label => {
            const chart: IChart = JSON.parse(window.datasets.save());
            const e = chart.encodings;
            const owner = e.dimensions.find(f => f.fid === 'customer')!;
            e.dimensions = e.dimensions.filter(f => f !== owner);
            e.measures.push({ ...owner, analyticType: 'measure', semanticType: 'quantitative', aggName: 'sum' });
            e.measures.find(f => f.fid === 'total')!.name = label;
            chart.config.geoms = ['auto'];
            chart.config.defaultAggregated = false;
            chart.config.limit = 10;
            chart.config.folds = ['total', 'customer'].map(fid => JSON.stringify([fid, 'orders']));
            e.columns = [e.dimensions.find(f => f.fid === 'gw_mea_key_fid')!];
            e.rows = [e.measures.find(f => f.fid === 'gw_mea_val_fid')!];
            e.details = [];
            e.filters = [];
            window.datasets.reopen(JSON.stringify(chart));
        }, label);
        const tick = page.locator(`.vega-embed svg .mark-rect.role-mark path[aria-label="Measure names: ${label}; Measure values: 1"]`).last();
        await expect(tick).toBeVisible();
        const box = (await tick.boundingBox())!;
        const before = await page.evaluate(() => window.datasets.queries.length);
        await page.mouse.click(Math.round(box.x + box.width / 2), Math.ceil(box.y));
        await page.getByText('View Data', { exact: true }).click();
        if (label === 'Owner') {
            // Both active measures have this name, so a value alone cannot identify the source.
            await expect(page.getByRole('dialog')).toContainText('does not identify a single group');
            expect(await page.evaluate(() => window.datasets.queries.length)).toBe(before);
            return;
        }
        const rows = page.getByRole('dialog').locator('tbody tr');
        await expect(rows).toHaveCount(1);
        await expect(rows.first()).toContainText('Figs');
        const queries = await page.evaluate(before => window.datasets.queries.slice(before), before);
        expect(queries.length).toBeGreaterThan(0);
        for (const query of queries) {
            expect(query.workflow[0]).toEqual({ type: 'filter', filters: [{ fid: 'total', rule: { type: 'one of', value: [1] } }] });
        }
    });
}

test('Shift-deselecting a second area keeps the original imputed path', async ({ page }) => {
    await open(page, 'area', 'imputed');
    const areas = page.locator('.vega-embed svg .mark-area.role-mark path');
    await expect(areas).toHaveCount(2);
    const click = async (index: number) => {
        const box = (await areas.nth(index).boundingBox())!;
        await page.mouse.click(box.x + box.width * (index ? 7 : 1) / 8, box.y + box.height * 3 / 4);
    };
    const menu = page.getByText('View Data', { exact: true });
    await click(1);
    for (const n of [2, 1]) {
        await expect(menu).toBeVisible();
        await page.mouse.click(11, 11);
        await expect(menu).toBeHidden();
        await page.keyboard.down('Shift');
        await click(0);
        await page.keyboard.up('Shift');
        await expect(menu).toBeVisible();
        const selection = await page.evaluate(() => window.datasets.selection());
        expect(selection.mark).toEqual({ 'wvjl67o803.name': 'Bruno' });
        expect(selection.filters).toMatchObject({ vlPoint: { or: Array.from({ length: n }, () => ({})) } });
    }
    await menu.click();
    const rows = page.getByRole('dialog').locator('tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Plums');
});

test('a limited area recovers an imputed shifted year by its original field and time', async ({ page }) => {
    await open(page, 'area', 'shifted year');
    const area = page.locator('.vega-embed svg .mark-area.role-mark path[aria-label*="mean(Total): 0"]');
    await expect(area).toBeVisible();
    const box = (await area.boundingBox())!;
    const before = await page.evaluate(() => window.datasets.queries.length);
    await page.mouse.click(box.x + box.width * 7 / 8, box.y + box.height * 3 / 4);
    await page.getByText('View Data', { exact: true }).click();
    const rows = page.getByRole('dialog').locator('tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Plums');
    const queries = await page.evaluate(n => window.datasets.queries.slice(n), before);
    expect(queries.some(q => q.workflow.some(s => s.type === 'filter' && s.filters.some(f => f.fid === 'Year]' &&
        f.rule.type === 'one of' && f.rule.value[0] === Date.UTC(2025, 0, 1))))).toBe(true);
});
