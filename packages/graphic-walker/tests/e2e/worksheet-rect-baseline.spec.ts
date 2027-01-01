import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

for (const aggregate of [true, false]) {
    test(`nested rectangles remain selectable and can switch to compact cells, aggregate = ${aggregate}`, async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(aggregate => window.gw.load([{
            name: 'Costs', geom: 'rect', columns: ['Cost'], rows: ['Category'], color: ['Region'], useSvg: true, aggregate,
        }]), aggregate);
        const baseline = page.getByRole('checkbox', { name: 'Extend rectangles to the baseline' });
        await expect(baseline).toBeChecked();
        const view = page.getByTestId('worksheet-scroll');
        const svg = view.locator('svg');
        await expect(svg).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const marks = svg.locator('.mark-rect').nth(1).locator('path');
        const widths = () => marks.evaluateAll(nodes => nodes.map(n => (n as SVGGraphicsElement).getBBox().width));
        await expect(marks).toHaveCount(aggregate ? 4 : 7);
        const row = await marks.evaluateAll(nodes => {
            // Read SVG units directly. Firefox rounds CSS bounds to layout units.
            const boxes = nodes.map(n => (n as SVGGraphicsElement).getBBox());
            const first = Math.min(...boxes.map(r => r.y));
            return boxes.filter(b => b.y === first).map(b => ({ x: b.x, y: b.y + b.height / 2, width: b.width }));
        });
        // A/East has a smaller value (14) than the later A/West (17).
        // Painting in query order would hide the East rectangle completely.
        expect(row).toHaveLength(aggregate ? 2 : 5);
        const wide = row[0], narrow = row[row.length - 1];
        expect(narrow.x).toBeCloseTo(wide.x);
        expect(narrow.width / wide.width).toBeCloseTo(aggregate ? 14 / 17 : 1 / 12);
        const inner = { x: narrow.x + narrow.width / 2, y: narrow.y };
        const outer = { x: wide.x + .97 * wide.width, y: wide.y };
        const east = aggregate ? 'sum(Cost): 14' : 'Cost: 1';
        const west = aggregate ? 'sum(Cost): 17' : 'Cost: 12';
        await svg.hover({ position: inner });
        await expect(view.getByRole('tooltip')).toContainText(east);
        await svg.hover({ position: outer });
        await expect(view.getByRole('tooltip')).toContainText(west);
        const image = await page.evaluate(() => window.gw.host.exportChart());
        expect(image.chartType).toBe('worksheet');
        expect(image.data).not.toMatch(/NaN|Infinity/);
        const exported = await page.evaluate(data => {
            const doc = new DOMParser().parseFromString(data, 'image/svg+xml');
            const paths = doc.querySelectorAll('.mark-rect')[1].querySelectorAll('path');
            return Array.from(paths, path => path.getAttribute('d'));
        }, image.data);
        expect(exported).toEqual(await marks.evaluateAll(nodes => nodes.map(n => n.getAttribute('d'))));
        await baseline.uncheck();
        await expect.poll(widths).toEqual(Array(aggregate ? 4 : 7).fill(10));
        expect(await page.evaluate(() => window.gw.saved()[0].layout.rectFromBaseline)).toBe(false);
        await page.evaluate(() => window.gw.setRenderer('vega-lite'));
        await expect(baseline).toHaveCount(0);
        await page.evaluate(() => window.gw.setRenderer('native'));
        await expect(baseline).not.toBeChecked();
        await baseline.check();
        await expect.poll(async () => Math.max(...await widths())).toBeCloseTo(wide.width);
        await page.evaluate(() => window.gw.setDisplay('useSvg', false));
        const canvas = view.locator('canvas');
        await expect(canvas).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const png = await page.evaluate(async () => (await window.gw.host.exportResult('data-url')).charts[0].data);
        expect(png).toMatch(/^data:image\/png;base64,/);
        await canvas.hover({ position: outer });
        await expect(view.getByRole('tooltip')).toContainText(west);
        await canvas.hover({ position: inner });
        await expect(view.getByRole('tooltip')).toContainText(east);
        await canvas.click({ position: inner });
        await expect.poll(() => page.evaluate(() => window.gw.selected())).toMatchObject({
            Category: 'A', Region: 'East', ...(!aggregate ? { Cost: 1 } : {}),
        });
        await expect(page.getByText('View Data', { exact: true })).toBeVisible();
    });
}

test('category heat maps have no axis to extend', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{ name: 'Sales', geom: 'rect', columns: ['Category'], rows: ['Region'], color: ['Sales'] }]));
    await expect(page.getByTestId('worksheet-scroll')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Extend rectangles to the baseline' })).toHaveCount(0);
});

test('a date and a measure both span their scales through zoom, reset and reverse', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?dates');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'History', geom: 'rect', columns: ['Date'], rows: ['Sales'], sizeFields: ['Cost'], useSvg: true,
    }]));
    const view = page.getByTestId('worksheet-scroll');
    const svg = view.locator('svg');
    const marks = svg.locator('.mark-rect').nth(1).locator('path');
    await expect(marks).toHaveCount(7);
    const plot = () => marks.evaluateAll(nodes => {
        return nodes.map(n => {
            const b = (n as SVGGraphicsElement).getBBox();
            return { x: b.x, bottom: b.y + b.height, width: b.width, height: b.height };
        }).sort((a, b) => a.width - b.width);
    });
    const original = await plot();
    const [jan, feb] = original;
    expect(jan.width).toBeCloseTo(1);
    for (const r of original) {
        expect(r.x).toBeCloseTo(jan.x);
        expect(r.bottom).toBeCloseTo(jan.bottom);
    }
    expect(jan.height / feb.height).toBeCloseTo(.5);
    expect(feb.width / original[6].width).toBeCloseTo(31 / 182);
    await svg.hover({ position: { x: feb.x + feb.width / 2, y: feb.bottom - .95 * feb.height } });
    await expect(view.getByRole('tooltip')).toContainText('sum(Cost): 9');
    const box = (await svg.boundingBox())!;
    const center = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
    await svg.dispatchEvent('wheel', { ...center, deltaY: 350, deltaMode: 0 });
    await expect.poll(async () => (await plot())[1]?.x).toBeGreaterThan(feb.x);
    const zoomed = await plot();
    expect(zoomed[0].width).toBeCloseTo(1);
    expect(zoomed[1].width).toBeLessThan(feb.width);
    expect(zoomed[1].width / zoomed[6].width).toBeCloseTo(31 / 182);
    await svg.dispatchEvent('dblclick', center);
    await expect.poll(plot).toEqual(original);
    await page.evaluate(() => window.gw.setScale({ column: { domainMin: Date.UTC(2024, 6, 1), domainMax: Date.UTC(2024, 0, 1) } }));
    await expect.poll(plot).not.toEqual(original);
    await expect(marks).toHaveCount(7);
    const reversed = await plot();
    expect(reversed[0].width).toBeCloseTo(1);
    expect(reversed[0].height / reversed[6].height).toBeCloseTo(7 / 10);
    expect(reversed[1].width / reversed[6].width).toBeCloseTo(30 / 182);
});
