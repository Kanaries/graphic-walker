import { expect, test } from '@playwright/test';
import type { ChartRequest } from './native-renderer.fixture';

test('editing a time range recovers from invalid bounds and resets interactive zoom', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?dates');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    const chart: ChartRequest = {
        name: 'Zoom dates', renderer: 'native', geom: 'point', columns: ['Date'], rows: ['Sales'],
        scale: { column: { domainMin: 1e30 } },
    };
    await page.evaluate(c => window.gw.load([c]), chart);
    const canvas = page.getByTestId('worksheet-scroll').locator('canvas');
    await expect(canvas).toBeVisible();
    const idle = () => expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    await idle();
    const plot = () => page.evaluate(async () => {
        const result = await window.gw.host.exportChart();
        if (!result.data || window.gw.host.status() !== 'idle') return ['loading'];
        const svg = new DOMParser().parseFromString(result.data, 'image/svg+xml');
        return Array.from(svg.querySelectorAll('.mark-symbol path'), p => p.getAttribute('transform'));
    });
    const dates = (left: number, right: number) => page.evaluate(([domainMin, domainMax]) => {
        window.gw.setScale({ column: { domainMin, domainMax } });
    }, [Date.UTC(left, 0, 1), Date.UTC(right, 0, 1)]);
    await expect.poll(plot).toHaveLength(7);
    const original = await plot();
    await dates(2025, 2023);
    await expect.poll(plot).not.toEqual(original);
    await idle();
    await expect.poll(plot).toHaveLength(7);
    const reversed = await plot();
    await dates(2023, 2025);
    await expect.poll(plot).not.toEqual(reversed);
    await idle();
    await expect.poll(plot).toHaveLength(7);
    const initial = await plot();
    const area = (await canvas.boundingBox())!;
    await canvas.dispatchEvent('wheel', { clientX: area.x + area.width * 0.6, clientY: area.y + area.height / 2, deltaY: 350, deltaMode: 0 });
    await expect.poll(plot).not.toEqual(initial);
    const zoomed = await plot();
    await dates(2026, 2027);
    await expect.poll(plot).toHaveLength(0);
    await dates(2023, 2025);
    await expect.poll(plot).toHaveLength(7);
    // The date range replaces X zoom without undoing the zoom on Sales.
    const coordinates = (marks: (string | null)[], index: number) => marks.map(m => Number(m?.match(/translate\(([^,]+),([^)]+)\)/)?.[index]));
    const restored = await plot();
    expect(coordinates(restored, 2)).toEqual(coordinates(zoomed, 2));
    expect(coordinates(restored, 1)).not.toEqual(coordinates(zoomed, 1));
    await canvas.dispatchEvent('dblclick', { clientX: area.x + area.width * 0.6, clientY: area.y + area.height / 2 });
    await expect.poll(plot).toEqual(initial);
});

test('editing axis pixel ranges moves the exported marks, zoom anchor and canvas hit targets together', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?dates');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    const chart: ChartRequest = {
        name: 'Axis pixels', renderer: 'native', geom: 'point', columns: ['Date'], rows: ['Sales'], aggregate: false,
        useSvg: true, interactiveScale: true,
        scale: { column: { rangeMax: 90 }, row: { rangeMin: 120 } },
    };
    await page.evaluate(c => window.gw.load([c]), chart);
    const view = page.getByTestId('worksheet-scroll'), svg = view.locator('svg');
    const dots = svg.locator('.mark-symbol path');
    const points = () => dots.evaluateAll(nodes => nodes.map(node => {
        const transform = node.getAttribute('transform')!.match(/translate\(([^,]+),([^)]+)\)/)!;
        return { x: Number(transform[1]), y: Number(transform[2]) };
    }));
    await expect(dots).toHaveCount(7);
    const span = async () => {
        const p = await points();
        return p.length === 7 ? [p[6].x - p[0].x, p[1].y - p[0].y] : [];
    };
    await expect.poll(span).toEqual([90, -60]);
    await page.evaluate(() => window.gw.setScale({ column: { rangeMin: 150, rangeMax: 10 }, row: { rangeMin: 10, rangeMax: 120 } }));
    await expect.poll(span).toEqual([-140, 55]);
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    const before = await points();
    const exported = await page.evaluate(async () => {
        const { data } = await window.gw.host.exportChart();
        const doc = new DOMParser().parseFromString(data, 'image/svg+xml');
        return Array.from(doc.querySelectorAll('.mark-symbol path'), p => p.getAttribute('transform'));
    });
    expect(exported).toEqual(await dots.evaluateAll(nodes => nodes.map(n => n.getAttribute('transform'))));
    const position = before[3], area = (await svg.boundingBox())!;
    const pointer = { clientX: area.x + position.x, clientY: area.y + position.y };
    await svg.dispatchEvent('wheel', { ...pointer, deltaY: 260, deltaMode: 0 });
    await expect.poll(span).not.toEqual([-140, 55]);
    const zoomed = await points();
    expect(zoomed[3].x).toBeCloseTo(position.x, 0);
    expect(zoomed[3].y).toBeCloseTo(position.y, 0);
    await svg.dispatchEvent('dblclick', pointer);
    await expect.poll(points).toEqual(before);
    await page.evaluate(() => window.gw.setDisplay('useSvg', false));
    const canvas = view.locator('canvas');
    await expect(canvas).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    await canvas.hover({ position });
    await expect(view.getByRole('tooltip')).toContainText('Sales: 9');
    await canvas.click({ position });
    await expect.poll(() => page.evaluate(() => window.gw.selected())).toMatchObject({ Date: Date.UTC(2024, 3, 1) });
});
