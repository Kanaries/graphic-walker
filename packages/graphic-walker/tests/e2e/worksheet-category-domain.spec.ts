import { expect, test, type Page } from '@playwright/test';
import type { ChartRequest } from './native-renderer.fixture';

async function open(page: Page, options: Partial<ChartRequest>) {
    await page.goto('/tests/e2e/native-renderer.html');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(overrides => window.gw.load([{
        renderer: 'native', name: 'Cities', geom: 'bar', useSvg: true,
        columns: ['Sales'], rows: ['Region'], ...overrides,
    }]), options);
    const view = page.getByTestId('worksheet-scroll');
    await expect(view.locator('svg')).toContainText('East');
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    return view;
}

test('empty row slots scroll, export and stay unselectable while the real mark keeps its original value', async ({ page }) => {
    const view = await open(page, {});
    const svg = view.locator('svg');
    const before = await page.evaluate(() => {
        const gaps = Array.from({ length: 80 }, (_, i) => 'Gap ' + i);
        window.gw.setScales({ row: () => ({ domain: ['West', ...gaps, 'West'] }) });
        return window.gw.queries().length;
    });
    await expect(svg).toContainText('Gap 0');
    await expect(svg).not.toContainText('East');
    await view.evaluate(node => { node.scrollTop = node.scrollHeight; });
    await expect(svg).toContainText('Gap 79');
    await expect(svg).toContainText('East');
    await expect(svg).not.toContainText('West');
    const { data } = await page.evaluate(() => window.gw.host.exportChart());
    expect(data).toContain('>West<');
    expect(data).toContain('>Gap 79<');
    expect(data).toContain('>East<');
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(before);
    const marks = svg.locator('.mark-rect').nth(1).locator('path');
    await expect(marks).toHaveCount(1);
    const mark = (await marks.first().boundingBox())!;
    const gap = (await svg.getByText('Gap 79', { exact: true }).boundingBox())!;
    await page.mouse.move(mark.x + mark.width / 2, gap.y + gap.height / 2);
    await expect(view.getByRole('tooltip')).toHaveCount(0);
    await marks.first().click();
    await expect.poll(() => page.evaluate(() => window.gw.selected())).toEqual({ Region: 'East' });
});

test('column domains reach each facet and exported repeated view, and can be removed without querying', async ({ page }) => {
    const view = await open(page, { rows: ['Sales', 'Cost'], columns: ['Region', 'Category'] });
    const before = await page.evaluate(() => {
        window.gw.setScales({ column: { domain: ['B', 'Gap', 'B', 'A'] } });
        return { queries: window.gw.queries().length, chart: window.gw.saved() };
    });
    const labels = view.locator('svg').getByText('Gap', { exact: true });
    await expect(labels).toHaveCount(2);
    const groups = await page.evaluate(async () => {
        const result = await window.gw.host.exportResult('svg');
        return result.charts.map(({ data }) => {
            const doc = new DOMParser().parseFromString(data, 'image/svg+xml');
            return Array.from(doc.querySelectorAll('text'), label => label.textContent).filter(label => ['B', 'Gap', 'A'].includes(label!));
        });
    });
    expect(groups).toEqual(Array(2).fill(['B', 'Gap', 'A', 'B', 'Gap', 'A']));
    await page.evaluate(() => window.gw.setScales());
    await expect(labels).toHaveCount(0);
    expect(await page.evaluate(() => ({ queries: window.gw.queries().length, chart: window.gw.saved() }))).toEqual(before);
});

test('an oversized facet domain reports skipped empty slots, keeps the real marks and recovers on a smaller domain', async ({ page }) => {
    const messages: string[] = [];
    page.on('console', message => { if (message.text().includes('empty slots across facets')) messages.push(message.text()); });
    await page.goto('/tests/e2e/native-renderer.html?long');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        renderer: 'native', name: 'Categories', geom: 'bar', useSvg: true, columns: ['Sales'], rows: ['Region', 'Category'],
    }]));
    const status = page.getByTestId('worksheet-status');
    await expect(status).toContainText('80 marks');
    const before = await page.evaluate(() => {
        const gaps = Array.from({ length: 4000 }, (_, i) => 'Gap ' + i);
        window.gw.setScales({ row: { domain: ['B', ...gaps, 'A'] } });
        return window.gw.queries().length;
    });
    await expect.poll(() => messages).toEqual([expect.stringContaining('omitted 320080 empty slots')]);
    await expect(status).toContainText('80 × 1 positions');
    await expect(status).toContainText('80 marks');
    await page.evaluate(() => window.gw.setScales({ row: { domain: ['B', 'Gap', 'A'] } }));
    await expect(status).toContainText('240 × 1 positions');
    await expect(status).toContainText('80 marks');
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(before);
});

for (const kind of ['callback', 'object'] as const) {
    test('a BigInt member from a host scale ' + kind + ' is safe to draw and export', async ({ page }) => {
        const view = await open(page, {});
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        const initial = await page.evaluate(kind => {
            const domain: any[] = ['West', BigInt('9007199254740993'), 'East'];
            window.gw.setScales({ row: kind === 'callback' ? () => ({ domain }) : { domain } });
            return window.gw.queries().length;
        }, kind);
        await expect(view.locator('svg')).toContainText('9007199254740993');
        const { data } = await page.evaluate(() => window.gw.host.exportChart());
        expect(data).toContain('>9007199254740993<');
        expect(await page.evaluate(() => window.gw.queries().length)).toBe(initial);
        expect(errors).toEqual([]);
    });
}

test('an export-size warning for a padded axis clears on smaller domains without a new query', async ({ page }) => {
    const messages: string[] = [];
    page.on('console', message => { if (message.text().includes('empty slots and exceeds')) messages.push(message.text()); });
    const view = await open(page, {});
    const initial = await page.evaluate(() => window.gw.queries().length);
    const enlarge = () => page.evaluate(() => window.gw.setScales({
        row: () => ({ domain: ['East', 'West', ...Array.from({ length: 3000 }, (_, i) => 'Gap ' + i)] }),
    }));
    await enlarge();
    await expect.poll(() => messages).toEqual([expect.stringContaining('3000 empty slots and exceeds the PNG')]);
    await expect.poll(() => view.evaluate(node => node.scrollHeight)).toBeGreaterThan(64_000);
    await page.evaluate(() => window.gw.setScales({ row: { domain: ['West', 'Gap', 'East'] } }));
    await expect(view.locator('svg')).toContainText('Gap');
    await enlarge();
    await expect.poll(() => messages).toHaveLength(2);
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(initial);
});
