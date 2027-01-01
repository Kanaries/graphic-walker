import { expect, test } from '@playwright/test';
import { selectTab } from './issue-501.helpers';
import type {} from './native-renderer.fixture';

for (const [renderer, engine] of [['native', 'rows'], ['vega-lite', 'columnar']] as const) {
    test(`View Data preserves invalid dates and formats epoch members in cells and profiles (${renderer})`, async ({ page }) => {
        await page.goto(`/tests/e2e/native-renderer.html?board-dates=${engine}`);
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(renderer => window.gw.load([{
            name: 'Dates', geom: 'bar', rows: ['Region'], columns: ['Sales'], aggregate: true, useSvg: true, renderer,
        }]), renderer);
        const bars = renderer === 'native' ? page.getByTestId('worksheet-scroll').locator('svg .mark-rect').nth(1).locator('path')
            : page.locator('.vega-embed svg .mark-rect.role-mark path');
        await expect(bars).toHaveCount(2);
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const start = await page.evaluate(() => window.gw.queries().length);
        await bars.and(page.locator('[aria-label*="East"]')).click();
        await page.getByText('View Data', { exact: true }).click();
        const dialog = page.getByRole('dialog');
        const dates = dialog.locator('tbody tr td:nth-child(2)');
        await expect(dates).toHaveText([
            'bad-date', 'bad-date', 'bad-date', 'bad-date', '', '', '', 'null', 'null',
            '1969-12-31 16:00:00', '2023-12-31 16:00:00', '2024-01-01 16:00:00', '2024-02-28 16:00:00', '2024-02-31',
        ]);
        const profile = dialog.locator('thead tr').last().locator('th').first();
        await expect(profile).toContainText('bad-date');
        await expect(profile).toContainText('(Empty)');
        await expect(profile.locator('[title="bad-date · 4"]')).toBeVisible();
        await expect(dialog).not.toContainText('NaN');
        const queries = await page.evaluate(n => window.gw.queries().slice(n), start);
        expect(queries.some(q => q.tag === 'profiling')).toBe(true);
        for (const query of queries) {
            expect(query.workflow.flatMap(step => step.type === 'filter' ? step.filters : [])).toEqual([
                { fid: 'Region', rule: { type: 'one of', value: ['East'] } },
            ]);
        }
    });
}

test('the Data tab keeps invalid date text in cells and the column profile', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?board-dates=rows');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await selectTab(page, 'Data');
    await expect(page.locator('tbody tr td:nth-child(2)').first()).toHaveText('bad-date');
    await expect(page.locator('thead tr').last().locator('th').first()).toContainText('bad-date');
    await expect(page.locator('table')).not.toContainText('NaN');
});

for (const engine of ['rows', 'columnar']) {
    test(`worksheet box dates keep typed millisecond members in View Data and its profile (${engine})`, async ({ page }) => {
        await page.goto(`/tests/e2e/native-renderer.html?board-dates=${engine}&epoch-box`);
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(() => window.gw.load([{
            name: 'Recorded dates', renderer: 'native', geom: 'boxplot', aggregate: true, useSvg: true,
            columns: ['Region'], rows: ['Recorded'], color: ['Sales'],
        }]));
        const boxes = page.getByTestId('worksheet-scroll').locator('svg .mark-rect').nth(1).locator('path');
        await expect(boxes.first()).toBeAttached();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        // A redraw can detach the paths after Playwright resolves the locator.
        let box: { x: number; y: number } | null;
        await expect.poll(async () => {
            box = await boxes.evaluateAll(paths => {
                if (!paths.length || paths.some(path => !path.isConnected)) return null;
                // West is a single date. Pick the larger box away from its median.
                const rect = paths.map(p => p.getBoundingClientRect()).sort((a, b) => b.height - a.height)[0];
                if (!rect.width || !rect.height) return null;
                return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 4 };
            });
            return box;
        }, { message: 'Expected an attached box with measurable geometry' }).not.toBeNull();
        const start = await page.evaluate(() => window.gw.queries().length);
        await page.mouse.click(box!.x, box!.y);
        await page.getByText('View Data', { exact: true }).click();
        const dialog = page.getByRole('dialog');
        const dates = ['2023-12-31 16:00:00', '2024-01-01 16:00:00', '2024-01-02 16:00:00'];
        await expect(dialog.locator('tbody tr td:nth-child(2)')).toHaveText(dates);
        const profile = dialog.locator('thead tr').last().locator('th').first();
        for (const date of dates) await expect(profile).toContainText(date);
        const members = await page.evaluate(n => {
            const query = window.gw.queries().slice(n).find(q => q.workflow.some(s => s.type === 'view' && s.query.some(v => v.op === 'raw')));
            const rule = query?.workflow.flatMap(s => s.type === 'filter' ? s.filters : []).find(f => f.fid === 'Recorded')?.rule;
            return rule?.type === 'one of' ? rule.value : [];
        }, start);
        expect(members).toHaveLength(3);
        expect(members).toEqual(expect.arrayContaining([BigInt('1704067200000'), '1704153600000', '1704240000000']));
    });

    test(`View Data and temporal filters honor ISO offsets in each row (${engine})`, async ({ page }) => {
        await page.goto(`/tests/e2e/native-renderer.html?board-dates=${engine}&iso-offsets=filter`);
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(() => window.gw.load([{
            name: 'Same instant', renderer: 'native', geom: 'bar', rows: ['Region'], columns: ['Sales'], aggregate: true, useSvg: true,
        }]));
        const bar = page.getByTestId('worksheet-scroll').locator('svg .mark-rect').nth(1).locator('path');
        await expect(bar).toHaveCount(1);
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        await bar.click();
        await page.getByText('View Data', { exact: true }).click();
        const dialog = page.getByRole('dialog');
        // Adjacent milliseconds and the calendar date must not enter this exact range.
        await expect(dialog.locator('tbody tr td:nth-child(2)')).toHaveText(Array(6).fill('2024-02-29 14:15:00'));
        await expect(dialog.locator('tbody tr td:last-child')).toHaveText(['0', '1', '2', '3', '4', '5']);
        await expect(dialog.locator('thead tr').last().locator('th').first()).toContainText('2024-02-29 14:15:00');
    });
}
