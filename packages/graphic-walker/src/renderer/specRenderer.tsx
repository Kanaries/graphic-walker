import { Resizable } from 're-resizable';
import React, { forwardRef, useMemo, useContext, useState } from 'react';

import { PivotTableCore } from '../components/pivotTable';
import LeafletRenderer, { LEAFLET_DEFAULT_HEIGHT, LEAFLET_DEFAULT_WIDTH } from '../components/leafletRenderer';
import ReactVega, { IReactVegaHandler } from '../vis/react-vega';
import type { SelectedPath } from '../vis/spec/selection';
import { DraggableFieldState, IRow, IThemeKey, IVisualConfigNew, IVisualLayout, VegaGlobalConfig, IChannelScales } from '../interfaces';
import { getTheme } from '../utils/useTheme';
import { GWGlobalConfig } from '../vis/theme';
import { uiThemeContext, themeContext } from '@/store/theme';
import { parseColorToHex } from '@/utils/colors';
import ObservablePlotRenderer from '@/vis/observable-plot-renderer';
import { useCompututaion } from '@/store';
import { useAppRootContext } from '@/components/appRoot';
import ChartNotice from './chartNotice';
import { isWorksheetPreview } from './route';
import { markFilters, useChartRenderer } from './useChartRenderer';
import { worksheetRenderer } from './native';
import LoadingLayer from '@/components/loadingLayer';

export interface SpecRendererProps {
    name?: string;
    vizThemeConfig?: IThemeKey | GWGlobalConfig;
    data: IRow[];
    draggableFieldState: DraggableFieldState;
    visualConfig: IVisualConfigNew;
    layout: IVisualLayout;
    onGeomClick?: ((values: any, e: any, path?: SelectedPath) => void) | undefined;
    onChartResize?: ((width: number, height: number) => void) | undefined;
    locale?: string;
    scales?: IChannelScales;
    onReportSpec?: (spec: string) => void;
    disableCollapse?: boolean;
    /** Only a standalone preview owns its native query. Editor charts route through RendererSwitch. */
    renderNativePreview?: boolean;
}
/** The worksheet plans queries from the original data source. Feeding it the
 * classic renderer's view data would apply filters and aggregates twice. */
const WorksheetPreview = forwardRef<IReactVegaHandler, Omit<SpecRendererProps, 'data'>>(function WorksheetPreview(
    { name, layout, draggableFieldState, visualConfig, vizThemeConfig, locale, onGeomClick, scales }, ref
) {
    const source = useMemo(() => ({
        visId: 'preview', name: name ?? '', layout, config: visualConfig, encodings: draggableFieldState,
    }), [name, layout, visualConfig, draggableFieldState]);
    const computation = useCompututaion();
    const { worksheet, route, retry, status, container } = useChartRenderer(source, computation, vizThemeConfig, ref);
    const Native = worksheetRenderer.component;
    return (
        <div ref={container} className="relative h-full w-full overflow-auto" data-testid={route.to === 'native' ? undefined : 'chart-not-drawn'}>
            {status === 'computing' && <LoadingLayer />}
            {route.to === 'notice' && <ChartNotice notice={route.notice} onRetry={retry} />}
            {route.to === 'native' && (
                <Native
                    {...worksheet}
                    colorScale={scales?.color}
                    channelScales={scales}
                    locale={locale ?? 'en-US'}
                    fill={layout.size.mode !== 'auto'}
                    onMarkClick={onGeomClick && ((mark, event) => onGeomClick(markFilters(mark), event))}
                />
            )}
        </div>
    );
});

/** Draw a chart from its own specification without reading the current editor chart. */
const SpecRenderer = forwardRef<IReactVegaHandler, SpecRendererProps>(function (
    { name, layout, data, draggableFieldState, visualConfig, onGeomClick, onChartResize, locale, onReportSpec, vizThemeConfig, scales, disableCollapse, renderNativePreview },
    ref
) {
    const { geoms, defaultAggregated, coordSystem, timezoneDisplayOffset } = visualConfig;
    const {
        interactiveScale,

        stack,
        showActions,
        size,
        format: _format,
        background,
        zeroScale,
        resolve,
        useSvg,
        primaryColor,
        colorPalette,
        scale,
    } = layout;

    const rows = draggableFieldState.rows;
    const columns = draggableFieldState.columns;
    const pivotFields = useMemo(
        () => [...draggableFieldState.dimensions, ...draggableFieldState.measures],
        [draggableFieldState.dimensions, draggableFieldState.measures]
    );
    const color = draggableFieldState.color;
    const opacity = draggableFieldState.opacity;
    const shape = draggableFieldState.shape;
    const theta = draggableFieldState.theta;
    const radius = draggableFieldState.radius;
    const sizeChannel = draggableFieldState.size;
    const details = draggableFieldState.details;
    const text = draggableFieldState.text;
    const format = _format ?? {};

    const isPivotTable = geoms[0] === 'table';
    // Why the table could not be built, shown in its place. Without this a failed table is a blank area.
    const [tableError, setTableError] = useState('');
    const computation = useCompututaion();
    const appRootRef = useAppRootContext();

    const enableResize = size.mode === 'fixed' && Boolean(onChartResize);
    const mediaTheme = useContext(themeContext);
    const uiTheme = useContext(uiThemeContext);
    const themeConfig = getTheme({
        vizThemeConfig,
        mediaTheme,
        primaryColor,
        colorPalette,
    });

    const vegaConfig = useMemo<VegaGlobalConfig>(() => {
        const config: VegaGlobalConfig = {
            ...themeConfig,
            background: parseColorToHex(uiTheme[mediaTheme].background),
            customFormatTypes: true,
        };
        if (format.normalizedNumberFormat && format.normalizedNumberFormat.length > 0) {
            // @ts-ignore
            config.normalizedNumberFormat = format.normalizedNumberFormat;
        }
        if (format.numberFormat && format.numberFormat.length > 0) {
            // @ts-ignore
            config.numberFormat = format.numberFormat;
        }
        if (format.timeFormat && format.timeFormat.length > 0) {
            // @ts-ignore
            config.timeFormat = format.timeFormat;
        }
        // @ts-ignore
        if (!config.scale) {
            // @ts-ignore
            config.scale = {};
        }
        // @ts-ignore
        config.scale.zero = Boolean(zeroScale);
        // @ts-ignore
        config.resolve = resolve;
        if (background) {
            config.background = background;
        }

        return config;
    }, [themeConfig, mediaTheme, zeroScale, resolve, background, format.normalizedNumberFormat, format.numberFormat, format.timeFormat]);

    // During a map or table query the editor can have the new layout but the previous
    // chart's encodings. Mounting a worksheet here would export the previous chart.
    const native = renderNativePreview && isWorksheetPreview(visualConfig, layout);

    if (isPivotTable) {
        return (
            <PivotTableCore
                computation={computation}
                viewData={data}
                fields={pivotFields}
                rows={rows}
                columns={columns}
                filters={draggableFieldState.filters}
                defaultAggregated={defaultAggregated}
                folds={visualConfig.folds}
                limit={visualConfig.limit}
                timezoneDisplayOffset={timezoneDisplayOffset}
                showTableSummary={layout.showTableSummary}
                numberFormat={layout.format.numberFormat}
                disableCollapse={disableCollapse}
                onRenderStatusChange={(status) => {
                    if (status === 'computing') setTableError('');
                    appRootRef.current?.updateRenderStatus(status);
                }}
                onError={(error) => {
                    console.error(error);
                    setTableError(error.message);
                }}
                emptyContent={
                    tableError ? (
                        <div role="alert" className="p-4 text-sm text-muted-foreground" data-testid="pivot-table-error">
                            {tableError}
                        </div>
                    ) : null
                }
            />
        );
    }

    const isSpatial = coordSystem === 'geographic';

    return (
        <Resizable
            className={enableResize ? 'border-primary border-2 max-h-screen max-w-[100vw]' : 'max-h-screen max-w-[100vw]'}
            style={{ padding: native ? 0 : '12px' }}
            onResizeStop={(e, direction, ref, d) => {
                onChartResize?.(size.width + d.width, size.height + d.height);
            }}
            enable={
                enableResize
                    ? undefined
                    : {
                          top: false,
                          right: false,
                          bottom: false,
                          left: false,
                          topRight: false,
                          bottomRight: false,
                          bottomLeft: false,
                          topLeft: false,
                      }
            }
            size={
                // ensure PureRenderer with Auto size is correct
                size.mode === 'fixed'
                    ? {
                          width: size.width + 'px',
                          height: size.height + 'px',
                      }
                    : size.mode === 'full'
                    ? {
                          width: '100%',
                          height: '100%',
                      }
                    : isSpatial
                    ? {
                          width: LEAFLET_DEFAULT_WIDTH + 'px',
                          height: LEAFLET_DEFAULT_HEIGHT + 'px',
                      }
                    : native
                    ? { width: '100%', height: Math.max(176, size.height) }
                    : { width: 'auto', height: 'auto' }
            }
        >
            {isSpatial && (
                <LeafletRenderer
                    name={name}
                    data={data}
                    draggableFieldState={draggableFieldState}
                    visualConfig={visualConfig}
                    visualLayout={layout}
                    vegaConfig={vegaConfig}
                    scales={scales}
                    scale={scale}
                />
            )}
            {native && (
                <WorksheetPreview
                    ref={ref}
                    name={name}
                    draggableFieldState={draggableFieldState}
                    visualConfig={visualConfig}
                    layout={layout}
                    vizThemeConfig={vizThemeConfig}
                    locale={locale}
                    scales={scales}
                    onGeomClick={onGeomClick}
                />
            )}
            {!isSpatial && layout.renderer !== 'observable-plot' && layout.renderer !== 'native' && (
                <ReactVega
                    name={name}
                    vegaConfig={vegaConfig}
                    // format={format}
                    layoutMode={size.mode}
                    interactiveScale={interactiveScale}
                    geomType={geoms[0]}
                    defaultAggregate={defaultAggregated}
                    stack={stack}
                    dataSource={data}
                    rows={rows}
                    columns={columns}
                    color={color[0]}
                    theta={theta[0]}
                    radius={radius[0]}
                    shape={shape[0]}
                    opacity={opacity[0]}
                    size={sizeChannel[0]}
                    details={details}
                    text={text[0]}
                    showActions={showActions}
                    width={size.width - 12 * 4}
                    height={size.height - 12 * 4}
                    ref={ref}
                    onGeomClick={onGeomClick}
                    locale={locale}
                    useSvg={useSvg}
                    scales={scales}
                    scale={scale}
                    onReportSpec={onReportSpec}
                    displayOffset={timezoneDisplayOffset}
                />
            )}
            {!isSpatial && layout.renderer === 'observable-plot' && (
                <ObservablePlotRenderer
                    name={name}
                    vegaConfig={vegaConfig}
                    // format={format
                    layoutMode={size.mode}
                    interactiveScale={interactiveScale}
                    geomType={geoms[0]}
                    defaultAggregate={defaultAggregated}
                    stack={stack}
                    dataSource={data}
                    rows={rows}
                    columns={columns}
                    color={color[0]}
                    theta={theta[0]}
                    radius={radius[0]}
                    shape={shape[0]}
                    opacity={opacity[0]}
                    size={sizeChannel[0]}
                    details={details}
                    text={text[0]}
                    showActions={showActions}
                    width={size.width - 12 * 4}
                    height={size.height - 12 * 4}
                    ref={ref}
                    onGeomClick={onGeomClick}
                    locale={locale}
                    useSvg={useSvg}
                    scales={scales}
                    scale={scale}
                    onReportSpec={onReportSpec}
                    displayOffset={timezoneDisplayOffset}
                />
            )}
        </Resizable>
    );
});

export default SpecRenderer;
