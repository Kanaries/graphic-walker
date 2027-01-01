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

// A host may reflect render status in its own UI and construct a fresh scale
// on every render. Stop a failing implementation before it can loop forever.
async function mirrorStatus(page: Page, kind: 'object' | 'callback' | 'throw') {
    await page.evaluate(mode => {
        const changes: string[] = [];
        const update = () => {
            const scale = { range: ['#a01233', '#108944'] };
            window.gw.setColorScale(mode === 'object' ? scale : () => {
                if (mode === 'throw') throw new Error('Bad palette');
                return scale;
            });
        };
        const dispose = window.gw.host.onStatusChange(status => {
            changes.push(status);
            document.body.dataset.statusChanges = changes.join(',');
            if (changes.length >= 12) dispose();
            else update();
        });
        update();
    }, kind);
}
async function changesAfterPaint(page: Page) {
    return page.evaluate(async () => {
        for (let i = 0; i < 12; i++) await new Promise(resolve => requestAnimationFrame(resolve));
        return document.body.dataset.statusChanges?.split(',') ?? [];
    });
}
for (const kind of ['object', 'callback'] as const) test('an inline ' + kind + ' settles when the host rerenders on a status change', async ({ page }) => {
    await open(page);
    const initial = await page.evaluate(() => window.gw.queries().length);
    await mirrorStatus(page, kind);
    await expectColors(page, ['#a01233', '#108944']);
    expect((await changesAfterPaint(page)).length).toBeLessThanOrEqual(2);
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(initial);
});

test('an inline palette cannot retry a failed query', async ({ page }) => {
    await open(page);
    const initial = await page.evaluate(() => window.gw.queries().length);
    await mirrorStatus(page, 'callback');
    await page.evaluate(() => {
        window.gw.failQueries(true);
        window.gw.load([{ name: 'Offline', renderer: 'native', geom: 'bar', rows: ['Cost'], columns: ['Region'], color: ['Region'] }]);
    });
    await expect(page.getByTestId('chart-notice-reason')).toHaveText('The data source is offline.');
    expect((await changesAfterPaint(page)).length).toBeLessThanOrEqual(5);
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(initial + 1);
});

test('an invalid inline callback stops at a single error without retrying the data source', async ({ page }) => {
    await open(page);
    const initial = await page.evaluate(() => window.gw.queries().length);
    await mirrorStatus(page, 'throw');
    await expect(page.getByTestId('chart-notice-reason')).toHaveText('Bad palette');
    expect((await changesAfterPaint(page)).length).toBeLessThanOrEqual(2);
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(initial);
});

test('retrying a palette only re-evaluates the callback on cached data', async ({ page }) => {
    await open(page);
    const initial = await page.evaluate(() => window.gw.queries().length);
    await page.evaluate(() => {
        let ready = false;
        window.gw.setColorScale(() => {
            if (!ready) {
                ready = true;
                throw new Error('Loading palette');
            }
            return { range: ['#a01233', '#108944'] };
        });
    });
    await expect(page.getByTestId('chart-notice-reason')).toHaveText('Loading palette');
    await page.getByTestId('chart-notice-retry').click();
    await expectColors(page, ['#a01233', '#108944']);
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(initial);
});

for (const frozen of [false, true]) test('Vega keeps saved overrides local when switching back to a shared Worksheet palette, frozen=' + frozen, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await open(page);
    const host = await page.evaluateHandle(freeze => {
        const config = {
            row: { domainMin: 0 },
            color: () => ({ domain: ['East', 'West'], range: ['#1234ab', '#ff3399'] }),
        };
        window.gw.setScales(freeze ? Object.freeze(config) : config);
        return config;
    }, frozen);
    await expectColors(page, ['#1234ab', '#ff3399']);
    await page.evaluate(() => {
        window.gw.setDisplay('useSvg', true);
        window.gw.setScale({ row: { domainMax: 100 }, color: {} });
        window.gw.setRenderer('vega-lite');
    });
    await expect(page.locator('.vega-embed svg.marks')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    expect(await host.evaluate(scales => [typeof scales.color, scales.row])).toEqual(['function', { domainMin: 0 }]);
    await page.evaluate(() => window.gw.load([{
        name: 'Another chart', geom: 'bar', renderer: 'native', columns: ['Region'], rows: ['Sales'], color: ['Region'],
    }]));
    await expectColors(page, ['#1234ab', '#ff3399']);
    expect(errors).toEqual([]);
});
