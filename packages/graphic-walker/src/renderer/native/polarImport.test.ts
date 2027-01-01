import { VegaliteMapper } from '../../lib/vl2gw';
import { normalize } from '../../models/normalize';
import { renderSpec } from '../../store/visualSpecStore';
import { chartToWorksheet } from './adapter';
import { dim, drawn, mea } from './testing';

const fields = [dim('Region'), dim('Cat'), dim('Year'), dim('Segment'), mea('Sales'), mea('Cost')];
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
    expect(chart.encodings[channel === 'x' ? 'columns' : 'rows'].map(f => f.fid)).toEqual(['Region']);
    expect((await drawn(chart, observations)).plan.tasks[0].groupBy).toEqual(['Cat']);
});

const year = { field: 'Year', type: 'nominal' };
const segment = { field: 'Segment', type: 'nominal' };
const mixed = { mark: { type: 'arc' }, encoding: { ...spec.encoding, x: segment, y: segment } };
const data = ['East', 'West'].flatMap(Region => ['2023', '2024'].flatMap(Year =>
    observations.map((row, i) => ({ ...row, Region, Year, Segment: i === 0 ? 'one' : 'two' }))));

test.each([
    ['row and column', { ...mixed, encoding: { ...mixed.encoding, row: year, column: region } }],
    ['top-level facets', { facet: { row: year, column: region }, spec: mixed }],
    ['outer field and inner column', { facet: year, spec: { ...mixed, encoding: { ...mixed.encoding, column: region } } }],
    ['outer column and inner row', { facet: { column: region }, spec: { ...mixed, encoding: { ...mixed.encoding, row: year } } }],
] as const)('only explicit splits define the pie totals for %s with x and y', async (_, vl) => {
    const c = VegaliteMapper(vl, fields, 'pie', 'Sales');
    expect(c.encodings.columns.map(f => f.fid)).toEqual(['Region']);
    expect(c.encodings.rows.map(f => f.fid)).toEqual(['Year']);
    const { plan, model, csv } = await drawn(c, data);
    expect([...plan.tasks[0].groupBy].sort()).toEqual(['Cat', 'Region', 'Year']);
    expect(model.columns.leaves).toHaveLength(2);
    expect(model.rows.leaves).toHaveLength(2);
    expect(csv[0]).not.toContain('Segment');
    const marks = model.panes.flatMap(pane => pane.marks);
    expect(marks).toHaveLength(8);
    const slices = marks.filter(mark => mark.record.Cat === 'A');
    expect(slices).toHaveLength(4);
    for (const mark of slices) expect(mark.end - mark.start).toBeCloseTo(30 / 38);
});

test('literal positions do not bind a virtual field on an imported faceted pie', async () => {
    const c = normalize({ ...spec, encoding: { ...spec.encoding, column: region, x: { value: 30 }, y: { value: 45 } } }, fields);
    expect(c.encodings.columns.map(f => f.fid)).toEqual(['Region']);
    expect(c.encodings.rows).toEqual([]);
    expect((await drawn(c, data)).marks).toHaveLength(4);
});

test('a position aggregate cannot aggregate raw pie slices or change the requested stack', async () => {
    const c = pie({ facet: region, theta: { field: 'Sales', type: 'quantitative' }, x: { ...theta, field: 'Cost', stack: null } });
    expect(c.config.defaultAggregated).toBe(false);
    expect(c.layout.stack).toBe('stack');
    expect((await drawn(c, data)).marks).toHaveLength(data.length);
});

test('a non-pie chart retains its position fields alongside the facets', () => {
    const c = VegaliteMapper({ mark: 'bar', encoding: { row: year, column: region, x: segment, y: theta } }, fields, 'bar', 'Sales');
    expect(c.encodings.columns.map(f => f.fid)).toEqual(['Region', 'Segment']);
    expect(c.encodings.rows.map(f => f.fid)).toEqual(['Year', 'Sales']);
    expect(c.layout.pieFacets).not.toBe(true);
});

test('deprecated pie specs use only resolved facet fields and keep the defaults of subsequent charts', async () => {
    const legacy = { geomType: ['arc'], color: ['Cat'], position: ['Segment', 'Year'], aggregate: true };
    const c = renderSpec({ ...legacy, facets: ['Region'], highFacets: ['Year'] }, fields, 'Sales', 'pie');
    expect(c.layout.pieFacets).toBe(true);
    expect(c.encodings.rows.map(f => f.fid)).toEqual(['Region', 'Year']);
    expect(c.encodings.columns).toEqual([]);
    expect([...(await drawn(c, data)).plan.tasks[0].groupBy].sort()).toEqual(['Cat', 'Region', 'Year']);
    const highOnly = renderSpec({ ...legacy, highFacets: ['Region'] }, fields, 'Sales', 'pie');
    expect(highOnly.layout.pieFacets).toBe(true);
    expect(highOnly.encodings.rows.map(f => f.fid)).toEqual(['Region']);
    const plain = renderSpec({ ...legacy, facets: ['unknown'] }, fields, 'Sales', 'pie');
    expect(plain.layout.pieFacets).not.toBe(true);
    expect(plain.encodings.columns.map(f => f.fid)).toEqual(['Segment']);
    expect((await drawn(plain, data)).plan.tasks[0].groupBy).toEqual(['Cat']);
});
