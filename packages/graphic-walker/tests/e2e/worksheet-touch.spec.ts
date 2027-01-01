import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

test.use({ hasTouch: true, deviceScaleFactor: 2 });

test('alternating taps select the correct bars after switching from SVG to canvas', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?viewer');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Sales', renderer: 'native', geom: 'bar', rows: ['Region'], columns: ['Sales'], useSvg: true, interactiveScale: true,
    }]));
    const view = page.getByTestId('worksheet-scroll');
    const ready = () => expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
    const bars = view.locator('svg .mark-rect').nth(1).locator('path');
    await expect(bars).toHaveCount(2);
    await ready();
    const from = (await view.locator('svg').boundingBox())!;
    const positions = await bars.evaluateAll(bars => bars.map(bar => {
        const r = bar.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }));
    const selected = (name: string) => expect.poll(() => page.evaluate(() => window.gw.selected().Region)).toBe(name);
    await bars.first().tap();
    await selected('East');
    await page.evaluate(() => window.gw.setDisplay('useSvg', false));
    const canvas = view.locator('canvas');
    await expect(canvas).toBeVisible();
    await ready();
    const local = positions.map(p => ({ x: p.x - from.x, y: p.y - from.y }));
    for (const i of [1, 0, 1]) {
        await canvas.tap({ position: local[i] });
        await selected(i === 0 ? 'East' : 'West');
    }
    const highlight = () => canvas.evaluate(async (el: HTMLCanvasElement) => {
        await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
        return el.toDataURL();
    });
    const west = await highlight();
    // A small finger movement can still produce a click. A cancelled,
    // multi-touch or dragging gesture must not leave a stale pick behind.
    for (const gesture of ['drag', 'cancel', 'multi', 'jitter']) {
        await canvas.evaluate((el, { point, gesture }) => {
            const area = el.getBoundingClientRect();
            const contact = { clientX: area.left + point.x, clientY: area.top + point.y };
            const touch = (name: string, touches: typeof contact[]) => el.dispatchEvent(Object.assign(new Event(name, { bubbles: true }), {
                touches, changedTouches: [touches[0] ?? contact],
            }));
            touch('touchstart', [contact]);
            if (gesture === 'multi') touch('touchstart', [contact, { ...contact, clientX: contact.clientX + 20 }]);
            if (gesture === 'drag' || gesture === 'jitter') {
                touch('touchmove', [{ ...contact, clientX: contact.clientX + (gesture === 'drag' ? 10 : 1) }]);
            }
            touch(gesture === 'cancel' ? 'touchcancel' : 'touchend', []);
            el.dispatchEvent(new MouseEvent('click', { ...contact, bubbles: true }));
        }, { point: local[0], gesture });
        expect(await page.evaluate(() => window.gw.selected().Region)).toBe(gesture === 'jitter' ? 'East' : 'West');
        // The editor remembers the last click even if the worksheet clears its
        // own highlight, so check the actual canvas as well.
        expect((await highlight()) === west).toBe(gesture !== 'jitter');
    }
    await canvas.click({ position: local[1] });
    await selected('West');
});
