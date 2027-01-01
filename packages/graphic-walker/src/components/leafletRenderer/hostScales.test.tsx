import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { IChannelScales, IConfigScaleSet } from '../../interfaces';
import { emptyEncodings, emptyVisualConfig, emptyVisualLayout } from '../../utils/save';
import LeafletRenderer from './index';

const mockScales = jest.fn();
jest.mock('./POIRenderer', () => ({ scales }: { scales: IChannelScales }) => { mockScales(scales); return null; });
jest.mock('./ChoroplethRenderer', () => ({ scales }: { scales: IChannelScales }) => { mockScales(scales); return null; });

function draw(geom: 'poi' | 'choropleth', scales: IChannelScales, scale?: IConfigScaleSet) {
    mockScales.mockClear();
    renderToStaticMarkup(
        <LeafletRenderer
            draggableFieldState={emptyEncodings}
            visualConfig={{ ...emptyVisualConfig, coordSystem: 'geographic', geoms: [geom] }}
            visualLayout={emptyVisualLayout}
            data={[]}
            scales={scales}
            scale={scale}
        />
    );
    return mockScales.mock.calls[0][0] as IChannelScales;
}

describe.each(['poi', 'choropleth'] as const)('%s chart overrides', (geom) => {
    test('a map leaves the callback available to the next chart sharing the host configuration', () => {
        const opacity = () => ({ domainMax: 9 });
        const host = { opacity };
        expect(draw(geom, host, { opacity: { domainMax: 100 } }).opacity).toMatchObject({ domainMax: 100 });
        expect(host.opacity).toBe(opacity);
        expect(draw(geom, host).opacity).toBe(opacity);
    });

    test('a frozen host can supply the other end of a saved scale', () => {
        const size = Object.freeze({ rangeMin: 2, rangeMax: 30 });
        const host = Object.freeze({ size });
        expect(draw(geom, host, { size: { rangeMax: 12 } }).size).toEqual({ rangeMin: 2, rangeMax: 12 });
        expect(draw(geom, host).size).toEqual({ rangeMin: 2, rangeMax: 30 });
    });
});
