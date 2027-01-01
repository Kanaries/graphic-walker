import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type {} from './native-renderer.fixture';

test('object members with an integer and its spelling stay separate in the worksheet, selection and exports', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?nested-members');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Members', geom: 'bar', renderer: 'native', rows: ['Region'], columns: ['Sales'], useSvg: true,
    }]));
    const view = page.getByTestId('worksheet-scroll');
    const marks = view.locator('svg .mark-rect').nth(1).locator('path');
    await expect(marks).toHaveCount(2);
    const labels = ['{"id":1n}', '{"id":"1n"}'];
    const image = await page.evaluate(async () => {
        const { data } = await window.gw.host.exportChart();
        return new DOMParser().parseFromString(data, 'image/svg+xml').documentElement.textContent;
    });
    for (const label of labels) expect(image).toContain(label);
    const png = await page.evaluate(async () => {
        const { charts: [chart] } = await window.gw.host.exportResult('data-url');
        const image = new Image();
        image.src = chart.data;
        await image.decode();
        return [image.naturalWidth / chart.width, image.naturalHeight / chart.height];
    });
    expect(png).toEqual([2, 2]);
    const downloaded = page.waitForEvent('download');
    await page.locator('button').filter({ has: page.locator('svg path[d="M4 9.5h16M4 14.5h8M10 4.5v15"]') }).click();
    const csv = await readFile(await (await downloaded).path(), 'utf8');
    expect(csv).toContain('"{""id"":1n}",47');
    expect(csv).toContain('"{""id"":""1n""}",28');

    const positions = await marks.evaluateAll(nodes => nodes.map(node => {
        const frame = node.closest('svg')!.getBoundingClientRect();
        const rect = node.getBoundingClientRect();
        return { label: node.getAttribute('aria-label'), x: rect.x - frame.x + rect.width / 2, y: rect.y - frame.y + rect.height / 2 };
    }));
    for (const [i, label] of labels.entries()) {
        if (i === 1) await page.evaluate(() => window.gw.setDisplay('useSvg', false));
        const surface = view.locator(i === 0 ? 'svg' : 'canvas');
        await expect(surface).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.gw.host.status())).toBe('idle');
        const { x, y } = positions.find(p => p.label?.includes(label))!;
        await surface.hover({ position: { x, y } });
        await expect(view.getByRole('tooltip')).toContainText(label);
        await surface.click({ position: { x, y } });
        await expect.poll(() => page.evaluate(() => window.gw.selected().Region)).toEqual({ id: i === 0 ? BigInt(1) : '1n' });
        await page.getByText('Interpret Data', { exact: true }).click();
        await expect(page.getByRole('dialog')).toContainText(i === 0 ? 'BigInt(1)' : '1n');
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toBeHidden();
    }
});

test('an empty array and both literal spellings remain distinct on the axis and in downloaded data', async ({ page }) => {
    await page.goto('/tests/e2e/native-renderer.html?quoted-members');
    await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
    await page.evaluate(() => window.gw.load([{
        name: 'Quoted labels', geom: 'bar', renderer: 'native', rows: ['Region'], columns: ['Sales'], useSvg: true,
    }]));
    const svg = page.getByTestId('worksheet-scroll').locator('svg');
    await expect(svg.locator('.mark-rect').nth(1).locator('path')).toHaveCount(3);
    const labels = ['[]', JSON.stringify('[]'), JSON.stringify('"[]"')];
    const text = await svg.locator('text').allTextContents();
    expect(text).toEqual(expect.arrayContaining(labels));
    const downloaded = page.waitForEvent('download');
    await page.locator('button').filter({ has: page.locator('svg path[d="M4 9.5h16M4 14.5h8M10 4.5v15"]') }).click();
    const csv = await readFile(await (await downloaded).path(), 'utf8');
    const values = csv.trim().split(/\r?\n/).slice(1).map(row => row.slice(0, row.lastIndexOf(',')));
    expect(values.sort()).toEqual(labels.map(value => value === '[]' ? value : '"' + value.replace(/"/g, '""') + '"').sort());
});
