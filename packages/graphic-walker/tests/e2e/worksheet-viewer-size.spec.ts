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
    for (const [width, height] of [[1050, 810], [375, 240], [390, 145], [900, 650]]) {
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

test('filter controls leave a reachable chart and preserve an explicit container height', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 240 });
    await page.goto('/tests/e2e/native-renderer.html?viewer&viewer-filters');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Filtered', renderer: 'native', geom: 'bar', rows: ['Region'], columns: ['Sales'], useSvg: true,
        size: { mode: 'full', width: 350, height: 200 },
    }]));
    const view = page.getByTestId('worksheet-scroll');
    const height = () => view.evaluate(el => el.clientHeight);
    await expect(view.locator('svg.marks')).toBeVisible();
    await expect.poll(height).toBeGreaterThan(120);
    // Open the last dropdown in a short embed. Its last option must
    // remain usable even when the panel extends below the chart.
    const selector = page.getByRole('button', { name: 'a1, a2, b1' });
    await selector.click();
    await page.getByText('b1', { exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.gw.saved()[0].encodings.filters[2].rule)).toMatchObject({
        type: 'one of', value: ['a1', 'a2'],
    });
    await page.keyboard.press('Escape');
    await view.scrollIntoViewIfNeeded();
    await expect(view).toBeInViewport({ ratio: 0.95 });
    await page.setViewportSize({ width: 375, height: 780 });
    await expect.poll(height).toBeGreaterThan(440);
    expect(await height()).toBeLessThan(600);
    await page.setViewportSize({ width: 375, height: 240 });
    await page.evaluate(() => window.gw.setViewerSize(undefined, 400));
    await expect.poll(height).toBe(384);
});

test('a full-size override can be applied and removed without changing the saved size', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await page.goto('/tests/e2e/native-renderer.html?viewer');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Fixed', renderer: 'native', geom: 'bar', rows: ['Region'], columns: ['Sales'], useSvg: true,
        size: { mode: 'fixed', width: 350, height: 325 },
    }]));
    const view = page.getByTestId('worksheet-scroll');
    const height = () => view.evaluate(el => el.clientHeight);
    await expect(view.locator('svg.marks')).toBeVisible();
    await expect.poll(height).toBe(305);
    await page.evaluate(() => window.gw.setViewerSize({ mode: 'full', width: 400, height: 300 }));
    await expect.poll(height).toBeGreaterThan(760);
    await page.evaluate(() => window.gw.setViewerSize());
    await expect.poll(height).toBe(305);
    expect(await page.evaluate(() => window.gw.saved()[0].layout.size.mode)).toBe('fixed');
});

test('a full PureRenderer follows the available height', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?pure');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.setViewerSize({ mode: 'full', width: 500, height: 320 }));
    const view = page.getByTestId('worksheet-scroll');
    for (const height of [730, 275, 490]) {
        await page.setViewportSize({ width: 520, height });
        await expect.poll(() => view.evaluate(el => el.clientHeight)).toBe(height - 24);
    }
});

test('a full viewer with no assigned height remains stable', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?viewer');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.locator('#root').evaluate(root => { root.style.display = 'block'; root.style.height = 'auto'; });
    await page.evaluate(() => window.gw.load([{
        name: 'Sales', renderer: 'native', rows: ['Region'], columns: ['Sales'], useSvg: true,
        size: { mode: 'full', width: 500, height: 300 },
    }]));
    const view = page.getByTestId('worksheet-scroll');
    await expect(view.locator('svg.marks')).toBeVisible();
    const heights = await view.evaluate(async el => {
        const samples: number[] = [];
        for (let i = 0; i < 12; i++) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            samples.push(el.clientHeight);
        }
        return samples;
    });
    expect(heights[0]).toBeGreaterThan(120);
    expect(new Set(heights).size).toBe(1);
});
