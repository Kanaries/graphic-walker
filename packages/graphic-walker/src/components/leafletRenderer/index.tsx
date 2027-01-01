import React, { forwardRef, useMemo } from 'react';
import type { DraggableFieldState, IChannelScales, IConfigScaleSet, IRow, IVisualConfigNew, IVisualLayout, VegaGlobalConfig } from '../../interfaces';
import { findPositionFields } from '../../lib/geo/positionFields';
import POIRenderer from './POIRenderer';
import ChoroplethRenderer from './ChoroplethRenderer';

export interface ILeafletRendererProps {
    name?: string;
    vegaConfig?: VegaGlobalConfig;
    draggableFieldState: DraggableFieldState;
    visualConfig: IVisualConfigNew;
    visualLayout: IVisualLayout;
    data: IRow[];
    scales?: IChannelScales;
    scale?: IConfigScaleSet;
}

export interface ILeafletRendererRef {}

export const LEAFLET_DEFAULT_WIDTH = 800;
export const LEAFLET_DEFAULT_HEIGHT = 600;

const LeafletRenderer = forwardRef<ILeafletRendererRef, ILeafletRendererProps>(function LeafletRenderer(props, ref) {
    const { name, draggableFieldState, data, visualConfig, visualLayout, vegaConfig = {}, scales: channelScaleRaw, scale } = props;
    const {
        geoId: [geoId],
        dimensions,
        measures,
        size: [size],
        color: [color],
        opacity: [opacity],
        text: [text],
        details,
    } = draggableFieldState;
    const {
        defaultAggregated,
        geoms: [markType],
    } = visualConfig;
    const { geojson, geoKey = '', geoUrl, scaleIncludeUnmatchedChoropleth = false, showAllGeoshapeInChoropleth = false, geoMapTileUrl } = visualLayout;
    const allFields = useMemo(() => [...dimensions, ...measures], [dimensions, measures]);
    const { latitude, longitude } = useMemo(() => findPositionFields(draggableFieldState), [draggableFieldState]);
    const scales = useMemo(() => {
        // The same host configuration can be shared by maps and worksheets.
        // Keep saved overrides local, even if the host object is frozen.
        const cs: IChannelScales = { ...channelScaleRaw };
        if (scale) {
            for (const key of Object.keys(scale)) {
                cs[key] = {
                    ...(cs[key] ?? {}),
                    ...scale[key],
                };
            }
        }
        return cs;
    }, [channelScaleRaw, scale]);

    const tileUrl = geoMapTileUrl ?? vegaConfig.leafletGeoTileUrl;

    if (markType === 'poi') {
        return (
            <POIRenderer
                tileUrl={tileUrl}
                name={name}
                data={data}
                allFields={allFields}
                defaultAggregated={defaultAggregated}
                latitude={latitude}
                longitude={longitude}
                color={color}
                opacity={opacity}
                size={size}
                details={details}
                vegaConfig={vegaConfig}
                scales={scales}
            />
        );
    } else if (markType === 'choropleth') {
        return (
            <ChoroplethRenderer
                tileUrl={tileUrl}
                name={name}
                data={data}
                allFields={allFields}
                features={geojson}
                featuresUrl={geoUrl}
                geoKey={geoKey}
                defaultAggregated={defaultAggregated}
                geoId={geoId}
                color={color}
                opacity={opacity}
                text={text}
                details={details}
                vegaConfig={vegaConfig}
                scaleIncludeUnmatchedChoropleth={scaleIncludeUnmatchedChoropleth}
                showAllGeoshapeInChoropleth={showAllGeoshapeInChoropleth}
                scales={scales}
            />
        );
    }

    return null;
});

export default LeafletRenderer;
