import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { chart, dim, drawn, mea } from './testing';

const data = [{ Region: 'East', Sales: 1 }, { Region: 'West', Sales: 20 }];
const size = [mea('Sales')];

test.each(['point', 'circle', 'line', 'tick', 'auto'])('unpositioned %s paints small marks last and keeps query and CSV order', async geom => {
    for (const defaultAggregated of [true, false]) {
        const channels = { size, ...(geom === 'auto' && defaultAggregated ? { shape: [dim('Region')] } : { color: [dim('Region')] }) };
        const config = { geoms: [geom], defaultAggregated };
        const point = geom === 'point' || geom === 'circle' || geom === 'auto' && defaultAggregated;
        const rangeMax = point ? 2000 : 50;
        const { model, sent, csv, marks, plan } = await drawn(chart(channels, config, { scale: { size: { rangeMax } } }), data);
        if (geom === 'auto') expect(plan.spec.mark).toBe(defaultAggregated ? 'point' : 'tick');
        const items = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter(item => item.selection);
        expect(items.map(item => item.selection!.values.Region)).toEqual(['West', 'East']);
        expect(items[1].selection!.predicates).toContainEqual({ field: 'Region', value: 'East' });
        expect(items[1].tooltip).toContain('Region: East');
        if (plan.spec.mark === 'tick') expect(items[0].height).toBe(rangeMax);
        else expect(items[0].size).toBe(point ? rangeMax : rangeMax ** 2);
        const diameter = point ? Math.sqrt(rangeMax) : rangeMax;
        expect(model.rows.size).toBeGreaterThanOrEqual(diameter);
        if (plan.spec.mark !== 'tick') expect(model.columns.size).toBeGreaterThanOrEqual(diameter);
        expect(marks.map(row => row.Region)).toEqual(['East', 'West']);
        const original = await drawn(chart(channels, config), data);
        expect(sent).toEqual(original.sent);
        expect(csv).toEqual(original.csv);
        expect(csv[0].split('\n').slice(1)).toEqual(['East,1', 'West,20']);
    }
});

test.each([true, false])('Size by itself leaves room for the largest point, aggregated = %s', async defaultAggregated => {
    const { model, csv } = await drawn(chart({ size }, { geoms: ['point'], defaultAggregated }, { scale: { size: { rangeMax: 2000 } } }), data);
    const items = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }).items.filter(item => item.selection);
    expect(items[0].size).toBe(2000);
    expect(Math.min(model.rows.size, model.columns.size)).toBeGreaterThan(Math.sqrt(2000));
    expect(csv).toEqual([defaultAggregated ? 'sum(Sales)\n21' : 'Sales\n1\n20']);
});
