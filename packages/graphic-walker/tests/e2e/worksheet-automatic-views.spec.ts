import { expect, test, type Page } from '@playwright/test';
import type { ChartRequest } from './native-renderer.fixture';

async function inspect(page: Page, request: ChartRequest) {
    await page.goto('/tests/e2e/native-renderer.html?dates&mixed-measures');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(chart => window.gw.load([chart]), { ...request, renderer: 'native', geom: 'auto', useSvg: true } as ChartRequest);
    const sheet = page.getByTestId('worksheet-scroll');
    await expect(sheet.locator('svg.marks')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    return sheet.locator('svg.marks').evaluate(async svg => {
        const marks = (root: Element) => {
            // The body also contains neutral grid lines and pane dividers. Only count chart ink.
            const body = root.querySelector('g.mark-group.role-scope')!;
            return {
                bars: body.querySelectorAll('g.mark-rect path[fill="#5B8FF9"]').length,
                lines: body.querySelectorAll('g.mark-path path[stroke="#5B8FF9"]').length,
                symbols: body.querySelector('g.mark-symbol')!.childElementCount,
            };
        };
        const read = (data: string) => marks(new DOMParser().parseFromString(data, 'image/svg+xml').documentElement);
        const queries = window.gw.queries().length;
        const vector = await window.gw.host.exportResult('svg');
        const png = await window.gw.host.exportResult('data-url');
        const ink = async (data: string) => {
            const image = new Image();
            image.src = data;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const ctx = canvas.getContext('2d')!;
            ctx.drawImage(image, 0, 0);
            const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            // Chart ink is blue. Neutral axis labels and the white background cannot satisfy this.
            for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 2] - pixels[i] > 60) return true;
            return false;
        };
        return {
            live: marks(svg), whole: read(vector.combinedData!),
            cells: vector.charts.map(c => [c.rowIndex, c.colIndex, read(c.data)]),
            pngInk: await Promise.all([png.combinedData!, ...png.charts.map(c => c.data)].map(ink)),
            extraQueries: window.gw.queries().length - queries,
            stored: window.gw.saved()[0].config.geoms,
        };
    });
}

const empty = { bars: 0, lines: 0, symbols: 0 };
test('raw dates keep a bar for every rating and a line through every sale after transposition', async ({ page }) => {
    const chart = await inspect(page, { name: 'Monthly', columns: ['Rating', 'Sales'], rows: ['Date'], aggregate: false });
    const both = { bars: 7, lines: 1, symbols: 7 };
    expect(chart).toEqual({
        live: both, whole: both, cells: [[0, 0, { ...empty, bars: 7 }], [0, 1, { ...empty, lines: 1, symbols: 7 }]],
        pngInk: [true, true, true], extraQueries: 0, stored: ['auto'],
    });
});

test('the automatic point and bar views survive a round trip through the editor and image grid', async ({ page }) => {
    const chart = await inspect(page, { name: 'Region', columns: ['Region'], rows: ['Customer', 'Sales'], aggregate: true });
    const both = { bars: 2, lines: 0, symbols: 2 };
    expect(chart).toEqual({
        live: both, whole: both, cells: [[0, 0, { ...empty, symbols: 2 }], [1, 0, { ...empty, bars: 2 }]],
        pngInk: [true, true, true], extraQueries: 0, stored: ['auto'],
    });
});
