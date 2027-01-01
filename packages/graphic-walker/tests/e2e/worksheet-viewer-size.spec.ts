import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

for (const useSvg of [true, false]) test('full viewer fits its host through tall and short resizes, SVG = ' + useSvg, async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?viewer');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(useSvg => window.gw.load([{
        name: 'Sales', renderer: 'native', geom: 'bar', rows: ['Region'], columns: ['Sales'], useSvg,
        size: { mode: 'full', width: 400, height: 300 },
    }]), useSvg);
    const view = page.getByTestId('worksheet-scroll');
    const surface = view.locator(useSvg ? 'svg.marks' : 'canvas.marks');
    await expect(surface).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    const requests = await page.evaluate(() => window.gw.queries().length);
    for (const [width, height] of [[1050, 810], [375, 240], [900, 650]]) {
        // Change the embed, independently of the browser window.
        await page.locator('#root').evaluate((root, [w, h]) => {
            root.style.width = w + 'px';
            root.style.height = h + 'px';
        }, [width, height]);
        await expect.poll(() => surface.evaluate(el => {
            const box = el.getBoundingClientRect();
            const host = document.getElementById('root')!.getBoundingClientRect();
            return box.left >= host.left && box.top >= host.top && box.bottom <= host.bottom && box.right <= host.right
                && host.height - box.height < 40 && host.width - box.width < 40;
        })).toBe(true);
        await expect.poll(() => view.evaluate(el => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight])).toEqual([0, 0]);
    }
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(requests);
    expect(await page.evaluate(() => window.gw.saved()[0].layout.size)).toEqual({ mode: 'full', width: 400, height: 300 });
});
