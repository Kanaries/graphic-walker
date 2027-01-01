import { expect, test } from '@playwright/test';
import type { IChart } from '@kanaries/graphic-walker';
import type {} from './datasets.fixture';

for (const renderer of ['svg', 'canvas']) for (const scenario of ['limit', 'having', 'color', 'outlier'] as const) {
    test(`folded box details keep the plotted groups for ${scenario} (${renderer})`, async ({ page }) => {
        const outlier = scenario === 'outlier';
        await page.goto('/tests/e2e/datasets.html?' + (outlier ? 'boxes' : 'split=color'));
        await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('Alicia');
        await page.evaluate(scenario => {
            const chart: IChart = JSON.parse(window.datasets.save());
            const e = chart.encodings;
            const key = e.dimensions.find(f => f.fid === 'gw_mea_key_fid')!;
            const value = e.measures.find(f => f.fid === 'gw_mea_val_fid')!;
            const [total] = e.columns;
            // Dataset fields are stored by the pair of field and dataset ids.
            chart.config.folds = [JSON.stringify([total.fid, total.dataset]), 'gw_count_fid'];
            if (scenario === 'limit') {
                chart.config.limit = 2;
                e.measures = e.measures.map(f => f.fid === total.fid ? total : f);
                e.rows = [e.rows[0], key];
            } else {
                e.rows = [key];
            }
            e.columns = [value];
            e.color = scenario === 'color' ? [{ ...value, aggName: 'mean' }] : [];
            e.filters = scenario === 'having' ? [{ ...e.filters[0], joinPath: undefined }] : [];
            window.datasets.reopen(JSON.stringify(chart));
        }, scenario);
        // The axis title is shortened to fit the available space, which
        // depends on browser fonts. Folded labels can include sum(...) too.
        const ready = () => expect.poll(() => page.evaluate(async () => {
            const svg = new DOMParser().parseFromString(await window.datasets.svg(), 'image/svg+xml');
            return Array.from(svg.querySelectorAll('text'), t => t.textContent);
        })).toEqual(expect.arrayContaining([expect.stringContaining('Row'), expect.stringContaining('Total')]));
        await ready();
        const sheet = page.getByTestId('worksheet-scroll');
        const svg = sheet.locator('svg');
        const targets = outlier ? svg.locator('.mark-symbol').first().locator('path') : svg.locator('.mark-rect').nth(1).locator('path');
        await expect(targets.first()).toBeAttached();
        // The larger box uses Total. Click away from the median and whiskers.
        const position = await targets.evaluateAll((paths, point) => {
            const frame = paths[0].closest('svg')!.getBoundingClientRect();
            const boxes = paths.map(p => p.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height);
            const target = point ? paths[0].getBoundingClientRect() : boxes[0];
            return { x: target.x - frame.x + target.width * (point ? 0.5 : 0.25), y: target.y - frame.y + target.height / 2 };
        }, outlier);
        if (renderer === 'canvas') {
            await page.evaluate(() => {
                const chart: IChart = JSON.parse(window.datasets.save());
                chart.layout.useSvg = false;
                window.datasets.reopen(JSON.stringify(chart));
            });
            await expect(sheet.locator('canvas')).toBeVisible();
            await ready();
        }
        const surface = sheet.locator(renderer);
        await surface.hover({ position });
        await expect(page.getByRole('tooltip')).toContainText('Total');
        if (scenario === 'color') await expect(page.getByRole('tooltip')).toContainText('mean(Measure values): 15');
        const before = await page.evaluate(() => window.datasets.queries.length);
        await surface.click({ position });
        await page.getByText('View Data', { exact: true }).click();
        const selection = await page.evaluate(() => window.datasets.selection());
        expect(selection.mark).toEqual(outlier ? { name: 'Figs', region: 'East' } : scenario === 'limit' ? { 'wvjl67o803.name': 'Alicia' } : {});
        expect(JSON.stringify(selection)).not.toMatch(/__ws_|gw_mea_/);
        const dialog = page.getByRole('dialog');
        const rows = dialog.locator('tbody tr');
        if (outlier) {
            await expect(dialog).toContainText('105 rows');
            await expect(rows.first()).toContainText('Figs');
            await expect(rows.first()).toContainText('East');
        } else if (scenario === 'having') {
            await expect(rows).toHaveCount(11);
            await expect(rows.filter({ hasText: 'Berries' })).toHaveCount(0);
        } else {
            const picker = dialog.getByRole('combobox', { name: 'Matching group' });
            await expect(picker.locator('option')).toHaveCount(scenario === 'limit' ? 2 : 3);
            await expect(picker).not.toContainText(/__ws_|gw_mea_/);
            await expect(rows).toHaveCount(2);
            await expect(rows.first()).toContainText('Figs');
            await expect(rows.first()).toContainText('East');
            await picker.selectOption({ index: 1 });
            await expect(rows).toHaveCount(4);
            await expect(rows.first()).toContainText('Limes');
            await expect(rows.first()).toContainText('West');
            if (scenario === 'color') {
                await picker.selectOption({ index: 2 });
                await expect(rows).toHaveCount(1);
                await expect(rows.first()).toContainText('Berries');
            }
        }
        const queries = await page.evaluate(n => window.datasets.queries.slice(n), before);
        const raw = queries.filter(q => q.workflow.some(s => s.type === 'view' && s.query.some(v => v.op === 'raw')));
        expect(raw.length).toBeGreaterThan(0);
        expect(JSON.stringify(raw)).not.toMatch(/__ws_|gw_mea_/);
        if (scenario === 'limit') {
            expect(queries[0].limit).toBe(2);
            // On chart replacement the previous mark no longer has its private drawing request.
            const changed = await page.evaluate(() => {
                const n = window.datasets.queries.length;
                const chart: IChart = JSON.parse(window.datasets.save());
                window.datasets.reopen(JSON.stringify({ ...chart, visId: 'other', name: 'Other' }));
                return n;
            });
            await expect(dialog).toContainText('does not identify a single group');
            await expect(rows).toHaveCount(0);
            expect(await page.evaluate(n => window.datasets.queries.slice(n).some(q =>
                q.workflow.some(s => s.type === 'view' && s.query.some(v => v.op === 'raw'))), changed)).toBe(false);
        }
    });
}
