import { expect, test } from '@playwright/test';
import type { IFieldInfos } from '@kanaries/graphic-walker';

for (const aggregate of [false, true]) {
    test(`binned size and opacity retain interval labels, clicks and scale changes, aggregate = ${aggregate}`, async ({ page }) => {
        await page.goto('/tests/e2e/native-renderer.html?bin-visual');
        await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
        await page.evaluate(aggregate => window.gw.load([{
            name: 'Size by interval', renderer: 'native', geom: 'circle', useSvg: true, aggregate,
            rows: ['Cost'], columns: ['Category'], sizeFields: ['Bin'], opacity: ['Bin'],
        }]), aggregate);
        const view = page.getByTestId('worksheet-scroll');
        const svg = view.locator('svg');
        await expect(svg).toBeVisible();
        const requests = await page.evaluate(() => {
            const count = window.gw.queries().length;
            window.gw.setScales({
                size: (info: IFieldInfos) => {
                    document.body.dataset.size = JSON.stringify(info);
                    return { domain: [0, 100], range: [9, 361] };
                },
                opacity: { domain: [0, 100], range: [.2, .9] },
            });
            return count;
        });
        await expect.poll(() => page.evaluate(() => JSON.parse(document.body.dataset.size ?? 'null'))).toEqual({
            semanticType: 'ordinal', theme: 'light', values: [[0, 10], [10, 20], [70, 80], [90, 100], [10, 20], [70, 80], null],
        });
        const symbols = () => page.evaluate(async () => {
            const { data } = await window.gw.host.exportChart();
            const doc = new DOMParser().parseFromString(data, 'image/svg+xml');
            const marks = Array.from(doc.querySelectorAll('g.mark-symbol')).find(g => g.childElementCount === 6);
            return Array.from(marks?.querySelectorAll('path') ?? [], p => {
                const [x, y] = p.getAttribute('transform')!.slice('translate('.length).split(')')[0].split(',').map(Number);
                const radius = Number(p.getAttribute('d')?.match(/A([.\d]+),/)?.[1]);
                return { x, y, size: (radius * 2) ** 2, opacity: Number(p.getAttribute('opacity') ?? 1) };
            }).sort((a, b) => a.x - b.x);
        });
        await expect.poll(async () => (await symbols()).map(p => p.opacity))
            .toEqual([.2, .27, .69, .83, .27, .69].map(value => expect.closeTo(value, 10)));
        const exported = await symbols();
        [9, 44.2, 255.4, 325.8, 44.2, 255.4].forEach((value, i) => expect(exported[i].size).toBeCloseTo(value, 1));
        for (const label of ['0 – 10', '10 – 20', '70 – 80', '90 – 100']) await expect(svg.getByText(label, { exact: true })).toHaveCount(2);
        const { x, y } = exported[2];
        await svg.hover({ position: { x, y } });
        await expect(view.getByRole('tooltip')).toContainText('Bin: 70 – 80');
        await svg.click({ position: { x, y } });
        await expect.poll(() => page.evaluate(() => window.gw.selected())).toMatchObject({ Bin: [70, 80] });
        await page.evaluate(() => {
            window.gw.setScale({
                size: { domainMin: 0, domainMax: 100, rangeMin: 9, rangeMax: 361 },
                opacity: { domainMin: 0, domainMax: 100, rangeMin: .2, rangeMax: .9 },
            });
            window.gw.setScales();
        });
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        await expect.poll(symbols).toEqual(exported);
        expect(await page.evaluate(() => window.gw.queries().length)).toBe(requests);
    });
}

test('a category bar with an empty style bin remains visible, selectable and exported', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?bin-visual');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Cost by category', renderer: 'native', geom: 'bar', useSvg: true,
        rows: ['Cost'], columns: ['Category'], sizeFields: ['Bin'], opacity: ['Bin'],
    }]));
    const view = page.getByTestId('worksheet-scroll');
    const bar = view.locator('svg g.mark-rect path[opacity="0.96"]');
    await expect(bar).toHaveCount(1);
    expect((await bar.boundingBox())!.width).toBeCloseTo(5);
    await bar.hover();
    await expect(view.getByRole('tooltip')).toContainText('Category: G');
    await bar.click();
    await expect.poll(() => page.evaluate(() => window.gw.selected())).toMatchObject({ Category: 'G', Bin: null });
    const exported = await page.evaluate(async () => {
        const { data } = await window.gw.host.exportChart();
        const doc = new DOMParser().parseFromString(data, 'image/svg+xml');
        return doc.querySelectorAll('g.mark-rect path[opacity="0.96"]').length;
    });
    expect(exported).toBe(1);
});
