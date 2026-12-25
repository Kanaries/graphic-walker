import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { IChart, IViewField } from '../interfaces';
import { VizSpecStore } from '../store/visualSpecStore';
import { emptyEncodings, emptyVisualConfig, emptyVisualLayout } from '../utils/save';
import Renderer from './index';
import PureRenderer from './pureRenderer';

const mockUseRenderer = jest.fn((_props: { viewDimensions: IViewField[]; viewMeasures: IViewField[] }) => ({ viewData: [], loading: false }));
let mockStore: VizSpecStore;
jest.mock('./hooks', () => ({ useRenderer: (props) => mockUseRenderer(props) }));
jest.mock('../store', () => ({ ...jest.requireActual('../store'), useVizStore: () => mockStore }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en-US' } }) }));
// What draws the chart needs a browser, and the test ends before it.
jest.mock('./native', () => ({ worksheetRenderer: {} }));
jest.mock('./specRenderer', () => () => null);
jest.mock('../components/leafletRenderer', () => () => null);
jest.mock('../root', () => ({}));
jest.mock('../shadow-dom', () => ({ ShadowDom: ({ children }) => children }));
jest.mock('../utils/colors', () => ({}));
jest.mock('../computation/clientComputation', () => ({}));

const position = (fid: string, geoRole: IViewField['geoRole']): IViewField => ({
    fid,
    name: fid,
    semanticType: 'quantitative',
    analyticType: 'measure',
    aggName: 'sum',
    geoRole,
});
const encodings = { ...emptyEncodings, measures: [position('lat', 'latitude'), position('lng', 'longitude')] };
const layout = { ...emptyVisualLayout, renderer: 'vega-lite' as const };
const computation = async () => [];

function renderInEditor(config: IChart['config']) {
    mockStore = new VizSpecStore([]);
    mockStore.importCode([{ visId: 'map', name: 'Map', encodings, config, layout }]);
    return <Renderer vizThemeConfig="vega" computationFunction={computation} />;
}
const renderAlone = (config: IChart['config']) => (
    <PureRenderer type="remote" computation={computation} visualState={encodings} visualConfig={config} visualLayout={layout} />
);

describe.each([
    ['the editor', renderInEditor],
    ['PureRenderer', renderAlone],
])('empty shelves in %s', (_, render) => {
    beforeAll(() => {
        Object.defineProperty(globalThis, 'document', { value: { dispatchEvent: () => true }, configurable: true });
    });
    afterAll(() => {
        Reflect.deleteProperty(globalThis, 'document');
    });

    const queriedFields = (config: Partial<IChart['config']>) => {
        mockUseRenderer.mockClear();
        renderToStaticMarkup(render({ ...emptyVisualConfig, defaultAggregated: false, ...config }));
        const { viewDimensions, viewMeasures } = mockUseRenderer.mock.calls[0][0];
        return [...viewDimensions, ...viewMeasures].map((f) => f.fid);
    };

    test('a map with a point for each row queries the positions', () => {
        expect(queriedFields({ coordSystem: 'geographic', geoms: ['poi'] })).toEqual(['lat', 'lng']);
    });

    test.each<[string, Partial<IChart['config']>]>([
        ['a scatter plot', { geoms: ['point'] }],
        ['a table', { geoms: ['table'] }],
        ['a filled map', { coordSystem: 'geographic', geoms: ['choropleth'] }],
        ['an aggregated point map', { coordSystem: 'geographic', geoms: ['poi'], defaultAggregated: true }],
    ])('%s queries nothing', (_name, config) => {
        expect(queriedFields(config)).toEqual([]);
    });
});
