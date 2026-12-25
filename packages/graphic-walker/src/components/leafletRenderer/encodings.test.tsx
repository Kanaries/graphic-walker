import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { IRow, ISemanticType, IViewField } from '../../interfaces';
import { NO_DATA_COLOR } from '../../vis/spec/missing';
import ColorPanel from './color';
import { useColorScale, useOpacityScale, useSizeScale } from './encodings';
import POIRenderer, { isValidLatLng } from './POIRenderer';
import { useDisplayValueFormatter } from './utils';

// these packages only ship ES modules
jest.mock('d3-scale', () => {
    const { scale } = jest.requireActual('vega');
    return { scaleLinear: scale('linear'), scaleOrdinal: scale('ordinal') };
});
jest.mock('d3-time-format', () => {
    const { timeFormat, utcFormat } = jest.requireActual('vega').defaultLocale();
    return { timeFormat, utcFormat };
});
const mockMap = jest.fn();
const mockMarker = jest.fn();
jest.mock('react-leaflet', () => ({
    MapContainer: ({ children, ...props }: any) => {
        mockMap(props);
        return children;
    },
    CircleMarker: (props: any) => {
        mockMarker(props);
        return null;
    },
    TileLayer: () => null,
    AttributionControl: () => null,
    useMap: () => ({}),
}));
jest.mock('../appRoot', () => ({ useAppRootContext: () => ({ current: null }) }));

const field = (semanticType: ISemanticType): IViewField => ({ fid: 'v', name: 'v', semanticType, analyticType: 'dimension' });

function useInRender<T>(hook: () => T): T {
    let result: T;
    const Probe = () => {
        result = hook();
        return null;
    };
    renderToStaticMarkup(<Probe />);
    return result!;
}

const rowsOf = (...values: unknown[]): IRow[] => values.map((v) => ({ v }));

test('a place without a latitude or longitude is not on the map', () => {
    expect(isValidLatLng(0, 0)).toBe(true);
    expect(isValidLatLng('35.6', '139.7')).toBe(true);
    for (const missing of [null, undefined, '']) {
        expect(isValidLatLng(missing, 10)).toBe(false);
        expect(isValidLatLng(10, missing)).toBe(false);
    }
});

test('rows without a place neither have a marker nor stretch the map', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const coordinate = (fid: string): IViewField => ({ fid, name: fid, semanticType: 'quantitative', analyticType: 'dimension' });
    renderToStaticMarkup(
        <POIRenderer
            data={[
                { lat: 35, lng: 139 },
                { lat: null, lng: null },
                { lat: 36, lng: 140 },
                { lat: 37, lng: null },
            ]}
            allFields={[]}
            defaultAggregated={false}
            latitude={coordinate('lat')}
            longitude={coordinate('lng')}
            color={undefined}
            opacity={undefined}
            size={undefined}
            details={[]}
            vegaConfig={{}}
            scales={{}}
        />
    );
    expect(mockMarker.mock.calls.map(([props]) => props.center)).toEqual([
        [35, 139],
        [36, 140],
    ]);
    expect(mockMap.mock.calls[0][0].bounds).toEqual([
        [35, 139],
        [36, 140],
    ]);
});

describe('scales of a map', () => {
    const rows = rowsOf(100, null, 120);

    test('a missing value is not in the color range and is grey', () => {
        const { mapper, display } = useInRender(() => useColorScale(rows, field('quantitative'), true, {}));
        expect(display).toMatchObject({ type: 'quantitative', domain: [100, 120] });
        expect(rows.map(mapper)[1]).toBe(NO_DATA_COLOR);
        expect(mapper(rows[0])).not.toBe(mapper(rows[2]));
    });

    test('a color field without any value has no legend', () => {
        const { mapper, display } = useInRender(() => useColorScale(rowsOf(null), field('quantitative'), true, {}));
        expect(display).toBeUndefined();
        expect(mapper({ v: null })).toBe(NO_DATA_COLOR);
    });

    test('dates have a color range', () => {
        const dates = rowsOf('2024-01-01', null, '2024-01-03');
        const { mapper, display } = useInRender(() => useColorScale(dates, field('temporal'), true, {}));
        expect(display).toMatchObject({ domain: [Date.UTC(2024, 0, 1), Date.UTC(2024, 0, 3)] });
        expect(mapper(dates[0])).not.toBe(mapper(dates[2]));
    });

    test('a missing value has a default size and a visible opacity', () => {
        const size = useInRender(() => useSizeScale(rows, field('quantitative'), true, {}));
        expect(rows.map(size)).toEqual([2, 3, 10]);
        const opacity = useInRender(() => useOpacityScale(rows, field('quantitative'), true, {}));
        expect(rows.map(opacity)).toEqual([0.3, 0.3, 0.8]);
    });

    test('a single value has a size', () => {
        const single = rowsOf(5, null);
        const size = useInRender(() => useSizeScale(single, field('quantitative'), true, {}));
        expect(single.map(size).every(Number.isFinite)).toBe(true);
    });

    test('the legend of an ordinal field lists its values', () => {
        const years = rowsOf(2020, null, 2021, 2020);
        const { display } = useInRender(() => useColorScale(years, field('ordinal'), true, {}));
        const html = renderToStaticMarkup(<ColorPanel display={display!} field={field('ordinal')} />);
        expect([...html.matchAll(/<div>([^<]*)<\/div>/g)].map((match) => match[1])).toEqual(['2020', 'null', '2021']);
    });
});

test('a date without a clock time keeps its day in every time zone', () => {
    const format = useInRender(() => useDisplayValueFormatter('temporal', {}));
    expect(format('2024-01-05')).toBe('Jan 05, 2024');
    expect(format(new Date(2024, 0, 5, 23).getTime())).toBe('Jan 05, 2024');
    expect(format(null)).toBe('');
});
