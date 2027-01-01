import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { IChart, IViewField } from '../../interfaces';
import { emptyEncodings, emptyVisualConfig, emptyVisualLayout } from '../../utils/save';
import { VegaliteChat } from './index';

const mockUseRenderer = jest.fn((_props: { viewDimensions: IViewField[]; viewMeasures: IViewField[] }) => ({ viewData: [], loading: false }));
const mockPreview = jest.fn((_props: unknown) => null);
let mockChart: IChart;
jest.mock('@/renderer/hooks', () => ({ useRenderer: (props) => mockUseRenderer(props) }));
jest.mock('@/store', () => ({
    useCompututaion: () => async () => [],
    useVizStore: () => ({ chatMessages: [{ role: 'assistant', type: 'normal', chart: mockChart }], allFields: [] }),
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en-US' } }) }));
jest.mock('@/renderer/specRenderer', () => (props) => mockPreview(props));
jest.mock('@/utils/colors', () => ({}));

const position = (fid: string, geoRole: IViewField['geoRole']): IViewField => ({
    fid,
    name: fid,
    semanticType: 'quantitative',
    analyticType: 'measure',
    aggName: 'sum',
    geoRole,
});
const latitude = position('lat', 'latitude');
const longitude = position('lng', 'longitude');

function renderPreview(config: Partial<IChart['config']>, shelves: Partial<IChart['encodings']> = {}, renderer: IChart['layout']['renderer'] = 'native') {
    mockPreview.mockClear();
    mockUseRenderer.mockClear();
    mockChart = {
        visId: 'map',
        name: 'Map',
        encodings: { ...emptyEncodings, measures: [latitude, longitude], ...shelves },
        config: { ...emptyVisualConfig, defaultAggregated: false, ...config },
        layout: { ...emptyVisualLayout, renderer },
    };
    renderToStaticMarkup(<VegaliteChat api="" />);
    expect(mockPreview).toHaveBeenCalledTimes(1);
}

function queriedFields(config: Partial<IChart['config']>, shelves: Partial<IChart['encodings']> = {}) {
    renderPreview(config, shelves);
    const { viewDimensions, viewMeasures } = mockUseRenderer.mock.calls[0][0];
    return [...viewDimensions, ...viewMeasures].map((f) => f.fid);
}

describe('a chart in the chat', () => {
    const pointMap: Partial<IChart['config']> = { coordSystem: 'geographic', geoms: ['poi'] };

    test('queries the positions of a point map that has none on its shelves', () => {
        expect(queriedFields(pointMap)).toEqual(['lat', 'lng']);
    });

    test('queries positions on the shelves once', () => {
        expect(queriedFields(pointMap, { latitude: [latitude], longitude: [longitude] }).sort()).toEqual(['lat', 'lng']);
    });

    test('native charts leave querying to the worksheet even if the shelves are empty', () => {
        renderPreview({ geoms: ['point'] });
        expect(mockUseRenderer).not.toHaveBeenCalled();
        renderPreview({ geoms: ['bar'] }, { columns: [latitude] });
        expect(mockUseRenderer).not.toHaveBeenCalled();
        expect(mockPreview).toHaveBeenCalledWith(expect.objectContaining({
            visualConfig: mockChart.config,
            draggableFieldState: mockChart.encodings,
            renderNativePreview: true,
            layout: expect.objectContaining({ renderer: 'native', size: { mode: 'auto', width: 300, height: 200 } }),
        }));
    });

    test('tables still query the prepared view and keep geographic positions off empty shelves', () => {
        expect(queriedFields({ geoms: ['table'] })).toEqual([]);
    });

    test.each(['vega-lite', 'observable-plot'] as const)('%s charts keep the original view query', renderer => {
        renderPreview({ geoms: ['point'] }, { rows: [latitude] }, renderer);
        expect(mockUseRenderer).toHaveBeenCalledTimes(1);
        expect(mockUseRenderer.mock.calls[0][0].viewMeasures).toEqual([latitude]);
    });
});
