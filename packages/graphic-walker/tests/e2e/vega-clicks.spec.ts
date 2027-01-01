import { expect, test, type Locator } from '@playwright/test';
import type {} from './native-renderer.fixture';

for (const surface of ['svg', 'canvas']) {
    test(`Vega opens View Data for the first and subsequent bar clicks (${surface})`, async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(() => window.gw.load([{
            name: 'By region', renderer: 'vega-lite', geom: 'bar', useSvg: true, aggregate: true,
            columns: ['Sales'], rows: ['Region'], color: ['Category'],
        }]));
        // Locate both bars on the identical SVG layout, then hit the requested surface.
        const bars = page.locator('.vega-embed svg .mark-rect.role-mark path');
        await expect(bars).toHaveCount(4);
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const positions = await bars.evaluateAll(paths => paths.map(path => {
            const rect = path.getBoundingClientRect();
            const origin = path.closest('svg')!.getBoundingClientRect();
            return { x: rect.x + rect.width / 2 - origin.x, y: rect.y + rect.height / 2 - origin.y };
        }));
        if (surface === 'canvas') await page.evaluate(() => window.gw.setDisplay('useSvg', false));
        const view = page.locator('.vega-embed ' + surface);
        await expect(view).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const dialog = page.getByRole('dialog');
        for (const [index, region, category, count] of [[0, 'East', 'A', 3], [3, 'West', 'B', 1]] as const) {
            await view.click({ position: positions[index] });
            await page.getByText('View Data', { exact: true }).click();
            // The dialog title also says View Data. Its menu sibling must be unmounted.
            await expect(page.getByText('Interpret Data', { exact: true })).toHaveCount(0);
            const orders = dialog.locator('tbody tr');
            await expect(orders).toHaveCount(count);
            await expect(orders.filter({ hasText: region })).toHaveCount(count);
            await expect.poll(() => page.evaluate(() => window.gw.selected())).toMatchObject({ Region: region, Category: category });
            await page.keyboard.press('Escape');
            await expect(dialog).toBeHidden();
        }
    });
}

test('selection matches literal headers even when a path parser would drop punctuation', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?punctuation');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Orders', renderer: 'vega-lite', geom: 'bar', useSvg: true, aggregate: true,
        columns: ['Sales'], rows: ['No.'], color: ['a..b'],
    }]));
    const bars = page.locator('.vega-embed svg .mark-rect.role-mark path');
    await expect(bars).toHaveCount(4);
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    await bars.first().click();
    await page.getByText('View Data', { exact: true }).click();
    await expect(page.getByRole('dialog').locator('tbody tr')).toHaveCount(3);
    await expect.poll(() => page.evaluate(() => window.gw.selected())).toMatchObject({ 'No.': 'East', 'a..b': 'A' });
});

for (const series of ['Region', 'Year facet', 'Year', 'Band']) test('clicking a line selects just its series with ' + series, async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?series');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    const facet = series === 'Region' || series === 'Year facet';
    const key = series === 'Year facet' ? 'Year' : series;
    await page.evaluate(({ facet, key }) => window.gw.load([{
        name: 'Sales', renderer: 'vega-lite', geom: 'line', useSvg: true, aggregate: true,
        rows: facet ? [key, 'Sales'] : ['Sales'], columns: [facet ? 'Subcategory' : 'Category'], color: [facet ? 'Category' : key],
    }]), { facet, key });
    const paths = page.locator('.vega-embed svg .mark-line.role-mark path');
    await expect(paths.first()).toBeAttached();
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    const point = await paths.evaluateAll(nodes => {
        const path = (nodes as SVGPathElement[]).find(node => node.getTotalLength() > 1)!;
        const root = path.getRootNode() as ShadowRoot;
        // Some engines round subpixel clicks outside a thin diagonal stroke.
        // Choose a real hit point on the line, away from either vertex.
        for (let step = 20; step <= 80; step++) {
            const p = path.getPointAtLength(path.getTotalLength() * step / 100).matrixTransform(path.getScreenCTM()!);
            const x = Math.round(p.x), y = Math.round(p.y);
            if (root.elementFromPoint(x, y) === path) return { x, y };
        }
        throw new Error('No point on the visible line accepted a click');
    });
    await page.mouse.click(point.x, point.y);
    const inspect = page.getByText('View Data', { exact: true });
    await expect(inspect).toBeVisible();
    await inspect.click();
    const orders = page.getByRole('dialog').locator('tbody tr');
    const selected = await page.evaluate(() => window.gw.selected());
    expect(Object.keys(selected).sort()).toEqual((facet ? [key, 'Category'] : [key]).sort());
    if (key === 'Band') expect(selected[key]).toHaveLength(2);
    if (facet) expect(selected.Category).toBe('A');
    const east = key !== 'Band' || (selected.Band as number[])[0] > -100;
    const count = facet || !east ? 3 : 4;
    await expect(orders).toHaveCount(count);
    await expect(orders.filter({ hasText: east ? 'East' : 'West' })).toHaveCount(count);
});

test('date-only strings on Text still select the right bar group', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?dateOnly');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Recorded orders', renderer: 'vega-lite', geom: 'bar', useSvg: true, aggregate: true,
        columns: ['Sales'], rows: ['Region'], text: ['Recorded'],
    }]));
    const bar = page.locator('.vega-embed svg .mark-rect.role-mark path[aria-label*="sum(Sales): 30"]');
    await expect(bar).toHaveCount(1);
    const box = (await bar.boundingBox())!;
    await page.mouse.click(box.x + box.width * .85, box.y + box.height / 2);
    await page.getByText('View Data', { exact: true }).click();
    const rows = page.getByRole('dialog').locator('tbody tr');
    await expect(rows).toHaveCount(2);
    await expect.poll(() => page.evaluate(() => window.gw.selected())).toMatchObject({ Region: 'East', Recorded: '2024-01-05' });
});

function paintedPosition(path: Locator) {
    return path.evaluate(mark => {
        const root = mark.getRootNode() as ShadowRoot;
        const box = mark.getBoundingClientRect();
        const origin = mark.closest('svg')!.getBoundingClientRect();
        for (const fraction of [.5, .3, .1, .7, .9]) {
            const x = Math.round(box.x + box.width * fraction);
            for (let y = Math.ceil(box.y); y <= box.bottom; y++) {
                if (root.elementFromPoint(x, y) === mark && root.elementFromPoint(x, y + 2) === mark) {
                    return { x: x - origin.x, y: y + 1 - origin.y };
                }
            }
        }
        throw new Error('No visible point inside the series');
    });
}

test('Shift-deselecting one of two imputed areas retains the other area’s aliased series', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?series&punctuation');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Dated sales', renderer: 'vega-lite', geom: 'area', useSvg: true, aggregate: true,
        rows: ['Sales'], columns: ['Recorded'], color: ['No.'], opacity: ['Category'],
    }]));
    const svg = page.locator('.vega-embed svg');
    // Both paths start with an imputed zero. Neither first tuple contains the alias for No.
    const areas = svg.locator('.mark-area.role-mark path[aria-label*="sum(Sales): 0"]');
    await expect(areas).toHaveCount(3);
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    const a = await paintedPosition(areas.and(page.locator('[aria-label*="No.: West; Category: A"]')));
    const b = await paintedPosition(areas.and(page.locator('[aria-label*="No.: East; Category: B"]')));
    const menu = page.getByText('View Data', { exact: true });
    await svg.click({ position: a });
    for (let i = 0; i < 2; i++) {
        await expect(menu).toBeVisible();
        await page.mouse.click(11, 11);
        await expect(menu).toBeHidden();
        await svg.click({ position: b, modifiers: ['Shift'] });
    }
    await menu.click();
    expect(await page.evaluate(() => window.gw.selected())).toEqual({ 'No.': 'West', Category: 'A' });
    const rows = page.getByRole('dialog').locator('tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'West' })).toHaveCount(2);
});

for (const geom of ['area', 'trail'] as const) {
    test(`Vega ${geom} keeps the facet and opacity group across dates on Canvas`, async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html?series');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(geom => window.gw.load([{
            name: 'Dated sales', renderer: 'vega-lite', geom, useSvg: true, aggregate: true,
            rows: ['Region', 'Sales'], columns: ['Recorded'], opacity: ['Category'],
            ...(geom === 'area' ? { text: ['Subcategory'] } : { sizeFields: ['Subcategory'] }),
        }]), geom);
        const path = page.locator(`.vega-embed svg .mark-${geom}.role-mark path[aria-label*="East"][aria-label*="Category: A"]`);
        await expect(path).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        // Use a painted position inside the path, then click the same location on Canvas.
        const position = await paintedPosition(path);
        await page.evaluate(() => window.gw.setDisplay('useSvg', false));
        const canvas = page.locator('.vega-embed canvas');
        await expect(canvas).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        await canvas.click({ position });
        await page.getByText('View Data', { exact: true }).click();
        expect(await page.evaluate(() => window.gw.selected())).toEqual({ Region: 'East', Category: 'A' });
        const rows = page.getByRole('dialog').locator('tbody tr');
        await expect(rows).toHaveCount(3);
        await expect(rows.filter({ hasText: 'a1' })).toHaveCount(2);
        await expect(rows.filter({ hasText: 'a2' })).toHaveCount(1);
    });
}
