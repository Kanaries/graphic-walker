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
