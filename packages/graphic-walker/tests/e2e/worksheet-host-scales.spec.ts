import { expect, test, type Page } from '@playwright/test';
import type { ChartRequest } from './native-renderer.fixture';
import type { IChannelScales, IFieldInfos } from '@kanaries/graphic-walker';

async function open(page: Page, overrides: Partial<ChartRequest> = {}) {
    await page.goto('/tests/e2e/native-renderer.html');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(options => window.gw.load([{
        name: 'Regional costs', renderer: 'native', geom: 'circle', useSvg: true,
        rows: ['Sales'], columns: ['Cost'], color: ['Region'], ...options,
    }]), overrides);
    await expect(page.getByTestId('worksheet-status')).toContainText('query tasks');
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
}

const symbols = (page: Page) => page.evaluate(async () => {
    const { data } = await window.gw.host.exportChart();
    const doc = new DOMParser().parseFromString(data, 'image/svg+xml');
    const points = Array.from(doc.querySelectorAll('g.mark-symbol')).find(g => g.childElementCount);
    return Array.from(points?.querySelectorAll('path') ?? [], p => {
        const [x, y] = p.getAttribute('transform')!.slice('translate('.length).split(')')[0].split(',').map(Number);
        const radius = Number(p.getAttribute('d')?.match(/A([.\d]+),/)?.[1]);
        return { x, y, radius, alpha: Number(p.getAttribute('opacity') ?? 1) };
    });
});

test('host size, opacity and both axis functions receive the aggregate values and affect exported marks', async ({ page }) => {
    await open(page, { sizeFields: ['Cost'], opacity: ['Sales'] });
    const original = await symbols(page);
    const before = await page.evaluate(() => {
        const report = (channel: string) => (field: IFieldInfos) => {
            document.body.dataset[channel] = JSON.stringify(field);
            if (channel === 'size') return { domainMin: 17, domainMax: 19, rangeMin: 16, rangeMax: 100 };
            if (channel === 'opacity') return { domainMin: 28, domainMax: 47, rangeMin: .2, rangeMax: .6 };
            return { domainMin: 0, domainMax: 100 };
        };
        window.gw.setScales({ row: report('row'), column: report('column'), opacity: report('opacity'), size: report('size') });
        return window.gw.queries().length;
    });
    for (const channel of ['column', 'row', 'size', 'opacity']) {
        const values = channel === 'column' || channel === 'size' ? [17, 19] : [47, 28];
        await expect.poll(() => page.evaluate(key => JSON.parse(document.body.dataset[key] ?? 'null'), channel)).toEqual({
            values, semanticType: 'quantitative', theme: 'light',
        });
    }
    await expect.poll(async () => (await symbols(page)).map(p => p.radius)).toEqual([2, 5]);
    const after = await symbols(page);
    expect(after[0].alpha).toBeCloseTo(.6);
    expect(after[1].alpha).toBeCloseTo(.2);
    expect(Math.abs(after[0].x - after[1].x)).toBeLessThan(Math.abs(original[0].x - original[1].x));
    expect(Math.abs(after[0].y - after[1].y)).toBeLessThan(Math.abs(original[0].y - original[1].y));
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(before);
    await page.evaluate(() => window.gw.setScales());
    await expect.poll(() => symbols(page)).toEqual(original);
});

test('a failing scale callback can recover without a second query', async ({ page }) => {
    await open(page);
    const before = await page.evaluate(() => window.gw.queries().length);
    await page.evaluate(() => window.gw.setScales({ row: () => { throw new Error('Regional axis unavailable'); } }));
    await expect(page.getByTestId('chart-notice-reason')).toContainText('Regional axis unavailable');
    await page.evaluate(() => window.gw.setScales({ row: { domain: [0, 50] } }));
    await expect(page.getByTestId('chart-notice-reason')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(before);
    expect(await symbols(page)).toHaveLength(2);
});

test('host angle and radius scales affect the arc paths and respond to theme changes', async ({ page }) => {
    await open(page, { geom: 'arc', rows: [], columns: [], theta: ['Sales'], radius: ['Cost'] });
    const paths = () => page.evaluate(async () => {
        const doc = new DOMParser().parseFromString((await window.gw.host.exportChart()).data, 'image/svg+xml');
        return Array.from(doc.querySelectorAll('path[d*="A"]'), p => p.getAttribute('d')!);
    });
    const original = await paths();
    const set = (theme: 'light' | 'dark') => page.evaluate(appearance => {
        window.gw.setScales({
            theta: { domain: [0, 100], range: [0, Math.PI] },
            radius: ({ theme, values }) => {
                document.body.dataset.radius = JSON.stringify({ theme, values });
                return { domainMin: 0, domainMax: 19, rangeMax: theme === 'dark' ? 40 : 60 };
            },
        }, appearance);
    }, theme);
    for (const theme of ['light', 'dark'] as const) {
        await set(theme);
        await expect.poll(() => page.evaluate(() => JSON.parse(document.body.dataset.radius ?? 'null'))).toEqual({ theme, values: [17, 19] });
        await expect.poll(async () => (await paths()).some(d => d.includes(theme === 'dark' ? 'A40,40' : 'A60,60'))).toBeTruthy();
        expect(await paths()).not.toEqual(original);
    }
});

test('host axis ranges can mix callbacks and objects while retaining a saved endpoint', async ({ page }) => {
    await open(page, { scale: { row: { rangeMin: 120 } } });
    const before = await page.evaluate(() => window.gw.queries().length);
    const set = (end: number) => page.evaluate(end => window.gw.setScales({
        column: { domain: [10, 30], range: [10, 110] },
        row: () => ({ domain: [0, 50], range: [50, end] }),
    }), end);
    for (const end of [20, 170]) {
        await set(end);
        await expect.poll(async () => {
            const points = await symbols(page);
            return points.length === 2 ? [points[1].x - points[0].x, points[1].y - points[0].y] : [];
        }).toEqual([10, (120 - end) * 19 / 50]);
    }
    expect(await page.evaluate(() => window.gw.saved()[0].layout.scale)).toEqual({ row: { rangeMin: 120 } });
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(before);
});

test('a changed host domain resets only its own zoom, and equivalent callbacks keep both axes', async ({ page }) => {
    await open(page, { interactiveScale: true });
    const apply = (max: number) => page.evaluate(max => window.gw.setScales({
        row: () => ({ domain: [0, max], range: [120, 20] }),
        column: { domain: [10, 30], range: [10, 110] },
    }), max);
    const svg = page.getByTestId('worksheet-scroll').locator('svg');
    const gap = async () => {
        const p = await symbols(page);
        return p.length === 2 ? [p[1].x - p[0].x, p[1].y - p[0].y] : [];
    };
    await apply(50);
    await expect.poll(gap).toEqual([10, 38]);
    const count = await page.evaluate(() => window.gw.queries().length);
    const point = (await symbols(page))[0];
    const box = (await svg.boundingBox())!;
    await svg.dispatchEvent('wheel', { clientX: box.x + point.x, clientY: box.y + point.y, deltaY: 240, deltaMode: 0 });
    await expect.poll(async () => (await gap())[1]).toBeLessThan(38);
    const zoomed = await gap();
    expect(zoomed[0]).toBeLessThan(10);
    await apply(50);
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await expect.poll(gap).toEqual(zoomed);
    await page.evaluate(() => window.gw.setScales({ row: () => { throw new Error('Bounds unavailable'); } }));
    await expect(page.getByTestId('chart-notice-reason')).toContainText('Bounds unavailable');
    await apply(50);
    await expect(page.getByTestId('chart-notice-reason')).toHaveCount(0);
    await expect.poll(gap).toEqual(zoomed);
    await apply(100);
    await expect.poll(gap).toEqual([zoomed[0], 19]);
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(count);
});

for (const frozen of [false, true]) test('Vega overrides stay local when a host scale object is reused, frozen=' + frozen, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await open(page, { scale: { row: { domainMax: 100 } } });
    await page.evaluate(freeze => {
        const host: IChannelScales = {
            row: () => {
                document.body.dataset.hostAxis = 'called';
                return { domain: [0, 50], range: [120, 20] };
            },
        };
        window.gw.setScales(freeze ? Object.freeze(host) : host);
    }, frozen);
    await expect(page.locator('body')).toHaveAttribute('data-host-axis', 'called');
    await page.evaluate(() => window.gw.setRenderer('vega-lite'));
    await expect(page.locator('.vega-embed svg.marks')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    await page.evaluate(() => {
        delete document.body.dataset.hostAxis;
        window.gw.load([{
            name: 'Unrelated worksheet', renderer: 'native', geom: 'circle', useSvg: true,
            rows: ['Sales'], columns: ['Cost'], color: ['Region'],
        }]);
    });
    await expect(page.getByTestId('worksheet-scroll')).toBeVisible();
    await expect(page.locator('body')).toHaveAttribute('data-host-axis', 'called');
    await expect.poll(async () => {
        const points = await symbols(page);
        return points.length === 2 ? points[1].y - points[0].y : null;
    }).toBe(38);
    expect(errors).toEqual([]);
});
