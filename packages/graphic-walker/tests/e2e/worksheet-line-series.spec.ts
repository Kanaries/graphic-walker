import { expect, test, type Page } from '@playwright/test';
import type { IChart } from '@kanaries/graphic-walker';
import type {} from './datasets.fixture';

type Scenario = 'series' | 'facet' | 'having' | 'point';

async function clickLine(page: Page, renderer: 'svg' | 'canvas', scenario: Scenario) {
    await page.goto('/tests/e2e/datasets.html?boxes');
    await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('Alicia');
    await page.evaluate(scenario => {
        const chart: IChart = JSON.parse(window.datasets.save());
        const e = chart.encodings;
        const [customer] = e.rows, [amount] = e.columns, [order, region] = e.details;
        chart.config.geoms = ['line'];
        e.rows = scenario === 'facet' ? [customer, amount] : [amount];
        e.columns = [{ ...order, joinPath: amount.joinPath }];
        e.color = scenario === 'facet' ? [{ ...region, joinPath: amount.joinPath }] : [customer];
        e.details = [];
        if (scenario === 'series' || scenario === 'facet') e.filters = [];
        window.datasets.reopen(JSON.stringify(chart));
    }, scenario);
    const sheet = page.getByTestId('worksheet-scroll');
    const paths = sheet.locator('svg .mark-path.role-mark path[stroke][d*="L"]');
    await expect(paths).toHaveCount(scenario === 'facet' ? 2 : 1);
    // The longest line runs from Figs to Limes, for Alicia (East in the faceted view).
    // Reuse these exact screen coordinates on the Canvas rendering of the same chart.
    const position = await paths.evaluateAll((nodes, vertex) => {
        const line = (nodes as SVGPathElement[]).sort((a, b) => b.getTotalLength() - a.getTotalLength())[0];
        const frame = line.closest('svg')!.getBoundingClientRect();
        const p = line.getPointAtLength(line.getTotalLength() * (vertex ? 1 : 0.5)).matrixTransform(line.getScreenCTM()!);
        return { x: Math.round(p.x) - frame.x, y: Math.round(p.y) - frame.y };
    }, scenario === 'point');
    if (renderer === 'canvas') {
        await page.evaluate(() => {
            const chart: IChart = JSON.parse(window.datasets.save());
            chart.layout.useSvg = false;
            window.datasets.reopen(JSON.stringify(chart));
        });
        await expect(sheet.locator('canvas')).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain('Limes');
    }
    const before = await page.evaluate(() => window.datasets.queries.length);
    await sheet.locator(renderer).click({ position });
    await page.getByText('View Data', { exact: true }).click();
    const dialog = page.getByRole('dialog');
    if (scenario === 'having') {
        await expect(dialog).toContainText('This selection does not identify a single group');
        await expect(dialog.locator('tbody tr')).toHaveCount(0);
        expect(await page.evaluate(n => window.datasets.queries.slice(n).some(q =>
            q.workflow.some(s => s.type === 'view' && s.query.some(v => v.op === 'raw'))), before)).toBe(false);
        return;
    }
    const count = scenario === 'point' ? 3 : scenario === 'facet' ? 106 : 109;
    await expect(dialog).toContainText(`${count} rows`);
    const rows = dialog.locator('tbody tr');
    await expect(rows).toHaveCount(Math.min(count, 100));
    if (scenario !== 'point') {
        await expect(rows.first()).toContainText('Figs');
        await dialog.getByRole('button', { name: 'Next' }).click();
        await expect(rows).toHaveCount(count - 100);
    }
    await expect(dialog.locator('tbody')).toContainText('Limes');
    await expect(rows.filter({ hasNotText: 'Alicia' })).toHaveCount(0);
    if (scenario === 'point') await expect(rows.filter({ hasNotText: 'Limes' })).toHaveCount(0);
    if (scenario === 'facet') await expect(rows.filter({ hasNotText: 'East' })).toHaveCount(0);
}

for (const renderer of ['svg', 'canvas'] as const) {
    test(`a line segment selects all orders of the joined customer (${renderer})`, async ({ page }) => clickLine(page, renderer, 'series'));
    test(`a line segment keeps both the facet and its color (${renderer})`, async ({ page }) => clickLine(page, renderer, 'facet'));
    test(`a line spanning multiple aggregate groups cannot expose their unfiltered rows (${renderer})`, async ({ page }) => clickLine(page, renderer, 'having'));
    test(`a line vertex still identifies one qualifying aggregate group (${renderer})`, async ({ page }) => clickLine(page, renderer, 'point'));
}

for (const edit of ['change mark', 'split by Details'] as const) {
    test(`line selection clears on ${edit} without changing the single-dataset query`, async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(edit => window.gw.load([{
            name: 'Sales', geom: 'line', useSvg: true, aggregate: true, columns: ['Category'], rows: ['Sales'],
            ...(edit === 'change mark' ? { color: ['Region'] } : { details: ['Region'] }),
        }]), edit);
        const sheet = page.getByTestId('worksheet-scroll');
        const strokes = sheet.locator('svg .mark-path.role-mark path[stroke][d*="L"]');
        await expect(strokes).toHaveCount(edit === 'change mark' ? 2 : 1);
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const before = await page.evaluate(() => window.gw.queries().length);
        const point = await strokes.first().evaluate(node => {
            const path = node as SVGPathElement;
            const root = path.getRootNode() as ShadowRoot;
            for (let step = 20; step <= 80; step++) {
                const p = path.getPointAtLength(path.getTotalLength() * step / 100).matrixTransform(path.getScreenCTM()!);
                const x = Math.round(p.x), y = Math.round(p.y);
                if (root.elementFromPoint(x, y) === path) return { x, y };
            }
            throw new Error('No hit on line stroke');
        });
        await page.mouse.click(point.x, point.y);
        const menu = page.getByText('View Data', { exact: true });
        await expect(menu).toBeVisible();
        // Click outside the menu on its backdrop. Moving out of a shadow
        // tree alone does not reliably dispatch a mouseleave in WebKit.
        await page.locator('.absolute.inset-0').filter({ has: menu }).click({ position: { x: 4, y: 4 } });
        await expect(menu).toBeHidden();
        if (edit === 'change mark') {
            await expect(sheet.locator('svg path[opacity="0.25"]').first()).toBeAttached();
            await page.evaluate(() => window.gw.setGeom('bar'));
            await expect(strokes).toHaveCount(0);
            await expect(sheet.locator('svg .mark-rect path[aria-label]')).toHaveCount(4);
        } else {
            await page.getByRole('checkbox', { name: 'Split paths by Details' }).check();
            await expect(strokes).toHaveCount(2);
        }
        await expect(sheet.locator('svg path[opacity="0.25"]')).toHaveCount(0);
        expect(await page.evaluate(() => window.gw.queries().length)).toBe(before);
    });
}
