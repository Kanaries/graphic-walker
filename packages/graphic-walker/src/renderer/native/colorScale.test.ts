import { darkTheme, lightTheme, withColorScale } from '../../../../worksheet-renderer/src/color';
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
