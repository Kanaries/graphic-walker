import { expect, test, type Page } from '@playwright/test';
import type { ChartRequest } from './native-renderer.fixture';
import type { IFieldInfos } from '@kanaries/graphic-walker';

async function open(page: Page, overrides: Partial<ChartRequest> = {}) {
    await page.goto('/tests/e2e/native-renderer.html');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(options => window.gw.load([{
        name: 'Grouped sales', renderer: 'native', geom: 'bar', columns: ['Region'], rows: ['Sales'], color: ['Region'], ...options,
    }]), overrides);
    await expect(page.getByTestId('worksheet-status')).toContainText('query tasks');
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
}

async function expectColors(page: Page, colors: string[]) {
    // A palette change may occur between the query and the next paint.
    await expect.poll(() => page.evaluate(async expected => {
        const { data } = await window.gw.host.exportChart();
        return expected.map(color => data.split('fill="' + color + '"').length - 1);
    }, colors)).toEqual(colors.map(() => 2)); // one mark and one swatch
    const pixels = await page.getByTestId('worksheet-scroll').locator('canvas.marks').evaluate(async (element, expected) => {
        const canvas = element as HTMLCanvasElement;
        const image = new Image();
        image.src = (await window.gw.host.exportResult('data-url')).charts[0].data;
        await image.decode();
        const exported = document.createElement('canvas');
        exported.width = image.naturalWidth;
        exported.height = image.naturalHeight;
        exported.getContext('2d')!.drawImage(image, 0, 0);
        const count = (surface: HTMLCanvasElement) => {
            const bytes = surface.getContext('2d')!.getImageData(0, 0, surface.width, surface.height).data;
            return expected.map(hex => {
                const rgb = parseInt(hex.slice(1), 16);
                let hits = 0;
                for (let i = 0; i < bytes.length; i += 4) {
                    if (bytes[i] === (rgb >> 16) && bytes[i + 1] === ((rgb >> 8) & 255) && bytes[i + 2] === (rgb & 255)) hits++;
                }
                return hits;
            });
        };
        return [count(canvas), count(exported)];
    }, colors);
    // Each swatch is 10x10. A larger area proves the marks themselves are colored.
    for (const hits of pixels.flat()) expect(hits).toBeGreaterThan(400);
}

test('host color scales rebind without another query, including a new callback and a theme change', async ({ page }) => {
    await open(page);
    const initial = await page.evaluate(() => window.gw.queries().length);
    await page.evaluate(() => window.gw.setColorScale({ domain: ['West', 'East'], range: ['#aa0088', '#dd8800'] }));
    await expectColors(page, ['#aa0088', '#dd8800']);
    await page.evaluate(() => window.gw.setColorScale(info => {
        document.body.dataset.colorInput = JSON.stringify(info);
        return { domain: ['East', 'West'], range: ['#1234ab', '#ff3399'] };
    }));
    await expectColors(page, ['#1234ab', '#ff3399']);
    expect(await page.evaluate(() => JSON.parse(document.body.dataset.colorInput!))).toEqual({
        semanticType: 'nominal', theme: 'light', values: ['East', 'West'],
    });
    const themeScale = await page.evaluateHandle(() => (info: IFieldInfos) => ({
        domain: ['East', 'West'], range: info.theme === 'light' ? ['#123456', '#993388'] : ['#ab12cd', '#89ef34'],
    }));
    await page.evaluate(scale => window.gw.setColorScale(scale), themeScale);
    await expectColors(page, ['#123456', '#993388']);
    await page.evaluate(scale => window.gw.setColorScale(scale, 'dark'), themeScale);
    await themeScale.dispose();
    await expectColors(page, ['#ab12cd', '#89ef34']);
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(initial);
    const canvas = page.getByTestId('worksheet-scroll').locator('canvas.marks');
    const target = await canvas.evaluate(element => {
        const surface = element as HTMLCanvasElement;
        const pixels = surface.getContext('2d')!.getImageData(0, 0, surface.width, surface.height).data;
        // Search below the legend swatches for the taller East bar.
        for (let i = Math.floor(surface.height / 2) * surface.width * 4; i < pixels.length; i += 4) if (pixels[i] === 171 && pixels[i + 1] === 18 && pixels[i + 2] === 205) {
            return { x: (i / 4 % surface.width + 5) * surface.clientWidth / surface.width,
                y: (Math.floor(i / 4 / surface.width) + 5) * surface.clientHeight / surface.height };
        }
        throw new Error('No East bar');
    });
    await canvas.click({ position: target });
    await expect.poll(() => page.evaluate(() => window.gw.selection())).toEqual({ Region: 'East' });
});

test('the application supplies the aggregated values of the field on color', async ({ page }) => {
    await open(page, { color: ['Cost'] });
    await page.evaluate(() => window.gw.setColorScale(info => {
        document.body.dataset.colorInput = JSON.stringify(info);
        return { domain: [0, 20], range: ['red', 'blue'] };
    }, 'dark'));
    await expect(page.locator('body')).toHaveAttribute('data-color-input', /dark/);
    expect(await page.evaluate(() => JSON.parse(document.body.dataset.colorInput!))).toEqual({
        semanticType: 'quantitative', theme: 'dark', values: [17, 19],
    });
    await expect.poll(async () => (await page.evaluate(() => window.gw.host.exportChart())).data).toContain('fill="rgb(');
});

test('a failed callback recovers automatically after replacement or a theme change', async ({ page }) => {
    await open(page);
    const notice = page.getByTestId('chart-notice-reason');
    const failsInLight = await page.evaluateHandle(() => (info: IFieldInfos) => {
        if (info.theme === 'light') throw new Error('Missing light palette');
        return { range: ['#fe0310', '#0322fe'] };
    });
    await page.evaluate(scale => window.gw.setColorScale(scale), failsInLight);
    await expect(notice).toHaveText('Missing light palette');
    expect((await page.evaluate(() => window.gw.host.exportChart())).images).toBe(0);
    await page.evaluate(() => window.gw.setColorScale(() => ({ range: ['#123456', '#cc8822'] })));
    await expect(notice).toHaveCount(0);
    await expectColors(page, ['#123456', '#cc8822']);
    await page.evaluate(scale => window.gw.setColorScale(scale), failsInLight);
    await expect(notice).toHaveText('Missing light palette');
    await page.evaluate(scale => window.gw.setColorScale(scale, 'dark'), failsInLight);
    await failsInLight.dispose();
    await expect(notice).toHaveCount(0);
    await expectColors(page, ['#fe0310', '#0322fe']);
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
});
