import { expect, test, type Page } from '@playwright/test';
import type { ChartRequest } from './native-renderer.fixture';
import { exportChartList } from './native-renderer.helpers';

// How a chart finds its renderer, in the mounted editor: an ordinary chart is drawn by the renderer it
// names or not at all, maps and tables keep their own components, and the host is told the truth.

const bars: ChartRequest = { name: 'Bars', renderer: 'native', rows: ['Region'], columns: ['Sales'] };
const levels: ChartRequest = { name: 'Levels', renderer: 'native', rows: ['Region', 'Category', 'Subcategory'], columns: ['f_ratio'] };
const betweenMeasures: ChartRequest = { name: 'Between measures', renderer: 'native', geom: 'bar', rows: ['Sales'], columns: ['Cost'] };
const noBoxValues: ChartRequest = { name: 'No box values', renderer: 'native', geom: 'boxplot', rows: ['Region'], columns: ['Category'] };
const renderers = ['vega-lite', 'observable-plot', 'native'] as const;

async function open(page: Page, charts: ChartRequest[]) {
    await page.goto('/tests/e2e/native-renderer.html');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate((list) => window.gw.load(list), charts);
}
const sheet = (page: Page) => page.getByTestId('worksheet-scroll');
const notice = (page: Page) => page.getByTestId('chart-notice');
const vega = (page: Page) => page.locator('.vega-embed');
const plot = (page: Page) => page.locator('svg[class^="plot-"], figure[class^="plot-"]');
const map = (page: Page) => page.locator('.leaflet-container');
const status = (page: Page) => page.evaluate(() => window.gw.host.status());
const saved = (page: Page) => page.evaluate(() => window.gw.saved());
const shelves = (chart: Awaited<ReturnType<typeof saved>>[number]) => ({ rows: chart.encodings.rows.map((f) => f.fid), columns: chart.encodings.columns.map((f) => f.fid) });

test('changing a log axis reports omissions only for the new result', async ({ page }) => {
    const reports: string[] = [];
    page.on('console', message => {
        if (message.text().includes('[worksheet renderer] The logarithmic')) reports.push(message.text());
    });
    const first: ChartRequest = { ...bars, geom: 'point', scale: { column: { type: 'log', domainMax: 0 } } };
    await open(page, [first]);
    await expect.poll(() => reports.length).toBe(1);
    const warnings = page.getByTestId('worksheet-warnings');
    await expect(warnings).toContainText('sum(Sales)');
    await expect(warnings).toContainText('positive');
    await expect(warnings).toContainText('linear scale');
    const second = { ...first, columns: ['Cost'] };
    await page.evaluate(chart => window.gw.load([chart]), second);
    await expect.poll(() => reports.at(-1)).toContain('sum(Cost)');
    await expect(warnings).toContainText('sum(Cost)');
    await expect(warnings).not.toContainText('sum(Sales)');
    await page.evaluate(chart => window.gw.load([chart]), bars);
    await expect.poll(() => status(page)).toBe('idle');
    await expect(warnings).toHaveCount(0);
    expect(reports).toEqual([expect.stringContaining('sum(Sales)'), expect.stringContaining('sum(Cost)')]);
});

test('invalid axis values are explained beside live SVG and its action menu, then cleared on replacement', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?dates&invalidValues');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    const points: ChartRequest = {
        name: 'Points', geom: 'point', renderer: 'native', columns: ['Date'], rows: ['Cost'],
        aggregate: false, useSvg: true, showActions: true,
    };
    await page.evaluate(chart => window.gw.load([chart]), points);
    const warnings = page.getByTestId('worksheet-warnings');
    await expect(sheet(page).locator('svg.marks')).toBeVisible();
    await warnings.getByRole('button', { name: 'Details (3)' }).press('Enter');
    for (const text of ['Date', 'invalid dates (1)', 'Cost', 'missing values (1)', 'invalid numbers (1)', 'source data']) {
        await expect(warnings).toContainText(text);
    }
    await expect.poll(() => status(page)).toBe('idle');
    await page.getByRole('button', { name: 'Click to view actions' }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(warnings.getByRole('button', { name: 'Collapse' })).toBeVisible();
    expect((await page.evaluate(() => window.gw.host.exportChart())).images).toBe(1);
    await page.evaluate(chart => window.gw.load([chart]), bars);
    await expect(sheet(page).locator('canvas.marks')).toBeVisible();
    await expect(warnings).toHaveCount(0);
    await expect.poll(() => status(page)).toBe('idle');
});

test('base64 export reports the outcome of the clipboard write', async ({ page }) => {
    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', {
            value: {
                async writeText(data: string) {
                    if (document.body.dataset.denyClipboard) {
                        throw new DOMException('Clipboard write denied', 'NotAllowedError');
                    }
                    document.body.dataset.copiedChart = data.slice(0, 32);
                },
            },
        });
    });
    const errors: Error[] = [];
    page.on('pageerror', (error) => errors.push(error));
    await open(page, [bars]);
    await expect(sheet(page)).toBeVisible();
    await expect.poll(() => status(page)).toBe('idle');
    const exportButton = page.locator('button').filter({ has: page.locator('svg path[d="M4 15.5l4-4 4 4"]') });
    await exportButton.click();

    const copyButton = page.getByRole('button', { name: 'Export as base64' });
    const copyStatus = page.getByRole('dialog').filter({ has: copyButton }).getByRole('status');
    await copyButton.click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-chart', /^data:image\/png;base64,/);
    await expect(copyStatus).toHaveText('Chart copied to the clipboard.');

    await page.evaluate(() => {
        document.body.dataset.denyClipboard = 'true';
    });
    await copyButton.click();
    await expect(copyStatus).toHaveText('Could not copy the chart to the clipboard.');
    expect(errors).toEqual([]);
});

/** The editor reports every failed query in a dialog of its own, over the chart area. */
async function dismissErrorDialog(page: Page) {
    const dialog = page.getByRole('dialog').filter({ hasText: 'Computation service' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).first().click();
    await expect(dialog).toHaveCount(0);
}
/** No renderer other than the notice has anything on screen. */
async function nothingDrawn(page: Page) {
    await expect(sheet(page)).toHaveCount(0);
    await expect(vega(page)).toHaveCount(0);
    await expect(plot(page)).toHaveCount(0);
    await expect(map(page)).toHaveCount(0);
}

test('a bar between two measures queries both aggregates and exports a worksheet', async ({ page }) => {
    await open(page, [betweenMeasures]);
    await expect(sheet(page)).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
    await expect(vega(page)).toHaveCount(0);
    await expect(plot(page)).toHaveCount(0);
    await expect.poll(() => status(page)).toBe('idle');
    const asked = await page.evaluate(() => window.gw.queries().flatMap((q) => q.workflow).flatMap((step) => (step.type === 'view' ? step.query : [])));
    expect(asked).toContainEqual({
        op: 'aggregate', groupBy: [], measures: [
            { field: 'Sales', agg: 'sum', asFieldKey: '__ws_rowm0' },
            { field: 'Cost', agg: 'sum', asFieldKey: '__ws_columnm0' },
        ],
    });
    const chart = await page.evaluate(() => window.gw.host.exportChart());
    expect(chart).toMatchObject({ title: 'Between measures', chartType: 'worksheet', images: 1 });
    expect(chart.data).toContain('sum(Sales)');
    expect(chart.data).toContain('sum(Cost)');
});

test('R1: a chart the worksheet renderer cannot draw says why and is not drawn by another renderer', async ({ page }) => {
    await open(page, [noBoxValues]);
    await expect(notice(page)).toHaveAttribute('data-state', 'unsupported');
    await expect(page.getByTestId('chart-notice-reason')).toContainText('A box plot needs at least one continuous axis');
    await nothingDrawn(page);
    const [chart] = await saved(page);
    expect(chart.layout.renderer).toBe('native');
    expect(chart.config.geoms).toEqual(['boxplot']);
    expect(shelves(chart)).toEqual({ rows: ['Region'], columns: ['Category'] });
    await expect.poll(() => status(page)).toBe('error');
    expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ images: 0 });
    // The same shelves under a mark type it draws: the notice goes and the sheet comes, with no reload.
    await page.evaluate(() => window.gw.setGeom('point'));
    await expect(sheet(page)).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
    await expect.poll(() => status(page)).toBe('idle');
});

test('R2: a failed query shows the error, no other renderer takes over, and trying again or changing the chart recovers', async ({ page }) => {
    await open(page, [bars, { ...bars, name: 'By category', rows: ['Category'] }]);
    await expect(sheet(page)).toBeVisible();
    await expect.poll(() => status(page)).toBe('idle');
    const first = await page.evaluate(() => window.gw.host.exportChart());
    expect(first).toMatchObject({ title: 'Bars', chartType: 'worksheet', images: 1 });
    expect(first.data).toContain('<svg');

    // The second chart is opened while the data source is down.
    await page.evaluate(() => { window.gw.failQueries(true); window.gw.host.openChart(1); });
    await expect(notice(page)).toHaveAttribute('data-state', 'failed');
    await expect(page.getByTestId('chart-notice-reason')).toHaveText('The data source is offline.');
    await nothingDrawn(page);
    await expect.poll(() => status(page)).toBe('error');
    // The host gets no image, in particular not the one of the chart drawn before.
    expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ images: 0, data: '' });
    let [, chart] = await saved(page);
    expect(chart.layout.renderer).toBe('native');
    expect(shelves(chart)).toEqual({ rows: ['Category'], columns: ['Sales'] });
    // Trying again while it is still down fails again, in the same place.
    await dismissErrorDialog(page);
    await page.getByTestId('chart-notice-retry').click();
    await dismissErrorDialog(page);
    await expect(notice(page)).toHaveAttribute('data-state', 'failed');
    await nothingDrawn(page);

    await page.evaluate(() => window.gw.failQueries(false));
    await page.getByTestId('chart-notice-retry').click();
    await expect(sheet(page)).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
    await expect.poll(() => status(page)).toBe('idle');
    expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ title: 'By category', chartType: 'worksheet', images: 1 });

    // A failure also clears when the chart itself is changed.
    await page.evaluate(() => { window.gw.failQueries(true); window.gw.load([{ name: 'Costs', renderer: 'native', rows: ['Region'], columns: ['Cost'] }]); });
    await expect(notice(page)).toHaveAttribute('data-state', 'failed');
    await dismissErrorDialog(page);
    await page.evaluate(() => { window.gw.failQueries(false); window.gw.setGeom('point'); });
    await expect(sheet(page)).toBeVisible();
    [chart] = await saved(page);
    expect(chart.layout.renderer).toBe('native');
});

test('a cached query that fails under a new axis type keeps its retry notice', async ({ page }) => {
    const raw = { ...bars, geom: 'point', aggregate: false };
    await open(page, [raw]);
    await expect(sheet(page)).toBeVisible();
    await expect.poll(() => status(page)).toBe('idle');
    const initial = await page.evaluate(() => window.gw.queries().length);
    await page.evaluate(chart => window.gw.load([{ ...chart, temporalRows: true }]), raw);
    await expect(notice(page)).toHaveAttribute('data-state', 'failed');
    await expect(page.getByTestId('chart-notice-reason')).toContainText('not a date');
    await expect(page.getByTestId('chart-notice-retry')).toBeVisible();
    await expect.poll(() => status(page)).toBe('error');
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(initial);
    expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ images: 0 });
    await page.getByTestId('chart-notice-retry').click();
    await expect.poll(() => page.evaluate(() => window.gw.queries().length)).toBeGreaterThan(initial);
    await expect(notice(page)).toHaveAttribute('data-state', 'failed');
    await page.evaluate(chart => window.gw.load([chart]), raw);
    await expect(sheet(page)).toBeVisible();
    await expect.poll(() => status(page)).toBe('idle');
    await expect(notice(page)).toHaveCount(0);
});

test('an axis and filter change never interprets rows from the previous query as dates', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?mixed-times');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    const raw = { ...bars, geom: 'point', aggregate: false };
    await page.evaluate(chart => window.gw.load([{ ...chart, categoryFilter: 'A' }]), raw);
    await expect(sheet(page)).toBeVisible();
    await expect.poll(() => status(page)).toBe('idle');
    const before = await page.evaluate(() => window.gw.queries().length);
    await page.evaluate(chart => window.gw.load([{ ...chart, name: 'Valid dates', categoryFilter: 'B', temporalRows: true }]), raw);
    await expect.poll(() => page.evaluate(() => window.gw.queries().length)).toBeGreaterThan(before);
    await expect.poll(() => status(page)).toBe('idle');
    await expect(notice(page)).toHaveCount(0);
    expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ title: 'Valid dates', images: 1 });
});

test('a filter refresh preserves the scrolled sheet while the replacement query is pending', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?long&holdFiltered');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    const chart = { ...bars, geom: 'bar', useSvg: true };
    await page.evaluate(raw => window.gw.load([raw]), chart);
    const view = sheet(page);
    await expect(view.locator('svg')).toContainText('Member 100');
    await expect.poll(() => status(page)).toBe('idle');
    await view.evaluate(node => { node.scrollTop = 240; });
    await expect(view.locator('svg')).not.toContainText('Member 100');
    const offset = () => view.evaluate(node => node.scrollTop);
    expect(await offset()).toBe(240);
    await page.evaluate(raw => window.gw.load([{ ...raw, categoryFilter: 'A' }]), chart);
    await expect.poll(() => status(page)).toBe('computing');
    await expect(view.locator('svg')).toBeVisible();
    await expect(view.locator('svg')).toHaveCSS('pointer-events', 'none');
    expect(await offset()).toBe(240);
    await page.evaluate(() => window.gw.releaseQueries());
    await expect.poll(() => status(page)).toBe('idle');
    await expect(view.locator('svg')).toBeVisible();
    expect(await offset()).toBe(240);
});

test('a different chart starts at its first row even when the previous chart was scrolled', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?long');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(raw => window.gw.load([raw, { ...raw, name: 'Costs', columns: ['Cost'] }]), { ...bars, geom: 'bar', useSvg: true });
    const view = sheet(page);
    await expect(view.locator('svg')).toContainText('Member 100');
    await view.evaluate(node => { node.scrollTop = 240; });
    await expect(view.locator('svg')).not.toContainText('Member 100');
    await page.evaluate(() => window.gw.host.openChart(1));
    await expect(view.locator('svg')).toContainText('Cost');
    await expect.poll(() => status(page)).toBe('idle');
    expect(await view.evaluate(node => node.scrollTop)).toBe(0);
    await expect(view.locator('svg')).toContainText('Member 100');
});

test('R4: only the user changes the renderer, and a renderer that cannot show every level draws none of them', async ({ page }) => {
    await open(page, [levels]);
    await expect(sheet(page)).toBeVisible();
    await expect.poll(() => status(page)).toBe('idle');
    // E1 in the mounted editor: the ratio is asked for at the grain of all three levels, through the host's computation.
    const asked = await page.evaluate(() => window.gw.queries().flatMap((q) => q.workflow).flatMap((step) => (step.type === 'view' ? step.query : [])));
    expect(asked).toContainEqual({ op: 'aggregate', groupBy: ['Category', 'Region', 'Subcategory'], measures: [{ field: '((sum ("Sales") ) / (sum ("Cost") ))', agg: 'expr', asFieldKey: '__ws_columnm0' }] });
    const before = shelves((await saved(page))[0]);
    expect(before).toEqual({ rows: ['Region', 'Category', 'Subcategory'], columns: ['f_ratio'] });

    for (const [renderer, name] of [['vega-lite', 'VegaLite'], ['observable-plot', 'Observable Plot']] as const) {
        await page.evaluate((to) => window.gw.setRenderer(to), renderer);
        await expect(notice(page)).toHaveAttribute('data-state', 'levels');
        await expect(notice(page)).toContainText(`${name} cannot show every level of this chart`);
        await expect(page.getByTestId('chart-notice-reason')).toContainText('Region, Category, Subcategory');
        await nothingDrawn(page);
        await expect.poll(() => status(page)).toBe('error');
        const [chart] = await saved(page);
        // The choice is the user's and stays; the fields are all still there.
        expect(chart.layout.renderer).toBe(renderer);
        expect(shelves(chart)).toEqual(before);
    }
    await page.evaluate(() => window.gw.setRenderer('native'));
    await expect(sheet(page)).toBeVisible();
    await expect(notice(page)).toHaveCount(0);

    // A chart the other renderers can show in full is drawn by the one the user picks.
    await page.evaluate((chart) => window.gw.load([chart]), { ...bars, rows: ['Region', 'Category'] });
    await expect(sheet(page)).toBeVisible();
    await page.evaluate(() => window.gw.setRenderer('vega-lite'));
    await expect(vega(page)).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);
    await page.evaluate(() => window.gw.setRenderer('observable-plot'));
    await expect(plot(page).first()).toBeVisible();
    await expect(vega(page)).toHaveCount(0);
});

test('M1: a map is drawn by the map component under every renderer setting', async ({ page }) => {
    await open(page, renderers.map((renderer) => ({ name: `Map ${renderer}`, renderer, map: true })));
    for (const [index, renderer] of renderers.entries()) {
        await page.evaluate((to) => window.gw.host.openChart(to), index);
        await expect(map(page)).toBeVisible();
        // The points are painted on Leaflet's own canvas, from the map's own query.
        await expect(map(page).locator('canvas')).toHaveCount(1);
        await expect(notice(page)).toHaveCount(0);
        await expect(sheet(page)).toHaveCount(0);
        await expect(vega(page)).toHaveCount(0);
        expect((await saved(page))[index].layout.renderer).toBe(renderer);
    }
    const fields = await page.evaluate(() => window.gw.queries().flatMap((q) => q.workflow).flatMap((step) => (step.type === 'view' ? step.query : [])).flatMap((query) => (query.op === 'aggregate' ? query.groupBy : query.op === 'raw' ? query.fields : [])));
    expect(fields).toEqual(expect.arrayContaining(['Lat', 'Lon']));
});

test('M2: an ordinary chart turned into a map and back keeps its renderer', async ({ page }) => {
    await open(page, [bars]);
    await expect(sheet(page)).toBeVisible();
    await page.evaluate(() => window.gw.setMap(true));
    await expect(map(page)).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);
    let [chart] = await saved(page);
    expect(chart.layout.renderer).toBe('native');
    expect(chart.config).toMatchObject({ coordSystem: 'geographic', geoms: ['poi'] });
    expect(shelves(chart)).toEqual({ rows: ['Region'], columns: ['Sales'] });

    await page.evaluate(() => window.gw.setMap(false));
    await expect(sheet(page)).toBeVisible();
    await expect(map(page)).toHaveCount(0);
    await expect(vega(page)).toHaveCount(0);
    [chart] = await saved(page);
    expect(chart.layout.renderer).toBe('native');
    expect(chart.config).toMatchObject({ coordSystem: 'generic' });
    await expect.poll(() => status(page)).toBe('idle');
});

test('H1: the host switches and exports charts across renderers, and a chart that is not drawn exports no image', async ({ page }) => {
    await open(page, [bars, { name: 'Vega bars', renderer: 'vega-lite', rows: ['Region'], columns: ['Sales'] }, noBoxValues, levels]);
    await expect(sheet(page)).toBeVisible();
    expect(await page.evaluate(() => [window.gw.host.chartCount(), window.gw.host.chartIndex()])).toEqual([4, 0]);

    await page.evaluate(() => window.gw.host.openChart(1));
    await expect(vega(page)).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
    expect(await page.evaluate(() => [window.gw.host.chartCount(), window.gw.host.chartIndex()])).toEqual([4, 1]);
    await page.evaluate(() => window.gw.host.openChart(2));
    await expect(notice(page)).toHaveAttribute('data-state', 'unsupported');
    expect(await page.evaluate(() => [window.gw.host.chartCount(), window.gw.host.chartIndex()])).toEqual([4, 2]);
    await page.evaluate(() => window.gw.host.openChart(3));
    await expect(sheet(page)).toBeVisible();

    // Exporting them all, started from a worksheet chart and from the chart that is not drawn alike.
    for (const start of [3, 2, 1]) {
        await page.evaluate((index) => window.gw.host.openChart(index), start);
        const list = await exportChartList(page);
        expect(list).toEqual([
            { index: 0, title: 'Bars', chartType: 'worksheet', images: 1 },
            { index: 1, title: 'Vega bars', chartType: 'vega', images: 1 },
            // The chart its renderer cannot draw is reported without an image, not with its neighbor's.
            expect.objectContaining({ index: 2, images: 0 }),
            { index: 3, title: 'Levels', chartType: 'worksheet', images: 1 },
        ]);
        // The export leaves the editor on the chart it started from.
        expect(await page.evaluate(() => window.gw.host.chartIndex())).toBe(start);
    }
});


test('release default: new and unspecified charts use the bundled worksheet renderer', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    expect((await saved(page))[0].layout.renderer).toBe('native');
    await page.evaluate(() => window.gw.load([{ name: 'Default', rows: ['Region', 'Category', 'Subcategory'], columns: ['Sales'] }]));
    await expect(sheet(page)).toBeVisible();
    await expect.poll(() => status(page)).toBe('idle');
    expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ chartType: 'worksheet', images: 1 });
});

for (const component of ['viewer', 'editor']) {
    test(`${component} uses the host default on import and respects explicit per-chart choices`, async ({ page }) => {
        await page.goto(`/tests/e2e/native-renderer.html?${component}&vega&import`);
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await expect(vega(page)).toBeVisible();
        await expect.poll(() => status(page)).toBe('idle');
        expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ title: 'Imported', chartType: 'vega', images: 1 });
        expect((await saved(page))[0].layout.renderer).toBe('vega-lite');

        await page.evaluate((chart) => window.gw.load([chart]), bars);
        await expect(sheet(page)).toBeVisible();
        await expect.poll(() => status(page)).toBe('idle');
        expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ title: 'Bars', chartType: 'worksheet', images: 1 });
        expect((await saved(page))[0].layout.renderer).toBe('native');
    });
    test(`${component} imports a controlled chart using a new keepAlive host default`, async ({ page }) => {
        await page.goto(`/tests/e2e/native-renderer.html?${component}&keepAlive&import`);
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await expect(sheet(page)).toBeVisible();
        await expect.poll(() => status(page)).toBe('idle');
        expect((await saved(page))[0].layout.renderer).toBe('native');
        await page.evaluate(() => window.gw.remount('vega-lite'));
        await expect(vega(page)).toBeVisible();
        await expect.poll(() => status(page)).toBe('idle');
        expect((await saved(page))[0].layout.renderer).toBe('vega-lite');
        expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ title: 'Imported', chartType: 'vega', images: 1 });
    });

    for (const prop of ['spec', 'vlSpec']) {
        test(`the ${component} maps ${prop} using the host's renderer and keeps the chart identity`, async ({ page }) => {
            await page.goto(`/tests/e2e/native-renderer.html?${component}&vega&${prop}`);
            await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
            await expect(vega(page)).toBeVisible();
            await expect.poll(() => status(page)).toBe('idle');
            const [chart] = await saved(page);
            expect(chart.layout.renderer).toBe('vega-lite');
            expect(shelves(chart)).toEqual({ rows: ['Sales'], columns: ['Category'] });
            expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ title: 'Chart 1', chartType: 'vega', images: 1 });
        });
    }
}

test('a failed imported chart reports an error and a successful replacement recovers', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?viewer&vega');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => {
        window.gw.failQueries(true);
        window.gw.load([{ name: 'Offline', rows: ['Region'], columns: ['Sales'] }]);
    });
    await expect.poll(() => status(page)).toBe('error');
    expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ images: 0 });
    await page.evaluate(() => {
        window.gw.failQueries(false);
        window.gw.load([{ name: 'Online', rows: ['Region'], columns: ['Sales'] }]);
    });
    await expect.poll(() => status(page)).toBe('idle');
    expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ title: 'Online', chartType: 'vega', images: 1 });
});

for (const [expected, chart] of [
    ['idle', { name: 'Empty', renderer: 'native' }],
    ['error', { ...levels, renderer: 'vega-lite' }],
] as const) {
    test(`a late Vega query cannot overwrite a chart's final ${expected} status`, async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html?viewer&vega&import&hold');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await expect.poll(() => status(page)).toBe('computing');
        await page.evaluate((next) => window.gw.load([next]), chart);
        await expect(page.getByTestId('chart-not-drawn')).toHaveCount(1);
        await expect.poll(() => status(page)).toBe(expected);
        // Finish the previous renderer's outstanding computation after the switch.
        await page.evaluate(async () => {
            await window.gw.releaseQueries();
            await new Promise((resolve) => requestAnimationFrame(resolve));
        });
        expect(await status(page)).toBe(expected);
        expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ images: 0, data: '' });
    });
}

test('release default: PureRenderer renders and exports a worksheet without a renderer setting', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?pure=1');
    await expect(sheet(page)).toBeVisible();
    await expect.poll(async () => {
        try { return (await page.evaluate(() => window.pureExport()))[0] ?? ''; }
        catch { return ''; }
    }).toContain('<svg');
    await expect(vega(page)).toHaveCount(0);
});


test('an empty app and cleared shelves stay blank and idle in the production package', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?empty=1');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await expect(notice(page)).toHaveCount(0);
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => status(page)).toBe('idle');
    expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ images: 0 });
    await page.evaluate((chart) => window.gw.load([chart]), bars);
    await expect(sheet(page)).toBeVisible();
    await expect.poll(() => status(page)).toBe('idle');
    const drawn = await page.evaluate(() => window.gw.host.exportChart());
    expect(drawn).toMatchObject({ chartType: 'worksheet', images: 1 });
    expect(drawn.data).toContain('<svg');
    await page.evaluate(() => window.gw.load([{ name: 'Cleared' }]));
    await expect(notice(page)).toHaveCount(0);
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => status(page)).toBe('idle');
    expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ images: 0, data: '' });
});

test('worksheet field warnings stay beside a usable chart, then clear on switch or repair', async ({ page }) => {
    const area: ChartRequest = { ...bars, name: 'Ignored size', geom: 'area', sizeFields: ['Cost'] };
    await open(page, [area, { ...bars, name: 'Other chart' }]);
    const warnings = page.getByTestId('worksheet-warnings');
    await expect(warnings).toBeVisible();
    await expect(warnings.getByRole('status')).toContainText('Cost');
    await expect(warnings).toContainText('Size');
    await expect(warnings).toContainText('scatter plot');
    await expect(sheet(page)).toBeVisible();
    await expect.poll(() => status(page)).toBe('idle');
    const chart = await saved(page);
    const button = warnings.getByRole('button', { name: /Details/ });
    await button.press('Enter');
    await expect(button).toHaveCount(0);
    await expect(warnings.getByRole('button', { name: /Collapse/ })).toHaveAttribute('aria-expanded', 'true');
    const noteBox = await warnings.boundingBox();
    const canvas = await sheet(page).boundingBox();
    expect(noteBox!.y + noteBox!.height).toBeLessThanOrEqual(canvas!.y + 1);
    expect((await page.evaluate(() => window.gw.host.exportChart())).images).toBeGreaterThan(0);
    expect(await saved(page)).toEqual(chart);
    await page.evaluate(() => window.gw.host.openChart(1));
    await expect(warnings).toHaveCount(0);
    await page.evaluate(() => window.gw.host.openChart(0));
    await expect(warnings.getByRole('button', { name: /Details/ })).toHaveAttribute('aria-expanded', 'false');
    await page.evaluate(() => window.gw.setGeom('point'));
    await expect(warnings).toHaveCount(0);
    await expect.poll(() => status(page)).toBe('idle');
    const [corrected] = await saved(page);
    expect(corrected.layout.renderer).toBe('native');
    expect(corrected.encodings.size[0].fid).toBe('Cost');
});

test('a keyboard user can fix a rejected format in the editor without changing renderer', async ({ page }) => {
    await open(page, [{ ...bars, format: { numberFormat: 'invalid-pattern' } }]);
    const warnings = page.getByTestId('worksheet-warnings');
    await expect(warnings).toContainText('invalid-pattern');
    await warnings.getByRole('button', { name: /Details/ }).press('Space');
    await warnings.getByRole('button', { name: 'Open chart settings' }).press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('#format_numberFormat').fill('$.2f');
    await dialog.getByRole('button', { name: 'Confirm' }).press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(warnings).toHaveCount(0);
    await expect(sheet(page)).toBeFocused();
    await expect.poll(() => status(page)).toBe('idle');
    expect((await saved(page))[0].layout).toMatchObject({ renderer: 'native', format: { numberFormat: '$.2f' } });
    await expect.poll(() => page.evaluate(async () => (await window.gw.host.exportChart()).data)).toContain('$');
});

test('a viewer can read all fixes without a dead editor action', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?viewer');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(chart => window.gw.load([chart]), { ...bars, geom: 'area', sizeFields: ['Cost'], format: { numberFormat: 'bad-pattern' } });
    const warnings = page.getByTestId('worksheet-warnings');
    await expect(warnings).toContainText('Cost');
    await warnings.getByRole('button', { name: 'Details (2)' }).click();
    await expect(warnings.getByText(/bad-pattern/)).toBeVisible();
    await expect(warnings).toContainText('source chart');
    await expect(warnings.getByRole('button', { name: 'Open chart settings' })).toHaveCount(0);
    await expect(sheet(page)).toBeVisible();
    await expect.poll(() => status(page)).toBe('idle');
});

test('an embedded editor keeps excluded chart settings out of worksheet notes', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?no-config');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(chart => window.gw.load([chart]), { ...bars, format: { numberFormat: 'bad-pattern' } });
    const warnings = page.getByTestId('worksheet-warnings');
    await expect(warnings).toContainText('bad-pattern');
    await warnings.getByRole('button', { name: /Details/ }).click();
    await expect(warnings).toContainText('source chart');
    await expect(warnings.getByRole('button', { name: 'Open chart settings' })).toHaveCount(0);
});

test('an expression-only chart explains disabled aggregation while cleared shelves remain blank', async ({ page }) => {
    const expression: ChartRequest = { name: 'Margin', renderer: 'native', rows: ['f_ratio'], aggregate: false };
    await open(page, [expression]);
    await expect(notice(page)).toHaveAttribute('data-state', 'unsupported');
    await expect(page.getByTestId('chart-notice-reason')).toContainText('Ratio');
    await expect(page.getByTestId('chart-notice-reason')).toContainText('Turn on aggregation');
    await page.evaluate(chart => window.gw.load([chart]), { ...expression, aggregate: true });
    await expect(sheet(page)).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
    await page.evaluate(chart => window.gw.load([chart]), { ...expression, rows: [] });
    await expect(sheet(page)).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);
    await expect(page.getByTestId('worksheet-warnings')).toHaveCount(0);
    await expect.poll(() => status(page)).toBe('idle');
});

test('independent log axes count omissions together across panes', async ({ page }) => {
    await open(page, [{
        ...bars, geom: 'point', columns: ['Region', 'Sales'], rows: ['Category'], resolve: { x: true },
        scale: { column: { type: 'log', domainMax: 0 } },
    }]);
    const warnings = page.getByTestId('worksheet-warnings');
    await expect(warnings.getByRole('button', { name: 'Details (1)' })).toBeVisible();
    await expect(warnings).toContainText('sum(Sales)');
    await expect(warnings).toContainText('positive values (4)');
});

test('expanded notes reserve their space during a refresh without showing obsolete omissions', async ({ page }) => {
    // The fixture holds queries for Lat, so only the second request pauses.
    await page.goto('/tests/e2e/native-renderer.html?dates&invalidValues&holdMap');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    const chart: ChartRequest = { name: 'Costs', renderer: 'native', geom: 'point', columns: ['Sales'], rows: ['Cost'], aggregate: false };
    await page.evaluate(c => window.gw.load([c]), chart);
    const warnings = page.getByTestId('worksheet-warnings');
    await warnings.getByRole('button', { name: 'Details (2)' }).click();
    const collapse = warnings.getByRole('button', { name: 'Collapse' });
    await expect(collapse).toHaveAttribute('aria-expanded', 'true');
    const height = () => warnings.evaluate(el => el.getBoundingClientRect().height);
    const before = await height();
    await collapse.focus();
    await page.evaluate(c => window.gw.load([c]), { ...chart, columns: ['Lat'] });
    await expect.poll(() => status(page)).toBe('computing');
    await expect(warnings).toHaveCount(1);
    await expect(warnings).toHaveAttribute('aria-busy', 'true');
    await expect(collapse).toBeFocused();
    await expect(warnings.getByText(/invalid numbers/).first()).toBeHidden();
    await expect(warnings.getByText(/missing values/).first()).toBeHidden();
    expect(await height()).toBe(before);
    await page.evaluate(() => window.gw.releaseQueries());
    await expect.poll(() => status(page)).toBe('idle');
    await expect(collapse).toHaveAttribute('aria-expanded', 'true');
    await expect(warnings).toContainText('invalid numbers (1)');
    await expect(warnings).toContainText('missing values (1)');
    await expect(collapse).toBeFocused();
});

test('refreshing omissions keeps independent format notes visible', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?dates&invalidValues&holdMap');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    const chart: ChartRequest = { name: 'Costs', renderer: 'native', geom: 'point', columns: ['Sales'], rows: ['Cost'], aggregate: false,
        format: { numberFormat: 'bad-format' } };
    await page.evaluate(c => window.gw.load([c]), chart);
    const warnings = page.getByTestId('worksheet-warnings');
    await warnings.getByRole('button', { name: 'Details (3)' }).click();
    await page.evaluate(c => window.gw.load([c]), { ...chart, columns: ['Lat'] });
    await expect.poll(() => status(page)).toBe('computing');
    await expect(warnings.locator('p').first()).toContainText('bad-format');
    await expect(warnings.locator('p').first()).toBeVisible();
    await expect(warnings.getByRole('listitem')).toHaveCount(0);
    await page.evaluate(() => window.gw.releaseQueries());
    await expect.poll(() => status(page)).toBe('idle');
    await expect(warnings.getByRole('listitem')).toHaveCount(2);
});

test('a pie with only ignored fields explains why it cannot draw, and hidden polar settings stay quiet after switching marks', async ({ page }) => {
    const pie: ChartRequest = { ...bars, geom: 'arc', pieFacets: true, columns: [], rows: ['Sales'] };
    await open(page, [pie]);
    await expect(notice(page)).toHaveAttribute('data-state', 'unsupported');
    await expect(page.getByTestId('chart-notice-reason')).toContainText('Sales');
    await expect(page.getByTestId('chart-notice-reason')).toContainText('Angle');
    expect(await page.evaluate(() => window.gw.queries().length)).toBe(0);
    await page.evaluate(c => window.gw.load([c]), { ...pie, rows: [], sizeFields: ['Cost'] });
    await expect(sheet(page)).toBeVisible();
    await expect(page.getByTestId('worksheet-warnings')).toContainText('Cost');
    await page.evaluate(c => window.gw.load([c]), { ...pie, aggregate: false, theta: ['f_ratio'] });
    await expect(page.getByTestId('chart-notice-reason')).toContainText('Turn on aggregation');
    await page.evaluate(c => window.gw.load([c]), { ...bars, geom: 'bar', scale: { radius: { domainMin: 1 }, theta: { domainMax: 60 } } });
    await expect(sheet(page)).toBeVisible();
    await expect(page.getByTestId('worksheet-warnings')).toHaveCount(0);
    await expect.poll(() => status(page)).toBe('idle');
});

test('a short auto viewer stays compact and keeps focus on the chart when its final note clears', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?viewer');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    const chart: ChartRequest = { ...bars, geom: 'bar', size: { mode: 'auto', width: 640, height: 320 } };
    const load = async (c: ChartRequest) => {
        await page.evaluate(request => window.gw.load([request]), c);
        await expect(sheet(page)).toBeVisible();
        await expect.poll(() => status(page)).toBe('idle');
    };
    const whitespace = () => sheet(page).evaluate(scroll => scroll.parentElement!.parentElement!.getBoundingClientRect().height - scroll.getBoundingClientRect().height);
    const dimensions = () => page.evaluate(async () => {
        const { data } = await window.gw.host.exportChart();
        const doc = new DOMParser().parseFromString(data, 'image/svg+xml');
        return [doc.documentElement.getAttribute('width'), doc.documentElement.getAttribute('height')];
    });
    await load(chart);
    await expect.poll(whitespace).toBeLessThan(20);
    const original = await dimensions();
    await load({ ...chart, format: { numberFormat: 'bad-pattern' } });
    const warnings = page.getByTestId('worksheet-warnings');
    await warnings.getByRole('button', { name: /Details/ }).click();
    const collapse = warnings.getByRole('button', { name: 'Collapse' });
    await collapse.focus();
    await expect.poll(whitespace).toBeLessThan(20);
    expect(await dimensions()).toEqual(original);
    await load(chart);
    await expect(warnings).toHaveCount(0);
    await expect(sheet(page)).toBeFocused();
    await expect.poll(whitespace).toBeLessThan(20);
    expect(await dimensions()).toEqual(original);
});
