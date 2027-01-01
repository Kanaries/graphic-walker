import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { IDataQueryPayload, IViewField } from '../interfaces';
import { emptyEncodings, emptyVisualConfig, emptyVisualLayout } from '../utils/save';
import type { NativeRendererProps } from './nativeTypes';
import SpecRenderer from './specRenderer';

// Stop at each renderer's boundary. The production routing, dataset projection,
// theme resolution and callback adapter are all used by the preview.
const mockSheet = jest.fn((_props: NativeRendererProps) => null);
const mockComputation = jest.fn(async (_payload: IDataQueryPayload) => []);
jest.mock('./native', () => ({ worksheetRenderer: { component: props => mockSheet(props), check: () => undefined } }));
jest.mock('../store', () => ({ useCompututaion: () => mockComputation }));
jest.mock('../components/leafletRenderer', () => () => 'map');
jest.mock('../components/pivotTable', () => ({ PivotTableCore: () => 'table' }));
jest.mock('../vis/react-vega', () => () => 'vega');
jest.mock('../vis/observable-plot-renderer', () => () => 'plot');
jest.mock('../utils/colors', () => ({ zincTheme: { light: {} }, parseColorToHex: () => '#ffffff' }));

const sales: IViewField = { fid: 'Sales', name: 'Sales', semanticType: 'quantitative', analyticType: 'measure', aggName: 'sum', dataset: 'Orders' };
const props = {
    name: 'Sales preview', data: [{ Sales_sum: 100 }], locale: 'fr-FR',
    layout: { ...emptyVisualLayout, renderer: 'native' as const, background: '#ffeedd' },
    visualConfig: { ...emptyVisualConfig, geoms: ['bar'] },
    draggableFieldState: { ...emptyEncodings, measures: [sales], rows: [sales] },
};

test('a native preview uses the source dataset and converts mark clicks to field selections', async () => {
    const click = jest.fn();
    renderToStaticMarkup(<SpecRenderer {...props} renderNativePreview onGeomClick={click} />);
    expect(mockSheet).toHaveBeenCalledTimes(1);
    const sheet = mockSheet.mock.calls[0][0];
    expect(sheet).toMatchObject({ chart: { name: props.name }, locale: 'fr-FR', colors: { background: '#ffeedd' }, fill: false });
    expect(sheet.fields.map(f => f.name)).toEqual(['Sales']);
    await sheet.computation({ workflow: [] });
    expect(mockComputation).toHaveBeenCalledWith({ workflow: [], datasets: ['Orders'] });
    const event = {} as MouseEvent;
    sheet.onMarkClick!({ Region: 'East', Count: 0 }, event);
    expect(click).toHaveBeenCalledWith({ Region: ['East'], Count: [0] }, event);
});

test('the editor owns native queries even before its table or map config has arrived', () => {
    mockSheet.mockClear();
    renderToStaticMarkup(<SpecRenderer {...props} />);
    expect(mockSheet).not.toHaveBeenCalled();
});

test('a map or table routes to its own component and a legacy preview keeps its renderer', () => {
    const render = (visualConfig: typeof props.visualConfig, renderer: typeof emptyVisualLayout.renderer) =>
        renderToStaticMarkup(<SpecRenderer {...props} visualConfig={visualConfig} layout={{ ...props.layout, renderer }} />);
    expect(render({ ...props.visualConfig, geoms: ['table'] }, 'native')).toContain('table');
    expect(render({ ...props.visualConfig, coordSystem: 'geographic' }, 'native')).toContain('map');
    expect(render(props.visualConfig, 'observable-plot')).toContain('plot');
    expect(render(props.visualConfig, 'vega-lite')).toContain('vega');
    expect(render(props.visualConfig, undefined)).toContain('vega');
});
