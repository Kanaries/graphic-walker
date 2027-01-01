import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

for (const surface of ['svg', 'canvas']) {
    test(`Vega tooltips keep nested BigInts separate from text on ${surface}`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', msg => {
            if (msg.type() === 'error' && /BigInt/i.test(msg.text())) errors.push(msg.text());
        });
        await page.goto('/tests/e2e/native-renderer.html?nested-members');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        // Exercise both embed paths: a single view and a repeated measure.
        await page.evaluate(repeat => window.gw.load([{
            name: 'Orders', geom: 'bar', renderer: 'vega-lite', useSvg: true, rows: ['Region'], columns: repeat ? ['Sales', 'Cost'] : ['Sales'],
        }]), surface === 'canvas');
        const chart = page.locator('.vega-embed').first();
        const bars = chart.locator('svg .mark-rect.role-mark path');
        await expect(bars).toHaveCount(2);
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const positions = await bars.evaluateAll(paths => paths.map(path => {
            const origin = path.closest('svg')!.getBoundingClientRect();
            const rect = path.getBoundingClientRect();
            return { x: rect.x - origin.x + rect.width / 2, y: rect.y - origin.y + rect.height / 2 };
        }));
        if (surface === 'canvas') await page.evaluate(() => window.gw.setDisplay('useSvg', false));
        const view = chart.locator(surface);
        await expect(view).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        for (const [index, id] of [BigInt(1), '1n'].entries()) {
            const position = positions[index];
            await view.hover({ position });
            await expect(page.locator('#vg-tooltip-element.visible')).toContainText(index ? '{"id":"1n"}' : '{"id":"BigInt(1)"}');
            const start = await page.evaluate(() => window.gw.queries().length);
            await view.click({ position });
            await page.getByText('Interpret Data', { exact: true }).click();
            await expect(page.getByRole('dialog')).toBeVisible();
            expect(await page.evaluate(() => window.gw.selected().Region)).toEqual({ id });
            await expect.poll(() => page.evaluate(start => window.gw.queries().slice(start).flatMap(q =>
                q.workflow.flatMap(step => step.type === 'filter' ? step.filters.flatMap(f =>
                    f.fid === 'Region' && f.rule.type === 'one of' ? f.rule.value : []) : [])
            ), start)).toContainEqual({ id });
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog')).toBeHidden();
        }
        expect(errors).toEqual([]);
    });
}
