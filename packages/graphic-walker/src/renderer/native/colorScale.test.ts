import { darkTheme, lightTheme, withColorScale } from '../../../../worksheet-renderer/src/color';
import { worksheetImageGrid } from '../../../../worksheet-renderer/src/imageExport';
import { buildModel } from '../../../../worksheet-renderer/src/model';
import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { sceneToSVG } from '../../../../worksheet-renderer/src/vegaBackend';
import type { IChannelScales, IChart, IFieldInfos, IRow, IViewField } from '../../interfaces';
import { chartColorScale } from './colorScale';
import { calc, chart, dim, drawn, mea } from './testing';

const cat = dim('Cat'), region = dim('Region'), sales = mea('Sales'), cost = mea('Cost');
const data = [10, 20, 8, 9].map((Sales, i) => ({
    Cat: 'AABC'[i], Region: 'EWEW'[i], Sales, 'A.B': Sales, Cost: [1, 3, 5, 7][i], X: [0, 0, 1, 1][i], Y: [0, 0, 0, 1][i],
    Date: ['2024-01-01', '2024-01-01', '2024-02-01', '2024-04-01'][i],
}));
const bars = (field: IViewField, defaultAggregated = true) => chart({
    columns: [cat], rows: [sales], color: [field],
    dimensions: [cat, region, dim('X'), dim('Y'), ...(field.analyticType === 'dimension' ? [field] : [])],
    measures: [sales, cost, ...(field.analyticType === 'measure' ? [field] : [])],
}, { geoms: ['bar'], defaultAggregated, timezoneDisplayOffset: 0 });
async function draw(c: IChart, scale?: IChannelScales['color'], theme: IFieldInfos['theme'] = 'light', rows: IRow[] = data) {
    const { plan, results, csv, sent } = await drawn(c, rows);
    const model = buildModel(withColorScale(plan, results, chartColorScale(c, plan.spec, scale, theme)), results);
    const scene = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height }, { theme: theme === 'dark' ? darkTheme : lightTheme });
    const marks = scene.items.filter(item => item.selection).sort((a, b) => a.x - b.x);
    const legend = scene.items.filter(item => item.layer === 'legend' && item.kind === 'rect' && item.height === 10);
    return { csv, sent, model, scene, marks, colors: marks.map(m => m.fill), swatches: legend.map(m => m.fill) };
}

const dict = { 1: { name: 'Cool', color: '#02abce' }, 2: { name: 'Warm', color: '#ee1166' } };
const paint = (legacy: boolean): IViewField => ({
    ...dim('Paint'), computed: true, expression: { op: 'paint', as: 'Paint', params: [legacy
        ? { type: 'map', value: { dict, usedColor: [1, 2], x: 'X', y: 'Y', domainX: [0, 1], domainY: [0, 1], mapwidth: 2, map: 'Y2JkZAIA' } }
        : { type: 'newmap', value: { dict, usedColor: [1, 2], facets: [{
            dimensions: [{ fid: 'Cat', domain: { type: 'nominal', value: ['A', 'B', 'C'], width: 3 } }], map: 'Y2JkAgA=', usedColor: [1, 2],
        }] } }] },
});
test.each([true, false])('paint colors, picks and exports use the saved dictionary (legacy = %s)', async legacy => {
    const c = bars(paint(legacy));
    const { model, csv, marks, colors, swatches, scene, sent } = await draw(c, undefined, 'dark');
    expect(sent).toHaveLength(1);
    expect(colors).toEqual(['#ee1166', '#02abce', '#ee1166']);
    expect(model.colors).toEqual(['Cool', 'Warm']);
    expect(swatches).toEqual(['#02abce', '#ee1166']);
    expect(marks[1].selection!.predicates).toContainEqual({ field: 'Paint', value: 'Cool' });
    expect(marks[1].tooltip).toContain('Paint: Cool');
    expect(csv[0]).toContain('B,Cool,8');
    const svg = await sceneToSVG(scene);
    for (const { name, color } of Object.values(dict)) {
        expect(svg).toContain('>' + name + '<');
        expect(svg.split(color).length - 1).toBeGreaterThanOrEqual(2);
    }
    const override = await draw(c, { domain: ['Warm', 'Cool'], range: ['red', 'blue'] });
    expect(override.swatches).toEqual(['red', 'blue']);
    expect(override.colors).toEqual(['red', 'blue', 'red']);
    expect(override.csv).toEqual(csv);
});

test('the fixed domain controls the legend order, unused keys and recycled colors', async () => {
    const config = { domain: ['Z', 'B', 'A', 'C'], range: ['red', 'blue', 'green'] };
    const { colors, swatches, model } = await draw(bars(cat), config);
    expect(model.colors).toEqual(config.domain);
    expect(colors).toEqual(['green', 'blue', 'red']);
    expect(swatches).toEqual(['red', 'blue', 'green', 'red']);
    expect((await draw(bars(cat), { domain: ['C', 'A'], range: ['red', 'blue'] })).colors).toEqual(['blue', 'transparent', 'red']);
});

test.each([true, false])('the callback reads actual returned values, including duplicate and escaped names (aggregated = %s)', async aggregate => {
    const field = { ...mea('A.B'), name: 'Display label' };
    const callback = jest.fn((info: IFieldInfos) => ({ domain: [0, 40] as [number, number], range: ['#000000', '#ffffff'] }));
    const { model, marks } = await draw(bars(field, aggregate), callback, 'dark');
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith({ semanticType: 'quantitative', theme: 'dark', values: aggregate ? [30, 8, 9] : [10, 20, 8, 9] });
    expect(model.colorScale!.domain).toEqual([0, 40]);
    expect(marks.every(m => m.fill!.startsWith('rgb('))).toBe(true);
    expect(marks[0].tooltip).toContain('Display label');
});

test('callback values follow the query limit, exclude ranking queries and use the computed aggregate alias', async () => {
    const ratio = calc('ratio', 'Margin', 'sum(Sales) / sum(Cost)', 'aggregate');
    const c = bars(ratio);
    c.encodings.columns = [{ ...cat, sort: 'descending' }];
    c.config.limit = 2;
    const callback = jest.fn(() => ({ scheme: 'viridis' as const }));
    const { sent, colors } = await draw(c, callback);
    expect(sent).toHaveLength(2);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith({ semanticType: 'quantitative', theme: 'light', values: [30 / 4, 9 / 7] });
    expect(colors).toEqual(['rgb(253, 231, 37)', 'rgb(68, 1, 84)']);
});

test('raw callback inputs preserve nulls and duplicate rows, and hidden colors do not invoke it', async () => {
    const callback = jest.fn(() => ({ scheme: 'category10' as const }));
    const c = bars(region, false);
    const { colors } = await draw(c, callback, 'light', [...data, { ...data[0], Region: null }]);
    expect(callback).toHaveBeenCalledWith({ semanticType: 'nominal', theme: 'light', values: ['E', 'W', 'E', 'W', null] });
    expect(new Set(colors).size).toBe(3);
    c.encodings.color = [];
    await draw(c, callback);
    expect(callback).toHaveBeenCalledTimes(1);
});

test('the date callback sees stored values and the custom domain drives both the gradient and labels', async () => {
    const date = { ...dim('Date'), semanticType: 'temporal' as const, offset: 0 };
    const callback = jest.fn(() => ({ domain: ['2024-01-01', '2024-05-01'], range: ['red', 'blue'] }));
    const { model, colors, swatches } = await draw(bars(date), callback);
    expect(callback).toHaveBeenCalledWith({ semanticType: 'temporal', theme: 'light', values: ['2024-01-01', '2024-02-01', '2024-04-01'] });
    expect(model.legends[0].entries.map(e => e.label)).toEqual(['Jan 1, 2024', 'May 1, 2024']);
    expect(colors).toEqual(['rgb(255, 0, 0)', 'rgb(255, 0, 74)', 'rgb(187, 0, 201)']);
    expect(new Set(swatches).size).toBeGreaterThan(30);
});

test('ranges use Vega color interpolation and color schemes honor their extents', async () => {
    const gradient = await draw(bars(cost), { domain: [7, 4], range: ['red', 'blue'] });
    expect(gradient.model.colorScale!.domain).toEqual([7, 4]);
    expect(gradient.colors).toEqual(['rgb(0, 0, 255)', 'rgb(212, 0, 178)', 'rgb(255, 0, 0)']);
    const discrete = await draw(bars(cat), { scheme: { name: 'blues', extent: [.3, .8] } });
    expect(discrete.colors).toEqual(['rgb(110, 174, 213)', 'rgb(80, 155, 203)', 'rgb(54, 133, 191)']);
    expect(discrete.swatches).toEqual(discrete.colors);
});

test.each([true, false])('bin starts drive the gradient, retaining the original bin in the result (aggregate = %s)', async aggregate => {
    const bin: IViewField = { ...dim('Bin'), semanticType: 'ordinal', computed: true,
        expression: { op: 'bin', as: 'Bin', num: 6, params: [{ type: 'field', value: 'Sales' }] } };
    const c = bars(bin, aggregate);
    const scale = { domain: [0, 60] as [number, number], range: ['red', 'blue'] };
    const fixed = await draw(c, scale);
    const callback = jest.fn(() => scale);
    const dynamic = await draw(c, callback);
    expect(callback).toHaveBeenCalledWith({ semanticType: 'quantitative', theme: 'light', values: [10, 18, 8, 8] });
    expect(dynamic.model.colorScale?.domain).toEqual([0, 60]);
    expect(dynamic.colors).toEqual(fixed.colors);
    expect(fixed.colors.every(c => c?.startsWith('rgb('))).toBe(true);
    expect(new Set(fixed.colors).size).toBe(3);
    expect(fixed.csv[0]).toContain('8 – 10');
    expect(fixed.marks.at(-1)!.selection?.predicates).toContainEqual({ field: 'Bin', value: [8, 10] });
    expect(fixed.marks.at(-1)!.tooltip).toContain('Bin: 8 – 10');
    const scheme = await draw(c, { scheme: 'blues' });
    expect(scheme.model.colorScale?.domain).toEqual([8, 18]);
    expect(scheme.colors.filter(c => c === 'rgb(207, 225, 242)')).toHaveLength(2);
    expect(scheme.colors).toContain('rgb(10, 74, 144)');
});

test('temporal color ranges honor explicit dates for each color in either direction', async () => {
    const c = bars({ ...dim('Date'), semanticType: 'temporal', offset: 0 });
    const domain = ['2024-01-01', '2024-02-01', '2024-04-01'];
    const range = ['red', 'white', 'blue'];
    const ascending = await draw(c, { domain, range });
    expect(ascending.colors).toEqual(['rgb(255, 0, 0)', 'rgb(255, 255, 255)', 'rgb(0, 0, 255)']);
    const descending = await draw(c, () => ({ domain: [...domain].reverse(), range }));
    expect(descending.colors).toEqual([...ascending.colors].reverse());
    // The legacy time scale uses two colors for a two-date or implicit domain.
    const twoStops = await draw(c, { range: range.slice(0, 2) });
    expect((await draw(c, { range })).colors).toEqual(twoStops.colors);
    expect((await draw(c, { domain: [domain[0], domain[2]], range })).colors).toEqual(twoStops.colors);
});

test('date legends sample the same narrow interpolation stops as their marks and exports', async () => {
    const c = bars({ ...dim('Date'), semanticType: 'temporal', offset: 0 });
    const dates = ['2024-01-01', '2024-01-02', '2026-01-01'];
    const rows = dates.map((Date, i) => ({ Cat: 'ABC'[i], Sales: i + 1, Date }));
    const range = ['red', 'white', 'blue'];
    for (const reverse of [false, true]) {
        const domain = reverse ? [...dates].reverse() : dates;
        const result = await draw(c, () => ({ domain, range }), 'dark', rows);
        const white = 'rgb(255, 255, 255)';
        expect(result.colors[1]).toBe(white);
        expect(result.swatches).toContain(white);
        const slot = result.swatches.indexOf(white);
        expect(Math.min(slot, result.swatches.length - 1 - slot)).toBe(0);
        expect(slot === 0).toBe(!reverse);
        expect((await sceneToSVG(result.scene)).split(`fill="${white}"`).length - 1).toBeGreaterThanOrEqual(2);
        // The temporal interpolator already respects the true time intervals.
        // Applying the numeric stop transform as well would shift the mark.
        expect(result.model.colorScale?.stops).toBeUndefined();
        expect(result.sent).toHaveLength(1);
    }
    for (const domain of [[dates[0], 'bad date', dates[2]], [dates[0], dates[2], dates[1]], [dates[0], dates[2]]]) {
        const fallback = await draw(c, { domain, range }, 'light', rows);
        const ordinary = await draw(c, { domain: [domain[0], domain[domain.length - 1]], range: range.slice(0, 2) }, 'light', rows);
        expect(fallback.swatches).toHaveLength(40);
        expect(fallback.swatches).toEqual(ordinary.swatches);
        expect(fallback.colors).toEqual(ordinary.colors);
    }
});

test.each([
    ['navy', 'black', 'white'],
    ['rgb(0 0 128)', 'rgb(0 0 0 / 1)', 'rgb(255 255 255)'],
])('text inside bars contrasts with CSS colors such as %s', async (...range) => {
    const c = bars(cat);
    c.encodings.text = [sales];
    const { scene } = await draw(c, { range });
    const labels = scene.items.filter(p => p.layer === 'body' && p.kind === 'text').sort((a, b) => a.x - b.x);
    expect(labels.map(p => p.fill)).toEqual(['#ffffff', '#ffffff', '#1f2937']);
});

test('two brushes with the same name make one legend swatch using the first brush', async () => {
    const field = paint(false);
    const map = field.expression!.params[0];
    if (map.type !== 'newmap') throw new Error('Missing paint map');
    map.value.dict = { ...dict, 2: { name: 'Cool', color: '#ee1166' } };
    const { colors, swatches, model } = await draw(bars(field));
    expect(colors).toEqual(['#02abce', '#02abce', '#02abce']);
    expect(swatches).toEqual(['#02abce']);
    expect(model.colors).toEqual(['Cool']);
});

test('numeric color ramps honor an off-center domain in either direction', async () => {
    const rows = [-10, -5, 0, 45, 50, 100].map((Cost, i) => ({ Cost, Sales: 10, Cat: 'c' + i }));
    const range = ['#011029', '#673399', '#ccd666'];
    // JavaScript hosts can also supply a numeric array longer than a pair.
    const domain = [-10, 0, 100] as unknown as [number, number];
    const { colors, model, scene } = await draw(bars(cost), { domain, range }, 'light', rows);
    expect(model.colorScale?.stops).toEqual([0]);
    expect(colors).toEqual(['rgb(1, 16, 41)', 'rgb(36, 39, 100)', 'rgb(103, 51, 153)', 'rgb(221, 84, 102)', 'rgb(225, 95, 96)', 'rgb(204, 214, 102)']);
    expect(await sceneToSVG(scene)).toContain('rgb(103, 51, 153)');
    const descending = await draw(bars(cost), () => ({ domain: ['100', '0', '-10'], range: [...range].reverse() }), 'light', rows);
    expect(descending.colors).toEqual(colors);
    const scheme = await draw(bars(cost), { domain, scheme: 'viridis' }, 'light', rows);
    expect(scheme.colors[2]).toBe('rgb(33, 145, 141)');
    const multiple = await draw(bars(cost), { domain: ['-10', '-5', '0', '100'], scheme: 'viridis' }, 'light', rows);
    expect(multiple.colors).toEqual(['rgb(65, 68, 135)', 'rgb(42, 120, 142)', 'rgb(34, 168, 132)', 'rgb(63, 188, 115)', 'rgb(68, 190, 113)', 'rgb(122, 209, 81)']);
});

test.each([[100, 0], [100, 1], [-1, -10], [-10, -1]])('the theme ramp follows explicit domain [%i, %i] without reversing negative measures', async (a, b) => {
    const rows = [a, b].map((Cost, i) => ({ Cost, Sales: 10, Cat: 'c' + i }));
    const { colors } = await draw(bars(cost), { domain: [a, b] }, 'light', rows);
    expect(colors).toEqual(['rgb(205,222,242)', 'rgb(28,74,150)']);
});

function facetedBars(field: IViewField) {
    const c = bars(field);
    c.encodings.columns = [region, cat];
    c.layout.resolve = { ...c.layout.resolve, color: true };
    return c;
}

test('a host sees all values once and its continuous scheme is sampled for each ordinal facet', async () => {
    const rows = [...'ABCDKLM'].map((Cat, i) => ({ Cat, Sales: 10, Region: i < 4 ? 'East' : 'West' }));
    const callback = jest.fn(() => ({ scheme: 'blues' as const }));
    const { model, colors, swatches } = await draw(facetedBars(cat), callback, 'dark', rows);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith({ semanticType: 'nominal', theme: 'dark', values: rows.map(row => row.Cat) });
    expect(model.legends.map(b => b.facets)).toEqual([['Region = East'], ['Region = West']]);
    expect(colors).toEqual([
        'rgb(168, 206, 229)', 'rgb(116, 178, 215)', 'rgb(69, 146, 198)', 'rgb(32, 111, 178)',
        'rgb(156, 200, 226)', 'rgb(91, 163, 207)', 'rgb(41, 120, 184)',
    ]);
    expect(swatches).toEqual(colors);
});

test('independent legends preserve brush assignments and an explicit host palette, including unused keys', async () => {
    const c = facetedBars(paint(false));
    const { model, marks, swatches, colors, scene } = await draw(c);
    expect(model.legends.map(b => b.entries.map(e => e.label))).toEqual([['Cool', 'Warm'], ['Cool', 'Warm']]);
    expect(swatches).toEqual(['#02abce', '#ee1166', '#02abce', '#ee1166']);
    expect(colors).toEqual(['#ee1166', '#02abce', '#ee1166', '#ee1166']);
    expect(marks[1].selection!.predicates).toContainEqual({ field: 'Paint', value: 'Cool' });
    const svg = await sceneToSVG(scene);
    for (const key of ['Cool', 'Warm']) expect(svg.split('>' + key + '</text>')).toHaveLength(3);
    const override = await draw(c, { domain: ['Warm', 'Cool', 'Missing'], range: ['red', 'blue', 'green'] });
    expect(override.swatches).toEqual(['red', 'blue', 'green', 'red', 'blue', 'green']);
    expect(override.colors).toEqual(['red', 'blue', 'red', 'red']);
});

test('independent date ramps preserve narrow stops in each facet and the combined image', async () => {
    const c = facetedBars({ ...dim('Date'), semanticType: 'temporal', offset: 0 });
    const domain = ['2024-01-01', '2024-01-02', '2026-01-01'];
    c.encodings.rows = [sales, cost];
    const rows = ['East', 'West'].flatMap(Region => domain.map((Date, i) => ({ Region, Cat: 'ABC'[i], Sales: i + 2, Cost: i + 1, Date })));
    const { plan, results } = await drawn(c, rows);
    const color = chartColorScale(c, plan.spec, { domain, range: ['red', '#12ef53', 'blue'] }, 'dark');
    const model = buildModel(withColorScale(plan, results, color), results);
    expect(model.legends).toHaveLength(4);
    const grid = await worksheetImageGrid(model, results, darkTheme, 'svg');
    expect(grid.charts).toHaveLength(2);
    const green = (data: string) => data.split('fill="rgb(18, 239, 83)"').length - 1;
    // Two regions per measure, one green bar and one green legend entry per region.
    expect(grid.charts.map(cell => green(cell.data))).toEqual([4, 4]);
    expect(green(grid.combinedData)).toBe(8);
});

test('facet ramps retain the same explicit numeric stops as the marks', async () => {
    const rows = [-10, 0, 0, 100].map((Cost, i) => ({ Cost, Sales: 10, Cat: 'c' + i, Region: i < 2 ? 'East' : 'West' }));
    const range = ['#011029', '#673399', '#ccd666'];
    const { model, colors } = await draw(facetedBars(cost), () => ({ domain: ['-10', '0', '100'], range }), 'dark', rows);
    expect(model.legends.map(b => b.colorScale?.domain)).toEqual([[-10, 100], [-10, 100]]);
    expect(model.legends.map(b => b.colorScale?.stops)).toEqual([[0], [0]]);
    expect(colors).toEqual(['rgb(1, 16, 41)', 'rgb(103, 51, 153)', 'rgb(103, 51, 153)', 'rgb(204, 214, 102)']);
});

test.each([true, false])('Vega nominal domains use lexical order without reordering the axis (independent = %s)', async independent => {
    const c = facetedBars(cat);
    c.config.geoms = ['point'];
    c.encodings.size = c.encodings.shape = c.encodings.opacity = [cat];
    c.layout.resolve = { ...c.layout.resolve, color: independent, size: independent, shape: independent, opacity: independent };
    const rows = ['group-10', 'group-2', 'group-11', 'group-4'].map((Cat, i) => ({ Cat, Sales: 5, Region: i < 2 ? 'East' : 'West' }));
    const { model, marks } = await draw(c, { range: ['red', 'blue', 'green', 'orange'] }, 'light', rows);
    const expected = independent ? [['group-10', 'group-2'], ['group-11', 'group-4']] : [['group-10', 'group-11', 'group-2', 'group-4']];
    expect(model.legends).toHaveLength(expected.length * 4);
    model.legends.forEach((block, i) => expect(block.entries.map(e => e.label)).toEqual(expected[i % expected.length]));
    expect(marks.map(p => p.selection!.values.Cat)).toEqual(['group-2', 'group-10', 'group-4', 'group-11']);
    expect(marks.map(p => p.stroke)).toEqual(independent ? ['blue', 'red', 'blue', 'red'] : ['green', 'red', 'orange', 'blue']);
});

test.each([false, true])('signed stacks follow Vega category order on screen (horizontal = %s)', async horizontal => {
    const c = facetedBars(dim('Group'));
    if (horizontal) [c.encodings.columns, c.encodings.rows] = [c.encodings.rows, c.encodings.columns];
    const groups = ['group-2', 'group-10', 'group-11'];
    const rows = ['East', 'West'].flatMap(Region => groups.flatMap((Group, i) => [
        { Region, Group, Cat: 'positive', Sales: i + 1 },
        { Region, Group, Cat: 'negative', Sales: -(i + 1) },
    ])).filter(row => row.Region === 'East' || row.Group !== 'group-10');
    const { model, marks } = await draw(c, undefined, 'light', rows);
    const legends = model.legends.map(b => b.entries.map(e => e.label));
    expect(legends).toEqual([['group-10', 'group-11', 'group-2'], ['group-11', 'group-2']]);
    const screen = (items: typeof marks, region: string, cat: string) => items
        .filter(p => p.selection!.values.Region === region && p.selection!.values.Cat === cat)
        .sort((a, b) => horizontal ? a.x - b.x : a.y - b.y);
    for (const [i, region] of ['East', 'West'].entries()) {
        expect(screen(marks, region, 'positive').map(p => p.selection!.values.Group)).toEqual(legends[i]);
        expect(screen(marks, region, 'negative').map(p => p.selection!.values.Group)).toEqual([...legends[i]].reverse());
    }
    // Vega sorts the stack by source values even with an explicit palette and a descending axis.
    c.layout.scale = { [horizontal ? 'column' : 'row']: { domainMin: 10, domainMax: -10 } };
    const domain = ['group-11', 'group-2', 'group-10'];
    const reversed = await draw(c, { domain, range: ['red', 'green', 'blue'] }, 'light', rows);
    expect(reversed.model.colors).toEqual(domain);
    expect(screen(reversed.marks, 'East', 'positive').map(p => [p.selection!.values.Group, p.fill])).toEqual([
        ['group-2', 'green'], ['group-11', 'red'], ['group-10', 'blue'],
    ]);
});
