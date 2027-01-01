import { lightTheme } from '../../../../worksheet-renderer/src/color';
import { worksheetImageScene } from '../../../../worksheet-renderer/src/imageExport';
import { buildModel } from '../../../../worksheet-renderer/src/model';
import { scaleInsets } from '../../../../worksheet-renderer/src/layout';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { IViewField } from '../../interfaces';
import { createCountField } from '../../utils';
import { chart, dim, drawn, mea } from './testing';

const bin: IViewField = {
    ...dim('Bin'), semanticType: 'ordinal', computed: true,
    expression: { op: 'bin', as: 'Bin', num: 6, params: [{ type: 'field', value: 'Sales' }] },
};
const count = { ...createCountField(), name: 'Count' };
const sparse = [0, 2, 22, 23, 24, 59, 60];
const histogram = async (sales: (number | null)[], horizontal: boolean, aggregated = true, geom = 'bar') => {
    const shelves = { rows: [horizontal ? bin : count], columns: [horizontal ? count : bin], measures: [mea('Sales'), count], dimensions: [bin] };
    const { model, csv, sent, plan } = await drawn(chart(shelves, { geoms: [geom], defaultAggregated: aggregated }), sales.map(Sales => ({ Sales })));
    const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const bars = items.filter(item => item.kind === 'rect' && item.selection);
    const pane = model.panes[0];
    return {
        bars, pane, csv: csv[0], sent, plan,
        bounds: horizontal ? pane.yDomain : pane.xDomain,
        counts: horizontal ? pane.xDomain : pane.yDomain,
    };
};

describe.each([false, true])('histogram, transposed = %s', horizontal => {
    test('keeps empty intervals, both endpoints and the original selection', async () => {
        const { bars, bounds, counts, csv, sent } = await histogram(sparse, horizontal);
        expect(sent).toHaveLength(1);
        expect(bounds).toEqual([0, 60]);
        expect(counts).toEqual([0, 3]);
        expect(csv).toBe('Bin,sum(Count)\n0 – 10,2\n20 – 30,3\n50 – 60,2');
        expect(bars).toHaveLength(3);
        const [a, b, c] = bars.map(bar => horizontal ? -bar.y - bar.height! : bar.x);
        expect((c - b) / (b - a)).toBeCloseTo(1.5);
        for (const bar of bars) {
            expect(horizontal ? bar.height : bar.width).toBeCloseTo((b - a) / 2 - 1);
        }
        expect(bars[2].tooltip).toContain('Bin: 50 – 60');
        expect(bars[2].selection?.predicates).toEqual([{ field: 'Bin', value: [50, 60] }]);
    });

    test('keeps the missing group in records and exports without assigning it a numeric position or inflating the counts', async () => {
        const { bars, pane, bounds, counts, csv } = await histogram([null, null, 8, 9, null, 15, 7], horizontal);
        expect(bounds).toEqual([7, 15]);
        expect(counts).toEqual([0, 2]);
        expect(bars).toHaveLength(3);
        expect(pane.records).toHaveLength(4);
        expect(pane.records.filter(record => record.Bin == null)).toHaveLength(1);
        expect(csv.split('\n')).toContain(',3');
        expect(bars.every(bar => Array.isArray(bar.selection!.values.Bin))).toBe(true);
    });

    test.each(['ascending', 'descending'] as const)('sorts by count before limiting bins (%s)', async sort => {
        const sorted = { ...bin, sort };
        const shelves = { rows: [horizontal ? sorted : count], columns: [horizontal ? count : sorted], measures: [mea('Sales'), count], dimensions: [bin] };
        const { csv, sent, model } = await drawn(chart(shelves, { geoms: ['bar'], limit: 1 }), [20, 22, 23, 0, 59, 60].map(Sales => ({ Sales })));
        const expected = sort === 'ascending' ? [0, 10] : [20, 30];
        expect(sent[0].workflow.at(-1)).toMatchObject({ type: 'sort', sort, by: [horizontal ? '__ws_columnm0' : '__ws_rowm0'] });
        expect(sent[0].limit).toBe(1);
        expect(csv[0].split('\n')[1]).toBe(sort === 'ascending' ? '0 – 10,1' : '20 – 30,3');
        expect(model.panes[0].marks.map(m => m.record.Bin)).toEqual([expected]);
    });

    test('aggregating two dimensions preserves the distinct interval and number pairs', async () => {
        const qty = { ...dim('Qty'), semanticType: 'quantitative' as const };
        const shelves = { rows: [horizontal ? bin : qty], columns: [horizontal ? qty : bin], measures: [mea('Sales')], dimensions: [bin, qty] };
        const { model, sent } = await drawn(chart(shelves, { geoms: ['bar'] }), [0, 0, 60].map(Sales => ({ Sales, Qty: 5 })));
        expect(sent[0].workflow).toContainEqual({ type: 'view', query: [{ op: 'aggregate', groupBy: ['Bin', 'Qty'], measures: [] }] });
        expect(model.panes[0].marks.map(mark => mark.end)).toEqual([5, 5]);
    });

    test('raw records stack within their own interval', async () => {
        const { bars, pane, bounds, counts, csv, sent } = await histogram(sparse, horizontal, false);
        expect(sent[0].workflow).toContainEqual({ type: 'view', query: [{ op: 'raw', fields: ['Bin', count.fid] }] });
        expect(bounds).toEqual([0, 60]);
        expect(counts).toEqual([0, 3]);
        expect(bars).toHaveLength(sparse.length);
        expect(pane.marks.map(mark => mark.end)).toEqual([1, 2, 1, 2, 3, 1, 2]);
        expect(csv.split('\n')[0]).toBe('Bin,Count');
        expect(new Set(bars.map(bar => horizontal ? bar.y : bar.x)).size).toBe(3);
    });

    test.each([true, false])('Auto shares the bin edges between bars and points, aggregated = %s', async defaultAggregated => {
        const rating = { ...mea('Rating', 'mean'), semanticType: 'ordinal' as const };
        const cost = mea('Cost');
        const other = horizontal ? [rating, cost] : [cost, rating];
        const shelves = { rows: horizontal ? [bin] : other, columns: horizontal ? other : [bin], dimensions: [bin], measures: [mea('Sales'), cost, rating] };
        const { model, sent, csv } = await drawn(chart(shelves, { geoms: ['auto'], defaultAggregated }),
            sparse.map((Sales, i) => ({ Sales, Cost: i + 1, Rating: i + 1 })));
        expect(sent).toHaveLength(1);
        const n = defaultAggregated ? 3 : sparse.length;
        expect(csv[0].split('\n')).toHaveLength(n + 1);
        expect(csv[0]).toContain('50 – 60');
        expect(model.panes.map(p => horizontal ? p.yDomain : p.xDomain)).toEqual([[0, 60], [0, 60]]);
        const items = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter(i => i.selection);
        const bars = items.filter(i => i.kind === 'rect'), points = items.filter(i => i.kind === 'symbol');
        expect(bars).toHaveLength(n);
        expect(points).toHaveLength(n);
        const centers = bars.map(b => horizontal ? b.y + b.height! / 2 : b.x + b.width! / 2);
        points.forEach((p, i) => expect(horizontal ? p.y : p.x).toBeCloseTo(centers[i]));
        const [a, b, c] = [...new Set(centers)];
        expect((c - b) / (b - a)).toBeCloseTo(1.5);
        expect(horizontal ? bars[0].height : bars[0].width).toBeCloseTo(Math.abs(b - a) / 2 - 1);
    });

    test('automatic bars use negative bin boundaries and constant data still has a visible bar', async () => {
        const negative = await histogram(sparse.map(value => value - 80), horizontal, true, 'auto');
        expect(negative.bounds).toEqual([-80, -20]);
        const constant = await histogram([7, 7], horizontal);
        expect(constant.bounds[0]).toBeLessThan(7);
        expect(constant.bounds[1]).toBeGreaterThan(7);
        expect(constant.bars).toHaveLength(1);
        expect(constant.bars[0].width).toBeGreaterThan(0);
        expect(constant.bars[0].height).toBeGreaterThan(0);
        expect(constant.bars[0].selection?.values.Bin).toEqual([7, 7]);
    });
});

test('a header groups whole bins while color interpolates between their lower bounds', async () => {
    const shelves = { rows: [bin, dim('Product')], columns: [count], dimensions: [bin, dim('Product')], measures: [mea('Sales'), count], color: [bin] };
    const { model, plan } = await drawn(chart(shelves, { geoms: ['bar'] }), sparse.map(Sales => ({ Sales, Product: 'A' })));
    expect(plan.rows[0].facets[0].display).toBe('discrete');
    expect(plan.spec.instances[plan.spec.color!].display).toBe('continuous');
    expect(model.colorScale?.domain).toEqual([0, 50]);
    expect(model.rows.leaves.map(leaf => leaf.path[0].value)).toEqual([[0, 10], [20, 30], [50, 60]]);
});

test('a missing-only histogram retains its query result without inventing a zero bin', async () => {
    const { bars, pane, csv } = await histogram([null, null], false);
    expect(pane.records).toHaveLength(1);
    expect(bars).toHaveLength(0);
    expect(csv).toBe('Bin,sum(Count)\n,2');
});

describe.each([false, true])('bar intervals without a quantity, transposed = %s', horizontal => {
    test.each(['lone', 'category', 'time', 'both'])('uses both edges on %s axes', async mode => {
        const other = mode === 'lone' ? [] : mode === 'category' ? [dim('Cat')] : mode === 'both' ? [bin]
            : [{ ...dim('Date'), semanticType: 'temporal' as const }];
        const spec = chart({
            rows: horizontal ? [bin] : other, columns: horizontal ? other : [bin],
            dimensions: mode === 'both' ? [bin] : [bin, ...other], measures: [mea('Sales')],
        }, { geoms: ['bar'] });
        const { model } = await drawn(spec, [0, 22, 60].map((Sales, i) => ({ Sales, Cat: 'A', Date: Date.UTC(2026, 0, i + 1) })));
        const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
        const bars = items.filter(p => p.kind === 'rect' && p.selection);
        expect(bars).toHaveLength(3);
        const intervalWidth = (layout: typeof model.columns) => {
            const { start, end } = scaleInsets(layout.leaves[0]);
            return (layout.size - start - end) / 6 - 1;
        };
        for (const p of bars) {
            if (!horizontal || mode === 'both') expect(p.width).toBeCloseTo(intervalWidth(model.columns));
            if (horizontal || mode === 'both') expect(p.height).toBeCloseTo(intervalWidth(model.rows));
        }
        if (mode === 'time') {
            const lengths = bars.map(b => horizontal ? b.width! : b.height!).sort((a, b) => a - b);
            expect(lengths[0]).toBeCloseTo(1);
            expect(lengths[1] * 2).toBeCloseTo(lengths[2]);
        }
    });
});

describe.each([false, true])('bin thickness on Size, transposed = %s', horizontal => {
    test.each(['lone', 'category', 'automatic'])('sizes the band and leaves the other axis unchanged for %s bars', async mode => {
        const other = mode === 'lone' ? [] : [dim('Cat')];
        const weight = mea('Weight');
        const data = [0, 22, 60].map((Sales, i) => ({ Sales, Cat: 'A', Weight: i + 1 }));
        for (const range of [undefined, [2, 8], [900, 1000]]) {
            const spec = chart({
                rows: horizontal ? [bin] : other, columns: horizontal ? other : [bin],
                dimensions: [bin, ...other], measures: [mea('Sales'), weight], size: [weight],
            }, { geoms: [mode === 'automatic' ? 'auto' : 'bar'] },
            range ? { scale: { size: { rangeMin: range[0], rangeMax: range[1] } } } : {});
            const { model } = await drawn(spec, data);
            const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
            const bars = items.filter(p => p.kind === 'rect' && p.selection);
            expect(bars).toHaveLength(3);
            const axis = horizontal ? model.rows : model.columns;
            const { start, end } = scaleInsets(axis.leaves[0]);
            const width = (axis.size - start - end) / 6 - 1;
            const actual = bars.map(p => horizontal ? p.height! : p.width!).sort((a, b) => a - b);
            for (const [i, level] of [1 / 3, 2 / 3, 1].entries()) {
                expect(actual[i]).toBeCloseTo(range ? Math.min(width, range[0] + level * (range[1] - range[0])) : width * (.25 + .75 * level));
            }
            expect(new Set(bars.map(p => horizontal ? p.width : p.height)).size).toBe(1);
        }
    });
});

test.each([false, true])('Auto points at the edge of a fractional bin facet remain selectable and exportable, transposed = %s', async horizontal => {
    const region = dim('Region');
    const rating = { ...mea('Rating', 'mean'), semanticType: 'ordinal' as const };
    const facets = [region, rating];
    const c = chart({
        rows: horizontal ? [bin] : facets, columns: horizontal ? facets : [bin],
        dimensions: [bin, region], measures: [mea('Sales'), rating],
    }, { geoms: ['auto'], defaultAggregated: true });
    const { plan, results } = await drawn(c, ['A', 'B', 'C'].map((Region, i) => ({ Region, Sales: i * 30, Rating: i + 1 })));
    const stretched = { ...plan, spec: { ...plan.spec, stretch: 'both' as const } };
    // 462px leaves a 400px plot. Its third row starts at 2 * (400 / 3).
    for (const span of [461, 462, 463, 583, 637, 723]) {
        const model = buildModel(stretched, results, { width: horizontal ? span + 180 : 630, height: horizontal ? 480 : span });
        const screen = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
        for (const scene of [screen, worksheetImageScene(model, lightTheme), worksheetImageScene(model, lightTheme, false)]) {
            const points = scene.items.filter(item => item.kind === 'symbol' && item.selection);
            expect(points.map(item => item.selection!.values.Region).sort()).toEqual(['A', 'B', 'C']);
            expect(points.every(item => item.tooltip?.includes('Rating'))).toBe(true);
        }
    }
});
