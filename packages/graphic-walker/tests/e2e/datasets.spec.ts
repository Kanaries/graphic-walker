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

for (const renderer of ['native', 'vega']) {
    test(`view data keeps both joined orders behind a qualifying sum (${renderer})`, async ({ page }) => {
        await page.goto('/tests/e2e/datasets.html?having&' + renderer);
        await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('Alicia');
        const before = await page.evaluate(() => window.datasets.queries.length);
        if (renderer === 'native') {
            await page.getByTestId('worksheet-scroll').locator('svg .mark-rect').nth(1).locator('path').first().click();
        } else {
            await page.locator('.vega-embed svg .mark-rect.role-mark path[aria-label*="Alicia"]').click();
        }
        await page.getByText('View Data', { exact: true }).click();
        const orders = page.getByRole('dialog').locator('tbody tr');
        await expect(orders).toHaveCount(2);
        await expect(orders.first()).toContainText('10');
        await expect(orders.last()).toContainText('20');
        const queries = await page.evaluate(n => window.datasets.queries.slice(n), before);
        expect(queries.every(q => q.workflow[0].type === 'join')).toBe(true);
        expect(queries.some(q => q.workflow.some(s => s.type === 'filter' && s.filters.some(f =>
            f.fid.endsWith('.name') && f.rule.type === 'one of' && f.rule.value[0] === 'Alicia'
        )))).toBe(true);
        expect(queries.some(q => q.workflow.some(s => s.type === 'view' && s.query.some(v => v.op === 'aggregate' && v.groupBy.length)))).toBe(false);
    });
}

test('Vega selects a joined detail separately from the same-named axis field', async ({ page }) => {
    await page.goto('/tests/e2e/datasets.html?boxes&vega');
    await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('<svg');
    await page.evaluate(() => {
        const chart = JSON.parse(window.datasets.save());
        chart.config.geoms = ['bar'];
        chart.encodings.details = [{ ...chart.encodings.details[0], joinPath: chart.encodings.columns[0].joinPath }];
        window.datasets.reopen(JSON.stringify(chart));
    });
    await page.locator('.vega-embed svg .mark-rect.role-mark path[aria-label*="39"]').click();
    await page.getByText('View Data', { exact: true }).click();
    const orders = page.getByRole('dialog').locator('tbody tr');
    await expect(orders).toHaveCount(3);
    await expect(orders.filter({ hasText: 'Alicia' }).filter({ hasText: 'Limes' })).toHaveCount(3);
});

test('an aggregate box keeps exact detail groups across retry, paging, sorting and selection changes', async ({ page }) => {
    await page.goto('/tests/e2e/datasets.html?boxes');
    await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('Alicia');
    await page.evaluate(() => window.datasets.nextGroup('fail'));
    // Click inside the box body, clear of its median and the one-pixel whiskers.
    const svg = page.getByTestId('worksheet-scroll').locator('svg');
    const position = await svg.locator('.mark-rect').nth(1).locator('path').evaluateAll(paths => {
        const frame = paths[0].closest('svg')!.getBoundingClientRect();
        const box = paths.map(p => p.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0];
        return { x: box.left - frame.left + box.width / 4, y: box.top - frame.top + box.height / 2 };
    });
    await svg.click({ position });
    await page.getByText('View Data', { exact: true }).click();
    const error = page.getByRole('dialog').filter({ hasText: 'Group query unavailable' });
    await error.getByText('Close', { exact: true }).first().click();
    await expect(page.getByText('Could not load the matching groups.')).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(0);
    await page.getByRole('button', { name: 'Try again' }).click();
    const dialog = page.getByRole('dialog');
    const group = dialog.getByRole('combobox', { name: 'Matching group' });
    const rows = dialog.locator('tbody tr');
    await expect(group.getByRole('option')).toHaveCount(2);
    await expect(group.locator('option:checked')).toContainText('Alicia');
    await expect(group.locator('option:checked')).toContainText('Figs');
    await expect(rows).toHaveCount(100);
    await dialog.getByRole('button', { name: 'Column options for Total' }).click();
    await page.getByText('Sort descending', { exact: true }).click();
    await expect(rows.first().getByRole('cell').last()).toHaveText('105');
    await dialog.getByRole('button', { name: 'Next' }).click();
    await expect(rows).toHaveCount(5);
    await expect(rows.last().getByRole('cell').last()).toHaveText('1');
    await group.selectOption({ index: 1 });
    await expect(group.locator('option:checked')).toContainText('West');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('Limes');
    await expect(rows.last()).toContainText('West');
    await page.evaluate(() => window.datasets.inspect('Bruno'));
    await expect(group).toHaveCount(0);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Plums');
});

test('a late group response cannot replace the newly selected box', async ({ page }) => {
    await page.goto('/tests/e2e/datasets.html?boxes');
    await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('Alicia');
    await page.evaluate(() => { window.datasets.nextGroup('pause'); window.datasets.inspect(); });
    await expect.poll(() => page.evaluate(() => window.datasets.paused())).toBe(true);
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('status')).toContainText('Loading matching groups');
    await expect(dialog.locator('tbody')).toHaveCount(0);
    await page.evaluate(() => window.datasets.inspect('Bruno'));
    await expect(dialog.locator('tbody')).toContainText('Plums');
    await page.evaluate(async () => {
        window.datasets.resumeGroup();
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    await expect(dialog.getByRole('combobox', { name: 'Matching group' })).toHaveCount(0);
    await expect(dialog.locator('tbody tr')).toHaveCount(1);
    await expect(dialog.locator('tbody')).toContainText('Plums');
});

for (const channel of ['color', 'size', 'opacity']) {
    test(`aggregate ${channel} identifies the clicked box without leaking into source filters`, async ({ page }) => {
        await page.goto('/tests/e2e/datasets.html?split=' + channel + (channel === 'size' ? '&unfiltered' : ''));
        await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('Alicia');
        const svg = page.getByTestId('worksheet-scroll').locator('svg');
        const positions = await svg.locator('.mark-rect').nth(1).locator('path').evaluateAll(paths => {
            const frame = paths[0].closest('svg')!.getBoundingClientRect();
            return paths.map(p => p.getBoundingClientRect()).filter(b => b.width > 10 && b.height > 2)
                .sort((a, b) => a.left - b.left)
                .map(b => ({ x: b.left - frame.left + b.width / 4, y: b.top - frame.top + b.height / 2 }));
        });
        expect(positions).toHaveLength(2);
        const dialog = page.getByRole('dialog');
        const picker = dialog.getByRole('combobox', { name: 'Matching group' });
        for (const i of [0, 1]) {
            await svg.click({ position: positions[i] });
            await page.getByText('View Data', { exact: true }).click();
            expect(await page.evaluate(() => window.datasets.selection())).toEqual({
                mark: { 'wvjl67o803.name': 'Alicia' }, filters: { 'wvjl67o803.name': ['Alicia'] },
            });
            await expect(picker.locator('option')).toHaveCount(2);
            await expect(picker.locator('option:checked')).toContainText('mean(Total) = ' + (i ? 30 : 15));
            const rows = dialog.locator('tbody tr');
            await expect(rows).toHaveCount(2);
            await expect(rows.first()).toContainText(i ? 'West' : 'East');
            await expect(rows.last().locator('td').last()).toHaveText(i ? '40' : '20');
            await picker.selectOption({ index: 1 });
            await expect(rows).toHaveCount(i ? 3 : 4);
            await expect(rows.first()).toContainText(i ? 'East' : 'West');
            await expect(rows.first()).toContainText('Limes');
            if (!i) {
                await page.keyboard.press('Escape');
                await expect(dialog).toBeHidden();
            }
        }
        const requests = await page.evaluate(() => window.datasets.queries);
        const details = requests.filter(q => q.workflow.some(s => s.type === 'view' && s.query.some(v => v.op === 'raw')));
        expect(details.length).toBeGreaterThanOrEqual(4);
        for (const q of details) {
            expect(q.workflow[0].type).toBe('join');
            expect(JSON.stringify(q)).not.toContain('__ws_');
        }
        // Even a second chart with exactly the same dimensions and channels needs its own click.
        await page.evaluate(() => window.datasets.selectChart(1));
        await expect(dialog.getByText(/does not identify a single group/)).toBeVisible();
        await expect(dialog.locator('tbody')).toHaveCount(0);
        await page.evaluate(() => window.datasets.selectChart(0));
        await expect(dialog.getByText(/does not identify a single group/)).toBeVisible();
        await expect(dialog.locator('tbody')).toHaveCount(0);
    });
}
