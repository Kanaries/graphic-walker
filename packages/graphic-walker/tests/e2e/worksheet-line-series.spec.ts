import { expect, test, type Locator, type Page } from '@playwright/test';
import type { IChart } from '@kanaries/graphic-walker';
import type {} from './datasets.fixture';
import type {} from './native-renderer.fixture';

type Scenario = 'series' | 'facet' | 'having' | 'point' | 'limited aggregate' | 'limited raw' | 'duplicate raw';

async function linePosition(paths: Locator, count = 1, vertex = false) {
    // A redraw can detach paths between Playwright resolving the locator and measuring the line.
    let position: { x: number; y: number } | null;
    await expect.poll(async () => {
        position = await paths.evaluateAll((nodes, { count, vertex }) => {
            if (nodes.length !== count || nodes.some(node => !node.isConnected)) return null;
            const line = (nodes as SVGPathElement[]).sort((a, b) => b.getTotalLength() - a.getTotalLength())[0];
            const svg = line.ownerSVGElement;
            const matrix = line.getScreenCTM();
            const length = line.getTotalLength();
            if (!svg || !matrix || !(length > 0)) return null;
            const frame = svg.getBoundingClientRect();
            const p = line.getPointAtLength(length * (vertex ? 1 : 0.5)).matrixTransform(matrix);
            return { x: Math.round(p.x) - frame.x, y: Math.round(p.y) - frame.y };
        }, { count, vertex });
        return position;
    }, { message: `Expected ${count} attached line paths with measurable geometry` }).not.toBeNull();
    return position!;
}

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
        e.color = scenario === 'facet' || scenario === 'having' ? [{ ...region, joinPath: amount.joinPath }] : [customer];
        e.details = [];
        if (scenario === 'series' || scenario === 'facet') e.filters = [];
        if (scenario === 'limited aggregate' || scenario === 'limited raw' || scenario === 'duplicate raw') {
            chart.config.limit = 2;
            chart.config.defaultAggregated = scenario === 'limited aggregate';
            e.color = scenario === 'limited raw' ? [{ ...region, joinPath: amount.joinPath }] : [];
            e.filters = [];
            if (scenario === 'limited aggregate') e.columns[0].sort = 'descending';
        }
        window.datasets.reopen(JSON.stringify(chart));
    }, scenario);
    const sheet = page.getByTestId('worksheet-scroll');
    const paths = sheet.locator('svg .mark-path.role-mark path[stroke][d*="L"]');
    const lineCount = scenario === 'facet' ? 2 : 1;
    await expect(paths).toHaveCount(lineCount);
    // Reuse the SVG segment coordinates on the Canvas rendering of the same chart.
    const position = await linePosition(paths, lineCount, scenario === 'point');
    if (renderer === 'canvas') {
        await page.evaluate(() => {
            const chart: IChart = JSON.parse(window.datasets.save());
            chart.layout.useSvg = false;
            window.datasets.reopen(JSON.stringify(chart));
        });
        await expect(sheet.locator('canvas')).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.datasets.svg())).toContain(scenario.includes('raw') || scenario === 'limited aggregate' ? 'Figs' : 'Limes');
    }
    const before = await page.evaluate(() => window.datasets.queries.length);
    await sheet.locator(renderer).click({ position });
    await page.getByText('View Data', { exact: true }).click();
    const dialog = page.getByRole('dialog');
    if (scenario === 'limited aggregate' || scenario === 'having') {
        // Top two orders overall, or East orders with sum(Total) >= 30.
        // East/Limes totals only 3. West/Limes qualifies but belongs to another series.
        const count = scenario === 'having' ? 106 : 107;
        await expect(dialog).toContainText(`${count} rows`);
        await expect(dialog.locator('tbody tr')).toHaveCount(100);
        await expect(dialog.locator('tbody tr').filter({ hasNotText: 'Figs' })).toHaveCount(0);
        await dialog.getByRole('button', { name: 'Next' }).click();
        await expect(dialog.locator('tbody tr')).toHaveCount(count - 100);
        await expect(dialog.locator('tbody')).toContainText('Plums');
        await expect(dialog.locator('tbody')).not.toContainText('Limes');
        if (scenario === 'having') await expect(dialog.locator('tbody')).not.toContainText('West');
        return;
    }
    if (scenario === 'limited raw') {
        await expect(dialog.locator('tbody tr')).toHaveCount(2);
        await expect(dialog.locator('tbody tr').filter({ hasText: 'East' })).toHaveCount(2);
        await expect(dialog.locator('tbody tr').last().getByRole('cell').last()).toHaveText('2');
        return;
    }
    if (scenario === 'duplicate raw') {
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
    for (const scenario of ['limited aggregate', 'limited raw', 'duplicate raw'] as const) {
        test(`a line segment respects the plotted row limit for ${scenario} (${renderer})`, async ({ page }) => clickLine(page, renderer, scenario));
    }
    test(`a line segment selects all orders of the joined customer (${renderer})`, async ({ page }) => clickLine(page, renderer, 'series'));
    test(`a line segment keeps both the facet and its color (${renderer})`, async ({ page }) => clickLine(page, renderer, 'facet'));
    test(`a filtered line includes only qualifying orders in its region (${renderer})`, async ({ page }) => clickLine(page, renderer, 'having'));
    test(`a line vertex still identifies one qualifying aggregate group (${renderer})`, async ({ page }) => clickLine(page, renderer, 'point'));
}

test('Auto inspects only the two dates in a limited temporal line', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?series');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Sales by date', geom: 'auto', useSvg: true, aggregate: true, limit: 2,
        columns: ['Recorded'], rows: ['Sales'], color: ['Region'],
    }]));
    const svg = page.getByTestId('worksheet-scroll').locator('svg');
    const line = svg.locator('.mark-path.role-mark path[stroke][d*="L"]');
    await expect(line).toHaveCount(1);
    await svg.click({ position: await linePosition(line) });
    await page.getByText('View Data', { exact: true }).click();
    const rows = page.getByRole('dialog').locator('tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(rows.first().getByRole('cell', { name: '10', exact: true })).toBeVisible();
    await expect(rows.last().getByRole('cell', { name: '20', exact: true })).toBeVisible();
});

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
