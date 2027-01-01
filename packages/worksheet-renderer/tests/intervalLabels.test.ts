import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileWorksheet, executePlan } from '../src/compiler';
import { textWidth } from '../src/layout';
import { buildModel, type Zoom } from '../src/model';
import { field, type WorksheetSpec } from '../src/types';
import type { Primitive } from '../src/scene';
import { fields, fullScene, model, near, reference } from './helpers';

const day = 86_400_000;
const instances: WorksheetSpec['instances'] = {
    ...fields(['segment'], { sum: ['value', 'sum'] }),
    amount: { id: 'amount', field: 'value', label: 'Amount', display: 'continuous' },
    date: { id: 'date', field: 'date', label: 'Date', display: 'continuous', scale: 'time' },
    due: { id: 'due', field: 'due', label: 'Due', display: 'continuous', scale: 'time' },
};
const pair: WorksheetSpec = {
    kind: 'worksheet', specVersion: 2, instances, mark: 'bar', columns: field('date'), rows: field('due'),
    text: 'sum', pane: { width: 360, height: 360 },
};

function labelBox(p: Primitive) {
    const width = textWidth(p.text!, 10);
    const left = p.align === 'left' ? p.x : p.align === 'right' ? p.x - width : p.x - width / 2;
    return { x: left, y: p.y - 10, width, height: 12 };
}
function overlaps(a: ReturnType<typeof labelBox>, b: Primitive) {
    return a.x < b.x + b.width! && a.x + a.width > b.x && a.y < b.y + b.height! && a.y + a.height > b.y;
}
function marks(items: Primitive[]) {
    return {
        bars: items.filter(p => p.kind === 'rect' && p.selection),
        labels: items.filter(p => p.kind === 'text' && p.layer === 'body'),
    };
}

function assertVisibleLabels(bars: Primitive[], labels: Primitive[]) {
    for (const p of labels) {
        const i = bars.findIndex(b => String(b.selection!.values.__ws_sum) === p.text);
        assert.ok(i >= 0);
        const a = labelBox(p), own = bars[i];
        assert.ok(a.x >= own.x && a.x + a.width <= own.x + own.width!);
        assert.ok(a.y >= own.y && a.y + a.height <= own.y + own.height!);
        assert.ok(!bars.slice(i + 1).some(b => overlaps(a, b)), 'a later bar covers label ' + p.text);
    }
}

test('overlapping date pairs label only the exposed part of their own rectangle', async () => {
    const data = [[0, 0], [100, 100], [60, 60], [80, 40], [40, 80]].map(([x, y], i) => ({ date: x * day, due: y * day, value: i + 1 }));
    const { bars, labels } = marks(fullScene(await model(pair, data)).items);
    assert.equal(bars.length, data.length);
    assert.deepEqual(labels.map(p => p.text).sort(), ['2', '3', '4', '5']);
    assertVisibleLabels(bars, labels);
});

test('a zoom that clips two date pairs to the same bounds labels only the foreground', async () => {
    const data = [0, 100, 60].map((v, i) => ({ date: v * day, due: v * day, value: i + 1 }));
    const plan = compileWorksheet(pair);
    const result = await executePlan(plan, reference(data));
    const plain = buildModel(plan, result);
    const zoom: Zoom = {
        [plain.columns.leaves[0].scale!.key!]: [20 * day, 50 * day],
        [plain.rows.leaves[0].scale!.key!]: [20 * day, 50 * day],
    };
    const { bars, labels } = marks(fullScene(buildModel(plan, result, undefined, undefined, zoom)).items);
    assert.equal(bars.length, 2);
    assert.deepEqual(labels.map(l => l.text), ['3']);
    assertVisibleLabels(bars, labels);
});

test('each bin keeps its own exposed labels on a paired date axis', async () => {
    const rows = [[0, 10], [30, 40]].flatMap((bin, j) => [0, 100, 70].map((t, i) => ({ bin, date: t * day, value: 3 * j + i + 1 })));
    for (const horizontal of [false, true]) {
        const spec: WorksheetSpec = {
            ...pair, instances: { ...instances, bin: { id: 'bin', field: 'bin', label: 'Bin', display: 'continuous', scale: 'bin' } },
            rows: field(horizontal ? 'bin' : 'date'), columns: field(horizontal ? 'date' : 'bin'),
        };
        const { bars, labels } = marks(fullScene(await model(spec, rows)).items);
        assert.equal(bars.length, 6);
        assert.deepEqual(labels.map(p => p.text).sort(), ['2', '3', '5', '6']);
        assertVisibleLabels(bars, labels);
    }
});

test('a blank foreground rectangle still covers the label beneath it', async () => {
    const data = [{ date: 0, due: 0, value: 1 }, { date: 100 * day, due: 100 * day, value: 2 }, { date: 99 * day, due: 99 * day, value: null }];
    const { bars, labels } = marks(fullScene(await model(pair, data)).items);
    assert.equal(bars.length, 3);
    assert.equal(labels.length, 0);
});

for (const horizontal of [false, true]) {
    test(`narrow sparse date stacks use the clear side of each period, horizontal = ${horizontal}`, async () => {
        for (const timeUnit of ['day', 'iso_week', 'month'] as const) for (const raw of [false, true]) for (const sign of [1, -1]) {
            const date = { ...instances.date, timeUnit };
            const measure = raw ? 'amount' : 'sum';
            const spec: WorksheetSpec = {
                ...pair, instances: { ...instances, date }, text: measure, color: raw ? undefined : 'segment',
                rows: field(horizontal ? 'date' : measure), columns: field(horizontal ? measure : 'date'),
            };
            const step = (timeUnit === 'day' ? 1 : 7) * day;
            const data = [0, 70, 71, 140].flatMap((i, j) => ['a', 'b'].map((segment, k) => ({
                date: timeUnit === 'month' ? Date.UTC(2024, i, 1) : Date.UTC(2024, 0, 1) + i * step,
                segment, value: sign * (100 + j * 2 + k),
            })));
            const { bars, labels } = marks(fullScene(await model(spec, data)).items);
            assert.equal(bars.length, data.length);
            assert.equal(labels.length, data.length);
            for (const p of labels) {
                const bar = bars.find(b => b.selection!.values[raw ? 'value' : '__ws_sum'] === Number(p.text!.replace('−', '-')));
                assert.ok(bar);
                assert.ok(horizontal ? near(p.x, bar.x + bar.width! / 2) : near(p.y - 4, bar.y + bar.height! / 2));
                assert.ok(!bars.some(b => overlaps(labelBox(p), b)), 'a date bar covers label ' + p.text);
            }
        }
    });
}

test('adjacent drilled periods without a free side do not gain overlapping labels', async () => {
    const data = Array.from({ length: 1200 }, (_, i) => ['a', 'b'].map(segment => ({ date: i * day, segment, value: 123 }))).flat();
    const spec: WorksheetSpec = {
        ...pair, instances: { ...instances, date: { ...instances.date, timeUnit: 'day' } },
        rows: field('sum'), color: 'segment',
    };
    const { bars, labels } = marks(fullScene(await model(spec, data)).items);
    assert.equal(bars.length, data.length);
    assert.equal(labels.length, 0);
});

test('a fully transparent date pair leaves the visible label and its hit target in front', async () => {
    const spec: WorksheetSpec = {
        ...pair, opacity: 'strength', scales: { opacity: { range: [0, 1] } },
        instances: { ...instances, ...fields([], { strength: ['strength', 'sum'] }) },
    };
    const data = [0, 100, 99].map((n, i) => ({ date: n * day, due: n * day, strength: i === 2 ? 0 : 1, value: i + 1 }));
    const { bars, labels } = marks(fullScene(await model(spec, data)).items);
    assert.equal(bars.length, 3);
    assert.equal(bars.find(b => b.selection!.values.__ws_sum === 3)!.opacity, 0);
    assert.deepEqual(labels.map(p => p.text), ['2']);
    assertVisibleLabels(bars, labels);
});

test('a zoomed calendar stack can label its exposed edge even when the centre is outside the range', async () => {
    const rows = [0, 72, 144].flatMap((month, i) => ['a', 'b'].map((segment, j) => ({
        date: Date.UTC(2024, month, 1), value: 100 + 2 * i + j, segment,
    })));
    for (const horizontal of [false, true]) {
        const spec: WorksheetSpec = {
            ...pair, color: 'segment', instances: { ...instances, date: { ...instances.date, timeUnit: 'month' } },
            rows: field(horizontal ? 'date' : 'sum'), columns: field(horizontal ? 'sum' : 'date'),
        };
        const plan = compileWorksheet(spec), result = await executePlan(plan, reference(rows));
        const axis = horizontal ? 'rows' : 'columns';
        const key = buildModel(plan, result)[axis].leaves[0].scale!.key!;
        for (const days of [20, 34]) {
            const zoom: Zoom = { [key]: [Date.UTC(2024, 0, 1 + days), Date.UTC(2036, 1, 1 - days)] };
            const { bars, labels } = marks(fullScene(buildModel(plan, result, undefined, undefined, zoom)).items);
            assert.equal(bars.length, days === 20 ? 6 : 2);
            assert.deepEqual(labels.map(p => p.text).sort(), bars.map(b => String(b.selection!.values.__ws_sum)).sort());
            for (const p of labels) assert.ok(!bars.some(b => overlaps(labelBox(p), b)));
        }
    }
});

test('thousands of nested date pairs retain every mark without labelling hidden strips', async () => {
    const data = Array.from({ length: 3000 }, (_, i) => ({ date: i * day, due: i * day, value: i }));
    const { bars, labels } = marks(fullScene(await model(pair, data)).items);
    assert.equal(bars.length, data.length);
    assert.equal(labels.length, 0);
});

for (const horizontal of [false, true]) {
    test(`zero category bars keep their label and hit target on the edge of fixed or zoomed axes, horizontal = ${horizontal}`, async () => {
        const axis = horizontal ? 'columns' : 'rows';
        const base: WorksheetSpec = {
            ...pair, columns: field(horizontal ? 'sum' : 'segment'), rows: field(horizontal ? 'segment' : 'sum'),
        };
        for (const sign of [1, -1]) {
            const rows = [0, 50, 100].map((value, i) => ({ segment: 'ABC'[i], value: sign * value }));
            const [min, max] = sign > 0 ? [0, 80] : [-80, 0];
            for (const limits of [{ min, max }, { min: max, max: min }, { max }, undefined]) {
                const plan = compileWorksheet(limits ? { ...base, scales: { [axis]: limits } } : base);
                const result = await executePlan(plan, reference(rows));
                const key = buildModel(plan, result)[axis].leaves[0].scale!.key!;
                const zoom: Zoom | undefined = limits ? undefined : { [key]: [min, max] };
                for (const number of [undefined, (n: number) => n.toFixed(2)]) {
                    const { bars, labels } = marks(fullScene(buildModel(plan, result, undefined, { number }, zoom)).items);
                    const zero = bars.find(b => b.selection!.values.segment === 'A');
                    const label = labels.find(p => p.text === (number ? '0.00' : '0'));
                    assert.ok(label, 'zero label ' + JSON.stringify({ sign, limits }));
                    assert.ok(zero, 'zero target ' + JSON.stringify({ sign, limits }));
                    assert.equal(horizontal ? zero.width : zero.height, .5);
                    assert.ok(horizontal ? near(label.y - 4, zero.y + zero.height! / 2) : near(label.x, zero.x + zero.width! / 2));
                }
            }
        }
    });
}

test('a transparent duplicate cannot claim a date/category, bin/date or bin/bin label or pointer', async () => {
    const fieldsById: WorksheetSpec['instances'] = {
        ...instances, ...fields(['group'], { strength: ['strength', 'sum'] }),
        bin: { id: 'bin', field: 'bin', label: 'Bin', display: 'continuous', scale: 'bin' },
        bucket: { id: 'bucket', field: 'bucket', label: 'Bucket', display: 'continuous', scale: 'bin' },
    };
    for (const [x, y] of [['date', 'group'], ['group', 'date'], ['bin', 'date'], ['bin', 'bucket']]) {
        const spec: WorksheetSpec = {
            ...pair, columns: field(x), rows: field(y), instances: fieldsById,
            detail: ['segment'], opacity: 'strength', scales: { opacity: { range: [0, 1] } },
        };
        const data = [1, 0].map((strength, i) => ({
            date: day, group: 'A', bin: [1, 2], bucket: [3, 4], segment: String(i), strength, value: 2 + i,
        }));
        const { bars, labels } = marks(fullScene(await model(spec, data)).items);
        assert.equal(bars.length, 2, x + '/' + y);
        assert.equal(bars[0].opacity, 0, x + '/' + y);
        assert.deepEqual(labels.map(p => p.text), ['2'], x + '/' + y);
    }
});

for (const horizontal of [true, false]) {
    test(`overlapping zero labels stay off the bar on the opposite side, horizontal = ${horizontal}`, async () => {
        for (const reverse of [false, true]) {
            const axis = horizontal ? 'columns' : 'rows';
            const spec: WorksheetSpec = {
                ...pair, stack: false, color: 'segment', instances: { ...instances, ...fields(['category']) },
                columns: field(horizontal ? 'sum' : 'category'), rows: field(horizontal ? 'category' : 'sum'),
                scales: { [axis]: reverse ? { min: 100, max: -100 } : { min: -100, max: 100 } },
            };
            const rows = [0, 0, reverse ? 50 : -50].map((value, i) => ({ value, category: 'X', segment: String(i) }));
            const { bars, labels } = marks(fullScene(await model(spec, rows)).items);
            assert.equal(bars.length, 3);
            assert.equal(labels.filter(p => p.text === '0').length, 1);
        }
    });
}
