import { VegaliteMapper } from '../../lib/vl2gw';
import { chartToWorksheet } from './adapter';
import { dim, drawn, mea } from './testing';

const fields = [dim('Region'), dim('Cat'), mea('Sales'), mea('Cost')];
const observations = [
    { Cat: 'A', Sales: 10, Cost: 1 },
    { Cat: 'A', Sales: 20, Cost: 9 },
    { Cat: 'B', Sales: 8, Cost: 4 },
];
const pie = (encoding: object) => VegaliteMapper(
    { mark: 'arc', encoding: { color: { field: 'Cat', type: 'nominal' }, ...encoding } },
    fields, 'pie', 'Sales by category'
);

test('an imported radius aggregate is computed at the same grain as the angle', async () => {
    const chart = pie({
        theta: { field: 'Sales', type: 'quantitative', aggregate: 'sum' },
        radius: { field: 'Cost', type: 'quantitative', aggregate: 'mean' },
    });
    expect(chart.encodings.radius[0]).toMatchObject({ fid: 'Cost', analyticType: 'measure', aggName: 'mean' });
    expect(chartToWorksheet(chart).viewDimensions.map(f => f.fid)).toEqual(['Cat']);
    const { model, csv } = await drawn(chart, observations);
    expect(csv).toEqual(['Cat,sum(Sales),mean(Cost)\nA,30,5\nB,8,4']);
    expect(model.panes[0].marks.map(m => m.record.__ws_radius)).toEqual([5, 4]);
});

test('a radius aggregate alone enables aggregation while a plain radius keeps the raw rows', async () => {
    const radius = { field: 'Cost', type: 'quantitative' };
    const aggregated = pie({ radius: { ...radius, aggregate: 'sum' } });
    expect(aggregated.config.defaultAggregated).toBe(true);
    expect((await drawn(aggregated, observations)).model.panes[0].marks).toHaveLength(2);
    const raw = pie({ radius });
    expect(raw.config.defaultAggregated).toBe(false);
    expect((await drawn(raw, observations)).model.panes[0].marks).toHaveLength(3);
});

test('a non-aggregated radius with an aggregated angle stays a grouping field', () => {
    const chart = pie({
        theta: { field: 'Sales', type: 'quantitative', aggregate: 'sum' },
        radius: { field: 'Cost', type: 'quantitative' },
    });
    expect(chart.encodings.radius[0].analyticType).toBe('dimension');
});

const region = { field: 'Region', type: 'nominal' };
const theta = { field: 'Sales', type: 'quantitative', aggregate: 'sum' };
const spec = { mark: 'arc', encoding: { theta, color: { field: 'Cat', type: 'nominal' } } };

test.each([
    ['row', pie({ theta, row: region })],
    ['column', pie({ theta, column: region })],
    ['facet', pie({ theta, facet: region })],
    ['top-level field', VegaliteMapper({ facet: region, spec }, fields, 'pie', 'Sales')],
    ['top-level row', VegaliteMapper({ facet: { row: region }, spec }, fields, 'pie', 'Sales')],
    ['top-level column', VegaliteMapper({ facet: { column: region }, spec }, fields, 'pie', 'Sales')],
] as const)('preserves an explicit %s split in an imported pie', async (_, chart) => {
    expect(chart.layout.pieFacets).toBe(true);
    const data = observations.map((row, i) => ({ ...row, Region: i === 0 ? 'East' : 'West' }));
    const { plan, model, csv } = await drawn(chart, data);
    expect([...plan.tasks[0].groupBy].sort()).toEqual(['Cat', 'Region']);
    expect(model.columns.leaves.length * model.rows.leaves.length).toBe(2);
    const ends = model.panes.flatMap(p => p.marks.map(mark => mark.end));
    expect(ends).toHaveLength(3);
    expect(ends.filter(end => end === 1)).toHaveLength(2);
    expect(csv[0].split('\n').sort()).toEqual(['Region,Cat,sum(Sales)', 'East,A,10', 'West,A,20', 'West,B,8'].sort());
});

test.each(['x', 'y'])('a leftover %s channel does not opt a pie into faceting', async channel => {
    const chart = pie({ theta, [channel]: region });
    expect(chart.layout.pieFacets).not.toBe(true);
    expect((await drawn(chart, observations)).plan.tasks[0].groupBy).toEqual(['Cat']);
});
