import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

test.skip(({ browserName }) => browserName !== 'chromium', 'Force classic scrollbars via the Chromium scrollbar pseudo-element.');
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

for (const useSvg of [false, true]) test('classic horizontal scrollbars keep a fitted ' + (useSvg ? 'SVG' : 'canvas') + ' chart within its height', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?viewer');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.setColorScale({ domain: ['A', 'B', 'XXXXXXXXX'], range: ['red', 'blue', 'green'] }));
    await page.evaluate(useSvg => window.gw.load([{
        name: 'Sales', renderer: 'native', geom: 'bar', rows: ['Region', 'Category', 'Subcategory'], columns: ['Sales'], color: ['Category'],
        size: { mode: 'fixed', width: 500, height: 350 }, useSvg,
    }]), useSvg);
    const host = page.getByTestId('worksheet-scroll');
    await expect(host.locator(useSvg ? 'svg.marks' : 'canvas.marks')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    const queries = await page.evaluate(() => window.gw.queries().length);
    await host.evaluate(el => {
        const style = document.createElement('style');
        style.textContent = '[data-testid="worksheet-scroll"]::-webkit-scrollbar { width: 15px; height: 15px; }';
        el.parentElement!.appendChild(style);
    });

    const measure = () => host.evaluate(async (el: HTMLElement) => {
        const samples: number[][] = [];
        for (let i = 0; i < 4; i++) {
            await new Promise<number>(resolve => requestAnimationFrame(resolve));
            const border = Math.round(parseFloat(getComputedStyle(el).borderTopWidth) * 2);
            samples.push([el.offsetHeight - el.clientHeight - border, el.scrollHeight - el.clientHeight, el.clientWidth]);
        }
        return samples;
    });

    // At 184px the legend scrolls horizontally. At 330px the vertical bar
    // changes the rounded header cap by 24px and the legend fits again.
    // Sample consecutive frames to catch a layout alternating between both.
    for (const width of [184, 440, 330, 440, 184]) {
        await host.evaluate((el, width) => { el.style.width = width + 'px'; }, width);
        await expect.poll(measure).toEqual(Array(4).fill([width === 184 ? 15 : 0, 0, width]));
        await expect(page.getByTestId('worksheet-legend')).toHaveCount(width === 184 ? 1 : 0);
    }
    // The on-screen scrollbar must not reduce the exported plot height.
    const height = await host.evaluate((el: HTMLElement) => el.offsetHeight);
    const image = await page.evaluate(async () => {
        const svg = (await window.gw.host.exportResult('svg')).charts[0];
        const png = new Image();
        png.src = (await window.gw.host.exportResult('data-url')).charts[0].data;
        await png.decode();
        return [svg.height, png.naturalHeight];
    });
    expect(image).toEqual([height - 2, (height - 2) * 2]);

    // A 1px border at 150% can occupy 2/3 CSS px on each side. Trigger
    // the same 330px boundary on a bordered host, then grow it again.
    await host.evaluate(el => {
        el.style.setProperty('zoom', '1.5');
        el.style.border = '1px solid transparent';
        el.style.boxSizing = 'border-box';
    });
    for (const width of [440, 330, 440]) {
        await host.evaluate((el, width) => { el.style.width = Math.round(width + 2 * parseFloat(getComputedStyle(el).borderLeftWidth)) + 'px'; }, width);
        await expect.poll(measure).toEqual(Array(4).fill([0, 0, width]));
        await expect(page.getByTestId('worksheet-legend')).toHaveCount(0);
    }
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(queries);
});
