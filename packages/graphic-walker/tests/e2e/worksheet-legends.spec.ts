import { expect, test, type Page } from '@playwright/test';
import type { ChartRequest } from './native-renderer.fixture';

async function open(page: Page, width: number, overrides: Partial<ChartRequest> = {}) {
    await page.goto('/tests/e2e/native-renderer.html?legend');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(options => window.gw.load([options]), {
        name: 'Legend test', renderer: 'native', geom: 'point', columns: ['Sales'], rows: ['Cost'],
        color: ['Category'], shape: ['Region'], sizeFields: ['Lat'], size: { mode: 'fixed', width, height: 400 }, ...overrides,
    } as ChartRequest);
    await expect(page.getByTestId('worksheet-status')).toContainText('18 marks');
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    await expect(page.getByTestId('worksheet-legend')).toBeVisible();
}

async function exported(page: Page) {
    return page.evaluate(async () => {
        const svg = await window.gw.host.exportResult('svg');
        const image = new Image();
        image.src = (await window.gw.host.exportResult('data-url')).charts[0].data;
        await image.decode();
        const output = document.createElement('canvas');
        output.width = image.naturalWidth;
        output.height = image.naturalHeight;
        const ctx = output.getContext('2d')!;
        ctx.drawImage(image, 0, 0);
        const { data, width, height } = svg.charts[0];
        const sx = output.width / width, sy = output.height / height;
        const root = new DOMParser().parseFromString(data, 'image/svg+xml');
        const text = [...root.querySelectorAll('g.mark-text')].filter(g => g.childElementCount).pop()!;
        const labels = [...text.querySelectorAll('text')].map(t => {
            const [, x, y] = /translate\(([-.\d]+),([-.\d]+)/.exec(t.getAttribute('transform')!)!.map(Number);
            // A patch in the exported PNG must contain ink for this SVG label.
            const bytes = ctx.getImageData(Math.round(x * sx), Math.round((y - 10) * sy), Math.round(22 * sx), Math.round(11 * sy)).data;
            let ink = 0;
            for (let i = 4; i < bytes.length; i += 4) if (bytes[i] !== bytes[0] || bytes[i + 1] !== bytes[1] || bytes[i + 2] !== bytes[2]) ink++;
            return { text: t.textContent, x, y, ink };
        });
        return { labels, width, height, pngHeight: output.height };
    });
}

for (const width of [500, 175]) test('all legend entries can be scrolled to and exported at width ' + width, async ({ page }) => {
    await open(page, width);
    const initial = await page.evaluate(() => window.gw.queries().length);
    const host = page.getByTestId('worksheet-scroll');
    const nav = page.getByTestId('worksheet-legend');
    const { labels, height, pngHeight } = await exported(page);
    expect(height).toBeGreaterThan(400);
    expect(pngHeight).toBe(height * 2);
    expect(labels.map(l => l.text)).toEqual(['Category', ...Array.from({ length: 18 }, (_, i) => 'group-' + i).sort(), 'Lat', '34.1', '40.9', '47.6', 'Region', 'East', 'West']);
    expect(labels.every(l => l.ink > 0)).toBe(true);
    await nav.getByRole('button', { name: /Region/ }).click();
    await expect.poll(() => host.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    if (width < 200) await expect.poll(() => host.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
    const target = labels.at(-1)!;
    const position = await host.evaluate((el, t) => ({ x: t.x - el.scrollLeft + 4, y: t.y - el.scrollTop - 4 }), target);
    const canvas = host.locator('canvas.marks');
    await expect(async () => {
        await canvas.hover({ position });
        await expect(host.getByRole('tooltip')).toHaveText('West', { timeout: 500 });
    }).toPass({ timeout: 8000 });
    await nav.getByRole('button', { name: 'Back to chart' }).click();
    await expect.poll(() => host.evaluate(el => el.scrollTop + el.scrollLeft)).toBe(0);
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(initial);
});

test('a dark host palette and pane labels survive scrolling and mark selection', async ({ page }) => {
    await open(page, 500, { columns: ['Region', 'Sales'], resolve: { color: true, size: true, shape: true } });
    await page.evaluate(() => window.gw.setColorScale(info => {
        document.body.dataset.legendValues = String(info.values.length);
        return { range: info.theme === 'dark' ? ['#65ffaa', '#ef27ab'] : ['#000000'] };
    }, 'dark'));
    await expect(page.locator('body')).toHaveAttribute('data-legend-values', '18');
    const { labels } = await exported(page);
    for (const region of ['East', 'West']) expect(labels.filter(l => l.text === 'Region = ' + region)).toHaveLength(3);
    const svg = (await page.evaluate(() => window.gw.host.exportChart())).data;
    // A nine-member palette starts over in both panes. The first color appears
    // on five points and five legend entries in each pane.
    expect(svg.split('#65ffaa').length - 1).toBe(20);
    const canvas = page.getByTestId('worksheet-scroll').locator('canvas.marks');
    const position = await page.evaluate(raw => {
        const root = new DOMParser().parseFromString(raw, 'image/svg+xml');
        const point = root.querySelectorAll('g.mark-symbol path')[2];
        const [, x, y] = /translate\(([-.\d]+),([-.\d]+)/.exec(point.getAttribute('transform')!)!.map(Number);
        return { x, y };
    }, svg);
    await canvas.click({ position });
    await expect.poll(() => page.evaluate(() => window.gw.selection())).toMatchObject({ Region: 'East', Category: 'group-2' });
});

test('15,000 host colors and 18 real marks survive PNG and SVG export', async ({ page }) => {
    await open(page, 500);
    await page.evaluate(() => window.gw.setColorScale({ range: ['red', 'blue'], domain: Array.from({ length: 15000 }, (_, i) => 'group-' + i) }));
    await expect.poll(() => page.getByTestId('worksheet-scroll').evaluate(el => el.scrollHeight)).toBeGreaterThan(250000);
    const output = await page.evaluate(async () => {
        const { data, width, height } = (await window.gw.host.exportResult('svg')).charts[0];
        const root = new DOMParser().parseFromString(data, 'image/svg+xml');
        const text = [...root.querySelectorAll('g.mark-text')].filter(g => g.childElementCount).pop()!;
        const labels = [...text.querySelectorAll('text')];
        const entries = labels.filter(t => t.textContent?.startsWith('group-'));
        const image = new Image();
        image.src = (await window.gw.host.exportResult('data-url')).charts[0].data;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 22;
        canvas.height = 11;
        const ctx = canvas.getContext('2d')!;
        const sx = image.width / width, sy = image.height / height;
        const ink = [0, 7500, 14999].map(i => {
            const [, x, y] = /translate\(([-.\d]+),([-.\d]+)/.exec(entries[i].getAttribute('transform')!)!.map(Number);
            ctx.drawImage(image, x * sx, (y - 10) * sy, 22 * sx, 11 * sy, 0, 0, 22, 11);
            return ctx.getImageData(0, 0, 22, 11).data.some((v, i, bytes) => v !== bytes[i % 4]);
        });
        return {
            width, height, count: entries.length, ordered: entries.every((entry, i) => entry.textContent === 'group-' + i),
            points: root.querySelector('g.mark-symbol')!.childElementCount, tail: labels.slice(-7).map(t => t.textContent),
            pngWidth: image.width, pngHeight: image.height, ink,
        };
    });
    expect(output).toMatchObject({
        count: 15000, ordered: true, points: 18, tail: ['Lat', '34.1', '40.9', '47.6', 'Region', 'East', 'West'], ink: [true, true, true],
    });
    expect(output.width * output.height).toBeLessThanOrEqual(100_000_000);
    expect(output.pngWidth * output.pngHeight).toBeLessThanOrEqual(64_000_000);
    expect(Math.max(output.pngWidth, output.pngHeight)).toBeLessThanOrEqual(16_000);
    await expect(page.getByTestId('worksheet-status')).toContainText('18 marks');
});

test('a truly oversized independent legend still blocks PNG and SVG without affecting the viewport', async ({ page }) => {
    await open(page, 500, { columns: ['Category', 'Sales'], resolve: { color: true } });
    await page.evaluate(() => window.gw.setColorScale({ range: ['red', 'blue'], domain: Array.from({ length: 34_000 }, (_, i) => 'group-' + i) }));
    await expect.poll(() => page.getByTestId('worksheet-scroll').evaluate(el => el.scrollHeight)).toBeGreaterThan(10_000_000);
    for (const mode of ['svg', 'data-url'] as const) {
        expect(await page.evaluate(async mode => (await window.gw.host.exportResult(mode)).charts.length, mode)).toBe(0);
    }
    await expect(page.getByTestId('worksheet-status')).toContainText('18 marks');
});

test('legend shortcuts distinguish the same field on four channels', async ({ page }) => {
    await open(page, 360, { shape: ['Category'], sizeFields: ['Category'], opacity: ['Category'] });
    const nav = page.getByRole('group', { name: 'Worksheet legends' });
    const host = page.getByTestId('worksheet-scroll');
    let previous = -1;
    for (const channel of ['Color', 'Size', 'Opacity', 'Shape']) {
        const button = nav.getByRole('button', { name: 'Category (' + channel + ')' });
        await expect(button).toContainText(channel);
        await button.click();
        await expect.poll(() => host.evaluate(el => el.scrollTop)).toBeGreaterThan(previous);
        previous = await host.evaluate(el => el.scrollTop);
    }
});

test('a long host domain entry keeps the plot wide and survives the exported SVG', async ({ page }) => {
    await open(page, 800, { useSvg: true });
    const label = 'A customer survey answer '.repeat(5).trim();
    await page.evaluate(member => window.gw.setColorScale({
        range: ['red', 'blue'], domain: [member, ...Array.from({ length: 18 }, (_, i) => 'group-' + i)],
    }), label);
    const host = page.getByTestId('worksheet-scroll');
    const clipped = host.locator('svg text').filter({ hasText: 'A customer' });
    await expect(clipped).toHaveCount(1);
    await expect(clipped).toHaveText(/…$/);
    const labelX = await clipped.evaluate(el => el.getBoundingClientRect().left - el.closest('svg')!.getBoundingClientRect().left);
    expect(labelX).toBeGreaterThan(550);
    expect(labelX).toBeLessThan(800);
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    const svg = await page.evaluate(async () => (await window.gw.host.exportChart()).data);
    expect(svg).toContain('>' + label + '</text>');
});

test('an extreme free-text category is abbreviated in both exports without changing mark count', async ({ page }) => {
    await open(page, 800, { useSvg: true });
    await page.evaluate(() => window.gw.setColorScale({
        range: ['red', 'blue'], domain: ['Long answer ' + '例'.repeat(10_000), ...Array.from({ length: 18 }, (_, i) => 'group-' + i)],
    }));
    await expect(page.getByTestId('worksheet-scroll').locator('svg text').filter({ hasText: 'Long answer' })).toHaveText(/…$/);
    const { width, labels, pngHeight } = await exported(page);
    const answer = labels.find(l => l.text?.startsWith('Long answer'))!;
    expect(answer.text).toMatch(/…$/);
    expect(answer.ink).toBeGreaterThan(0);
    expect(width).toBeLessThan(2_000);
    expect(pngHeight).toBeGreaterThan(0);
    await expect(page.getByTestId('worksheet-status')).toContainText('18 marks');
});
