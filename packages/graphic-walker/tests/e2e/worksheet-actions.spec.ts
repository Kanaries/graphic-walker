import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { ChartRequest } from './native-renderer.fixture';

const sheet = (page: Page) => page.getByTestId('worksheet-scroll');
const trigger = (page: Page) => page.getByRole('button', { name: 'Click to view actions' });
const ready = (page: Page) => expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');

async function open(page: Page, settings: Partial<ChartRequest> = {}, long = false) {
    await page.goto('/tests/e2e/native-renderer.html' + (long ? '?long' : ''));
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(options => window.gw.load([
        { name: 'Bars', geom: 'bar', renderer: 'native', rows: ['Region'], columns: ['Sales'], ...options },
        { name: 'Costs', geom: 'bar', renderer: 'native', rows: ['Category'], columns: ['Cost'], ...options },
    ]), settings);
    await expect(sheet(page)).toBeVisible();
    await ready(page);
}

async function action(page: Page, name: string) {
    await expect(page.getByRole('menu')).toHaveCount(0);
    await trigger(page).click();
    await page.getByRole('menuitem', { name, exact: true }).click();
}

async function download(page: Page, format: 'SVG' | 'PNG') {
    const file = page.waitForEvent('download');
    await action(page, 'Save as ' + format);
    const saved = await file;
    expect(saved.suggestedFilename()).toBe('visualization.' + format.toLowerCase());
    return readFile(await saved.path());
}

test('SVG and actions switch independently on a live worksheet, preserving hover, clicks and resizing', async ({ page }) => {
    await open(page);
    const view = sheet(page);
    await expect(view.locator('canvas')).toBeVisible();
    await expect(trigger(page)).toHaveCount(0);
    await page.evaluate(() => window.gw.setDisplay('useSvg', true));
    const svg = view.locator('svg');
    await expect(svg).toBeVisible();
    await expect(view.locator('canvas')).toHaveCount(0);
    await expect(trigger(page)).toHaveCount(0);
    await ready(page);
    // The body draws the paper and grid before the selectable bars.
    const marks = svg.locator('.mark-rect').nth(1).locator('path');
    await expect(marks).toHaveCount(2);
    await marks.first().hover();
    await expect(view.getByRole('tooltip')).toContainText('Region: East');
    const width = Number(await svg.getAttribute('width'));
    await page.setViewportSize({ width: 1450, height: 953 });
    await expect.poll(async () => Number(await svg.getAttribute('width'))).toBeGreaterThan(width);
    await page.evaluate(() => window.gw.setDisplay('showActions', true));
    await expect(trigger(page)).toBeVisible();
    await expect(svg).toHaveCount(1);
    await ready(page);
    expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ chartType: 'worksheet', surface: 'svg' });
    await page.evaluate(() => window.gw.setDisplay('useSvg', false));
    await expect(view.locator('canvas')).toBeVisible();
    await expect(svg).toHaveCount(0);
    await expect(trigger(page)).toBeVisible();
    await ready(page);
    expect(await page.evaluate(() => window.gw.host.exportChart())).toMatchObject({ chartType: 'worksheet', surface: 'canvas' });
    expect((await download(page, 'SVG')).toString()).toContain('<svg');
    await page.evaluate(() => window.gw.setDisplay('showActions', false));
    await expect(trigger(page)).toHaveCount(0);
    await expect(page.locator('.vega-embed')).toHaveCount(0);

    // Return to SVG to make sure the replacement view still has its event handlers.
    await page.evaluate(() => window.gw.setDisplay('useSvg', true));
    await expect(marks).toHaveCount(2);
    await ready(page);
    await marks.first().click();
    await expect.poll(() => page.evaluate(() => window.gw.selected())).toMatchObject({ Region: 'East' });
    await expect(page.getByText('View Data', { exact: true })).toBeVisible();
});

for (const renderer of ['svg', 'canvas']) {
    for (const { geom, encodings, label, expected } of [
        { geom: 'arc', encodings: { rows: [], columns: [], theta: ['Sales'], color: ['Region'] }, label: '47', expected: { Region: 'East' } },
        { geom: 'bar', encodings: { color: ['Category'] }, label: '38', expected: { Region: 'East', Category: 'A' } },
        { geom: 'text', encodings: { columns: ['Category'] }, label: '38', expected: { Region: 'East', Category: 'A' } },
    ]) {
        test(`${renderer} hits the ${geom} mark at the centre of its text`, async ({ page }) => {
            await open(page, { geom, ...encodings, text: ['Sales'], useSvg: true });
            const view = sheet(page);
            const svg = view.locator('svg');
            // Measure real lettering, then target the same pixels in either renderer.
            // Hovering the text element directly would require it to intercept the pointer.
            const centre = (text: string) => svg.getByText(text, { exact: true }).evaluate(node => {
                const frame = node.closest('svg')!.getBoundingClientRect();
                const rect = node.getBoundingClientRect();
                return { x: rect.left + rect.width / 2 - frame.left, y: rect.top + rect.height / 2 - frame.top };
            });
            const position = await centre(label);
            const heading = await centre('East');
            if (renderer === 'canvas') await page.evaluate(() => window.gw.setDisplay('useSvg', false));
            const surface = view.locator(renderer);
            await expect(surface).toBeVisible();
            await ready(page);
            await surface.hover({ position: heading });
            await expect(view.getByRole('tooltip')).toContainText('East');
            await surface.hover({ position });
            await expect(view.getByRole('tooltip')).toContainText('sum(Sales): ' + label);
            await surface.click({ position });
            await expect.poll(() => page.evaluate(() => window.gw.selected())).toEqual(expected);
            await expect(page.getByText('View Data', { exact: true })).toBeVisible();
        });
    }
}

test('SVG scroll changes the visible marks while both downloads include the whole sheet', async ({ page }) => {
    await open(page, { useSvg: true, showActions: true }, true);
    const view = sheet(page);
    const svg = view.locator('svg');
    await expect(svg).toContainText('Member 100');
    await expect(svg).not.toContainText('Member 179');
    await view.evaluate(node => { node.scrollTop = node.scrollHeight; });
    await expect(svg).toContainText('Member 179');
    await expect(svg).not.toContainText('Member 100');
    const image = (await download(page, 'SVG')).toString();
    expect(image).toContain('Member 100');
    expect(image).toContain('Member 179');
    const png = await download(page, 'PNG');
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.readUInt32BE(20)).toBeGreaterThan(Number(await svg.getAttribute('height')) * 2);
    await expect(view.locator('canvas')).toHaveCount(0);
});

test('actions expose the worksheet source and portable Vega, sharing only after confirmation', async ({ page }) => {
    await open(page, { showActions: true });
    // Keep the editor and its acknowledgement entirely in this page.
    await page.route('https://vega.github.io/**', route => route.abort());
    await page.evaluate(() => {
        window.open = (url) => {
            const state = document.body.dataset;
            state.editorUrl = String(url);
            const frame = document.createElement('iframe');
            frame.hidden = true;
            document.body.appendChild(frame);
            const target = frame.contentWindow!;
            target.postMessage = ((message: unknown, origin: string) => {
                state.delivery = JSON.stringify({ message, origin });
                window.dispatchEvent(new MessageEvent('message', { source: target, origin }));
            }) as Window['postMessage'];
            return target;
        };
    });
    const dialog = page.getByRole('dialog');
    await trigger(page).press('Enter');
    await expect(page.getByRole('menuitem')).toHaveText(['Save as SVG', 'Save as PNG', 'View Source', 'View Compiled Vega', 'Open in Vega Editor']);
    await page.getByRole('menuitem', { name: 'View Source' }).press('Enter');
    await expect(dialog).toBeVisible();
    expect(JSON.parse(await dialog.locator('pre').innerText())).toMatchObject({ kind: 'worksheet', mark: 'bar' });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await action(page, 'View Compiled Vega');
    const spec = JSON.parse(await dialog.locator('pre').innerText());
    expect(spec.$schema).toContain('/vega/');
    expect(spec.data.find((d: { name: string }) => d.name === 'body_rect').values).toHaveLength(2);
    expect(JSON.stringify(spec.data)).not.toMatch(/"selection"|"tooltip"/);
    await page.keyboard.press('Escape');
    await action(page, 'Open in Vega Editor');
    await expect(dialog).toContainText('vega.github.io');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(await page.evaluate(() => document.body.dataset.editorUrl)).toBeUndefined();
    await action(page, 'Open in Vega Editor');
    await dialog.getByRole('button', { name: 'Send chart and open' }).click();
    await expect.poll(() => page.evaluate(() => document.body.dataset.delivery)).toBeTruthy();
    const { editorUrl, delivery } = await page.evaluate(() => ({ ...document.body.dataset }));
    expect(editorUrl).toBe('https://vega.github.io/editor/');
    const sent = JSON.parse(delivery!);
    expect(sent).toMatchObject({ origin: 'https://vega.github.io', message: { mode: 'vega', renderer: 'canvas' } });
    expect(JSON.parse(sent.message.spec)).toEqual(spec);
});

test('a blocked editor window explains the failure and leaves the worksheet usable', async ({ page }) => {
    await open(page, { showActions: true, useSvg: true });
    await page.route('https://vega.github.io/**', route => route.abort());
    await page.evaluate(() => { window.open = () => null; });
    await action(page, 'Open in Vega Editor');
    await page.getByRole('button', { name: 'Send chart and open' }).click();
    await expect(page.getByRole('alert')).toContainText('pop-ups');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(sheet(page).locator('svg')).toBeVisible();
    await ready(page);
});

test('interactive SVG handles a cancelled drag without selecting labels or continuing to pan', async ({ page }) => {
    await open(page, { useSvg: true, interactiveScale: true });
    const svg = sheet(page).locator('svg.marks');
    await expect(svg).toBeVisible();
    expect(await svg.evaluate(node => {
        const style = getComputedStyle(node.parentElement!);
        return style.userSelect || style.getPropertyValue('-webkit-user-select');
    })).toBe('none');
    const bars = svg.locator('.mark-rect').nth(1).locator('path');
    await expect(bars).toHaveCount(2);
    const area = (await bars.first().boundingBox())!;
    const point = { clientX: area.x + area.width / 2, clientY: area.y + area.height / 2 };
    const paths = () => bars.evaluateAll(nodes => nodes.map(node => node.getAttribute('d')));
    const original = await paths();
    await svg.dispatchEvent('pointerdown', { ...point, button: 0 });
    await svg.dispatchEvent('pointermove', { ...point, clientX: point.clientX + 10 });
    await expect.poll(paths).not.toEqual(original);
    await svg.dispatchEvent('pointercancel', point);
    const stopped = await paths();
    await svg.dispatchEvent('pointermove', { ...point, clientX: point.clientX + 70 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await paths()).toEqual(stopped);
    await svg.dispatchEvent('dblclick', point);
    await expect.poll(paths).toEqual(original);
});

test('an unresponsive editor times out and a chart switch cancels a pending transfer', async ({ page }) => {
    await open(page, { showActions: true });
    await page.route('https://vega.github.io/**', route => route.abort());
    await page.clock.install();
    await page.evaluate(() => {
        window.open = () => {
            const frame = document.createElement('iframe');
            frame.hidden = true;
            document.body.appendChild(frame);
            const target = frame.contentWindow!;
            target.postMessage = () => {
                document.body.dataset.sent = String(Number(document.body.dataset.sent || 0) + 1);
            };
            return target;
        };
    });
    const send = async () => {
        await action(page, 'Open in Vega Editor');
        await page.getByRole('button', { name: 'Send chart and open' }).click();
    };
    await send();
    await page.clock.runFor(11000);
    await expect(page.getByRole('alert')).toContainText('did not respond');
    await expect(page.locator('body')).toHaveAttribute('data-sent', '40');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await send();
    await page.clock.runFor(500);
    // The popup and postMessage are still local stubs. Remove Playwright's network
    // interceptor before WebKit starts the next chart's blob-backed query worker.
    await page.unroute('https://vega.github.io/**');
    await page.evaluate(() => window.gw.host.openChart(1));
    await expect.poll(() => page.evaluate(() => window.gw.host.chartIndex())).toBe(1);
    await expect(trigger(page)).toBeVisible();
    const sent = await page.locator('body').getAttribute('data-sent');
    await page.clock.runFor(11000);
    await expect(page.locator('body')).toHaveAttribute('data-sent', sent!);
    await expect(page.getByRole('alert')).toHaveCount(0);
});
