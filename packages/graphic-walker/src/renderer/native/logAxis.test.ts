import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { chart, dim, drawn, mea } from './testing';

const cat = dim('Cat'), sales = mea('Sales');
const data = [
    { Cat: 'A', Sales: -10 }, { Cat: 'A', Sales: -20 }, { Cat: 'B', Sales: -8 }, { Cat: 'C', Sales: -9 },
    { Cat: 'A', Sales: -6 }, { Cat: 'B', Sales: -15 }, { Cat: 'C', Sales: -7 },
];

test.each(['row', 'column'] as const)('a negative log scale on %s preserves positions, hit data and exported totals', async shelf => {
    const vertical = shelf === 'row';
    const shelves = { dimensions: [cat], measures: [sales], rows: [vertical ? sales : cat], columns: [vertical ? cat : sales] };
    const { model, csv } = await drawn(chart(shelves, { geoms: ['point'] }, { scale: { [shelf]: { type: 'log' } } }), data);
    const scale = (vertical ? model.rows : model.columns).leaves[0].scale!;
    expect(scale.domain).toEqual([-36, -16]);
    expect(scale.ticks.length).toBeGreaterThan(1);
    expect(scale.ticks.every(t => t >= -36 && t <= -16)).toBe(true);
    expect(scale.labels).toEqual(scale.ticks.map(String));
    const { items, body } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const points = items.filter(p => p.kind === 'symbol' && p.selection).sort((a, b) => a.selection!.values.Cat.localeCompare(b.selection!.values.Cat));
    expect(points).toHaveLength(3);
    expect(points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    expect(points.every(p => p.x - 4 > body.x0 && p.x + 4 < body.x1 && p.y - 4 > body.y0 && p.y + 4 < body.y1)).toBe(true);
    const [a, b, c] = points.map(p => vertical ? -p.y : p.x);
    expect(c).toBeGreaterThan(a);
    expect((b - a) / (c - a)).toBeCloseTo(Math.log(36 / 23) / Math.log(36 / 16));
    points.forEach((p, i) => {
        expect(p.selection!.predicates).toEqual([{ field: 'Cat', value: 'ABC'[i] }]);
        expect(p.tooltip).toContain(`sum(Sales): ${[-36, -23, -16][i]}`);
    });
    expect(csv).toEqual(['Cat,sum(Sales)\nA,-36\nB,-23\nC,-16']);
});
