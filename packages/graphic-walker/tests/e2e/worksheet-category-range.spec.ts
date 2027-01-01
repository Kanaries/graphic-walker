import { expect, test, type Page } from '@playwright/test';
import type { ChartRequest } from './native-renderer.fixture';

const base: ChartRequest = {
    name: 'Sales', renderer: 'native', geom: 'circle', useSvg: true, interactiveScale: true,
    columns: ['Region'], rows: ['Sales'], size: { mode: 'fixed', width: 520, height: 360 },
};

async function open(page: Page, chart: ChartRequest) {
    await page.goto('/tests/e2e/native-renderer.html');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(chart => window.gw.load([chart]), chart);
    const view = page.getByTestId('worksheet-scroll');
    await expect(view.locator('svg')).toContainText('East');
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    return view;
}

const points = (page: Page) => page.evaluate(async () => {
    const result = await window.gw.host.exportResult('svg');
    const svg = new DOMParser().parseFromString(result.combinedData!, 'image/svg+xml');
    return Array.from(svg.querySelectorAll('g.mark-symbol path'), mark => {
        const [x, y] = mark.getAttribute('transform')!.slice(10).split(')')[0].split(',').map(Number);
        return { x, y };
    });
});

for (const axis of ['row', 'column'] as const) {
    test('saved category range survives reload and host edits on ' + axis, async ({ page }) => {
        const chart = axis === 'column' ? base : { ...base, columns: ['Sales'], rows: ['Region'] };
        await open(page, chart);
        const coord = axis === 'column' ? 'x' : 'y';
        const gap = async () => {
            const p = await points(page);
            return p.length === 2 ? p[1][coord] - p[0][coord] : NaN;
        };
        await page.evaluate(axis => window.gw.setScale({ [axis]: { rangeMin: 114, rangeMax: 14 } }), axis);
        await expect.poll(gap).toBe(-50);
        await page.evaluate(c => window.gw.load([{ ...c, scale: window.gw.saved()[0].layout.scale }]), chart);
        await expect.poll(gap).toBe(-50);
        const before = await page.evaluate(axis => {
            window.gw.setScale({ [axis]: { rangeMin: 10 } });
            window.gw.setScales({ [axis]: () => ({ range: [30, 160], domain: ['East', 'Gap', 'West'] }) });
            return window.gw.queries().length;
        }, axis);
        await expect.poll(gap).toBe(100);
        expect(await page.evaluate(() => window.gw.saved()[0].layout.scale)).toEqual({ [axis]: { rangeMin: 10 } });
        expect(await page.evaluate(() => window.gw.queries().length)).toBe(before);
    });
}

test('reversed category slots stay put through value zoom and reset and preserve the clicked category', async ({ page }) => {
    const svg = (await open(page, base)).locator('svg');
    await page.evaluate(() => window.gw.setScales({ column: { domain: ['West', 'Gap', 'East'], range: [200, 20] } }));
    await expect(svg).toContainText('Gap');
    const [east, west] = await points(page);
    // Value tick labels may resize the left gutter as the domain changes.
    const plotLeft = () => svg.locator('g.mark-rect path').first().evaluate(node => (node as SVGGraphicsElement).getBBox().x);
    const left = await plotLeft();
    expect([east.x - left, west.x - left]).toEqual([50, 170]);
    const box = (await svg.boundingBox())!;
    const at = { clientX: box.x + west.x, clientY: box.y + west.y };
    await svg.dispatchEvent('wheel', { ...at, deltaY: 240, deltaMode: 0 });
    await expect.poll(async () => (await points(page))[0].y).toBeGreaterThan(east.y);
    const zoomedLeft = await plotLeft();
    expect((await points(page)).map(p => p.x - zoomedLeft)).toEqual([50, 170]);
    await svg.dispatchEvent('dblclick', at);
    await expect.poll(() => points(page)).toEqual([east, west]);
    await svg.click({ position: east });
    await expect.poll(() => page.evaluate(() => window.gw.selected())).toEqual({ Region: 'East' });
});

test('a large row range scrolls to the last mark, exports both, and resets to the original extent', async ({ page }) => {
    const view = await open(page, { ...base, columns: ['Sales'], rows: ['Region'], interactiveScale: false });
    const svg = view.locator('svg');
    const before = await points(page);
    await page.evaluate(() => window.gw.setScales({ row: { range: [0, 1600] } }));
    await expect.poll(() => view.evaluate(node => node.scrollHeight)).toBeGreaterThan(1600);
    const [east, west] = await points(page);
    expect(west.y - east.y).toBe(800);
    await view.evaluate(node => { node.scrollTop = 1040; });
    await expect(svg).toContainText('West');
    await expect(svg).not.toContainText('East');
    await svg.hover({ position: { x: west.x, y: west.y - 1040 } });
    await expect(view.getByRole('tooltip')).toContainText('Region: West');
    const png = await page.evaluate(async () => {
        const img = new Image();
        img.src = (await window.gw.host.exportResult('data-url')).charts[0].data;
        await img.decode();
        return img.height;
    });
    expect(png).toBeGreaterThan(1600);
    await page.evaluate(() => window.gw.setScales());
    await expect.poll(() => points(page)).toEqual(before);
    await expect.poll(() => view.evaluate(node => node.scrollTop)).toBe(0);
});

test('wheel, pan and reset affect the value axis over either side of a short category range', async ({ page }) => {
    const svg = (await open(page, base)).locator('svg');
    await page.evaluate(() => window.gw.setScales({ column: { range: [80, 180] } }));
    await expect.poll(async () => {
        const [a, b] = await points(page);
        return b.x - a.x;
    }).toBe(50);
    const before = await points(page);
    const box = (await svg.boundingBox())!;
    const left = { clientX: box.x + 85, clientY: box.y + 125 };
    const right = { clientX: box.x + 370, clientY: box.y + 125 };
    await svg.dispatchEvent('wheel', { ...right, deltaY: 240, deltaMode: 0 });
    await expect.poll(async () => (await points(page))[0].y).toBeGreaterThan(before[0].y);
    const zoomed = await points(page);
    await page.mouse.move(left.clientX, left.clientY);
    await page.mouse.down();
    await page.mouse.move(left.clientX, left.clientY + 20, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await points(page))[0].y).toBeGreaterThan(zoomed[0].y);
    await svg.dispatchEvent('dblclick', right);
    await expect.poll(() => points(page)).toEqual(before);
});
