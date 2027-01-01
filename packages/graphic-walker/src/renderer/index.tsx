import { markFilters, useChartRenderer } from './useChartRenderer';
import { getAllFields, getViewEncodingFields, markSources, type MarkSource } from '../store/storeStateLib';
// A direct dependency: production bundlers must retain the default renderer.
import { worksheetRenderer } from './native';
import { observer } from 'mobx-react-lite';
import React, { useState, useEffect, forwardRef, useRef, useCallback, useMemo } from 'react';
import {
    DraggableFieldState,
    IDarkMode,
    IRow,
    IThemeKey,
    IComputationFunction,
    IVisualConfigNew,
    IChannelScales,
    IViewField,
    IVisualLayout,
} from '../interfaces';
import { useTranslation } from 'react-i18next';
import SpecRenderer from './specRenderer';
import { runInAction } from 'mobx';
import { useVizStore } from '../store';
import { IReactVegaHandler } from '../vis/react-vega';
import { indexPathRows, isPath, scopeMark, selectedMark, type SelectedPath } from '../vis/spec/selection';
import { unstable_batchedUpdates } from 'react-dom';
import { useRenderer } from './hooks';
import { download } from '../utils/save';
import { useChartIndexControl } from '../utils/chartIndexControl';
import { LEAFLET_DEFAULT_HEIGHT, LEAFLET_DEFAULT_WIDTH } from '../components/leafletRenderer';
import { emptyEncodings, emptyVisualConfig } from '../utils/save';
import { getMeaAggKey, getMeaAggName, isNotEmpty } from '../utils';
import { COUNT_FIELD_ID } from '../constants';
import { GWGlobalConfig } from '../vis/theme';
import { GLOBAL_CONFIG } from '../config';
import { Item } from 'vega';
import { Resizable } from 're-resizable';
import { viewEncodingKeys } from '@/models/visSpec';
import LoadingLayer from '@/components/loadingLayer';
import { isRowPointMap, withPositionFields } from '@/lib/geo/positionFields';
import { getTimeFormat } from '@/lib/inferMeta';
import { unexceptedUTCParsedPatternFormats } from '@/lib/op/offset';
import ChartNotice from './chartNotice';

interface RendererProps {
    vizThemeConfig: IThemeKey | GWGlobalConfig;
    computationFunction: IComputationFunction;
    scales?: IChannelScales;
    csvRef?: React.RefObject<{ download: () => void }>;
    overrideSize?: IVisualLayout['size'];
    onOpenChartSettings?: (restoreFocus: () => void) => void;
}
/**
 * Renderer of GraphicWalker editor.
 * Depending on global store.
 */
const Renderer = forwardRef<IReactVegaHandler, RendererProps & { projectedChart: import('../interfaces').IChart }>(function (props, ref) {
    const { computationFunction, vizThemeConfig, csvRef, overrideSize } = props;
    const vizStore = useVizStore();
    const chart = props.projectedChart;
    const { layout, sort, limit } = vizStore;
    const { config: visualConfig, encodings: { filters: viewFilters } } = chart;
    const { allFields, viewDimensions, viewMeasures } = useMemo(() => {
        const view = getViewEncodingFields(chart.encodings, chart.config.geoms[0]);
        return {
            allFields: getAllFields(chart.encodings),
            viewDimensions: view.filter((x) => x.analyticType === 'dimension'),
            viewMeasures: view.filter((x) => x.analyticType === 'measure'),
        };
    }, [chart]);

    const visualLayout = useMemo(
        () => ({
            ...layout,
            ...(overrideSize ? { size: overrideSize } : {}),
        }),
        [layout, overrideSize]
    );

    const draggableFieldState = chart.encodings;

    const { i18n } = useTranslation();

    const [viewConfig, setViewConfig] = useState<IVisualConfigNew>(emptyVisualConfig);
    const [encodings, setEncodings] = useState<DraggableFieldState>(emptyEncodings);
    const [viewData, setViewData] = useState<IRow[]>([]);

    const queriedDimensions = useMemo(
        () => (isRowPointMap(visualConfig) ? withPositionFields(viewDimensions, viewMeasures, draggableFieldState) : viewDimensions),
        [viewDimensions, viewMeasures, draggableFieldState, visualConfig]
    );

    const { viewData: data, loading: waiting, parsed } = useRenderer({
        allFields,
        viewDimensions: queriedDimensions,
        viewMeasures,
        filters: viewFilters,
        defaultAggregated: visualConfig.defaultAggregated,
        sort,
        limit: limit,
        folds: visualConfig.folds,
        computationFunction,
        timezoneDisplayOffset: visualConfig.timezoneDisplayOffset,
    });

    useEffect(() => {
        if (csvRef) {
            csvRef.current = {
                download() {
                    const headers = viewDimensions.concat(viewMeasures).map((x) => {
                        if (x.fid === COUNT_FIELD_ID) {
                            return {
                                name: 'Count',
                                fid: COUNT_FIELD_ID,
                            };
                        }
                        if (viewConfig.defaultAggregated && x.analyticType === 'measure') {
                            return {
                                fid: getMeaAggKey(x.fid, x.aggName),
                                name: getMeaAggName(x.name, x.aggName),
                            };
                        }
                        return { fid: x.fid, name: x.name };
                    });
                    const result = `${headers.map((x) => x.name).join(',')}\n${data.map((x) => headers.map((f) => x[f.fid]).join(',')).join('\n')}`;
                    download(result, `${chart.name}.csv`, 'text/plain');
                },
            };
        }
    }, [chart.name, csvRef, data, viewDimensions, viewMeasures, viewConfig.defaultAggregated]);

    // Dependencies that should not trigger effect individually
    const latestFromRef = useRef({
        data,
        draggableFieldState: draggableFieldState,
        visualConfig: visualConfig,
    });
    latestFromRef.current = {
        data,
        draggableFieldState: draggableFieldState,
        visualConfig: visualConfig,
    };

    useEffect(() => {
        if (waiting === false) {
            unstable_batchedUpdates(() => {
                setViewData(latestFromRef.current.data);
                setEncodings(latestFromRef.current.draggableFieldState);
                setViewConfig(latestFromRef.current.visualConfig);
            });
        }
    }, [waiting, data, vizStore]);

    const pathRows = useMemo(() => layout.renderer === 'vega-lite' ? indexPathRows(viewData, encodings, viewConfig) : undefined,
        [layout.renderer, viewData, encodings, viewConfig]);

    const handleGeomClick = useCallback(
        (values: any, e: MouseEvent & { item: Item }, path?: SelectedPath) => {
            e.stopPropagation();
            if (GLOBAL_CONFIG.EMBEDED_MENU_LIST.length > 0) {
                const markType = e.item.mark.marktype;
                const pathClick = layout.renderer === 'vega-lite' && isPath(markType);
                if (pathClick && (waiting || viewData !== data || viewConfig !== visualConfig || encodings !== draggableFieldState)) return;
                const selectedMarkObject = scopeMark(selectedMark(values), markType, encodings, viewConfig.defaultAggregated, path?.member);
                // check selected fields include temporal, and return temporal timestamp to original data
                const allFields = viewEncodingKeys(visualConfig.geoms[0]).flatMap((k) => encodings[k] as IViewField[]);
                const selectedTemporalFields = Object.keys(selectedMarkObject)
                    .map((k) => allFields.find((x) => x.fid === k))
                    .filter((x): x is IViewField => !!x && x.semanticType === 'temporal');
                if (selectedTemporalFields.length > 0) {
                    const displayOffset = visualConfig.timezoneDisplayOffset ?? new Date().getTimezoneOffset();
                    selectedTemporalFields.forEach((f) => {
                        // a mark without a date stands for the rows without a date
                        if (!isNotEmpty(selectedMarkObject[f.fid])) return;
                        const offset = f.offset ?? new Date().getTimezoneOffset();
                        const set = new Set(viewData.map((x) => x[f.fid] as string | number));
                        // Vega can leave a grouping field as its original date string,
                        // for example Text on a bar. A numeric selection may already
                        // include a display offset, even if it matches a different row.
                        const selected = selectedMarkObject[f.fid];
                        if (typeof selected === 'string' && set.has(selected)) return;
                        selectedMarkObject[f.fid] = Array.from(set).find((x) => {
                            if (!isNotEmpty(x)) return false;
                            const format = getTimeFormat(x);
                            let offsetTime = displayOffset * -60000;
                            if (format !== 'timestamp') {
                                offsetTime += offset * 60000;
                                if (!unexceptedUTCParsedPatternFormats.includes(format)) {
                                    // the raw data will be parsed as local timezone, so reduce the offset with the local time zone.
                                    offsetTime -= new Date().getTimezoneOffset() * 60000;
                                }
                            }
                            const time = new Date(x).getTime() + offsetTime;
                            return time === selected;
                        });
                    });
                }
                runInAction(() => {
                    vizStore.showEmbededMenu([e.clientX, e.clientY]);
                    vizStore.setFilters(values);
                    vizStore.updateSelectedMarkObject(selectedMarkObject);
                    if (pathClick || (layout.renderer === 'vega-lite' && viewConfig.geoms[0] === 'auto')) {
                        markSources.set(vizStore.selectedMarkObject, {
                            request: { ...parsed, limit: limit > 0 ? limit : undefined },
                            markType,
                            path: pathClick ? pathRows?.members(path?.items ?? []) : undefined,
                        });
                    }
                });
            }
        },
        [vizStore, viewData, encodings, visualConfig, viewConfig, layout.renderer, pathRows, parsed, limit, waiting, data, draggableFieldState]
    );

    const handleChartResize = useCallback(
        (width: number, height: number) => {
            vizStore.setVisualLayout('size', {
                mode: 'fixed',
                width,
                height,
            });
        },
        [vizStore]
    );

    const isSpatial = viewConfig.coordSystem === 'geographic';

    const sizeRef = useRef(visualLayout.size);
    sizeRef.current = visualLayout.size;

    useEffect(() => {
        if (isSpatial) {
            const prevSizeConfig = sizeRef.current;
            if (sizeRef.current.width < LEAFLET_DEFAULT_WIDTH || sizeRef.current.height < LEAFLET_DEFAULT_HEIGHT) {
                vizStore.setVisualLayout('size', {
                    mode: sizeRef.current.mode,
                    width: Math.max(prevSizeConfig.width, LEAFLET_DEFAULT_WIDTH),
                    height: Math.max(prevSizeConfig.height, LEAFLET_DEFAULT_HEIGHT),
                });
                return () => {
                    vizStore.setVisualLayout('size', prevSizeConfig);
                };
            }
        }
    }, [isSpatial, vizStore]);

    return (
        <div className="w-full h-full">
            {waiting && <LoadingLayer />}
            <div className="overflow-auto w-full h-full">
                <SpecRenderer
                    name={chart?.name}
                    data={pathRows?.data ?? viewData}
                    ref={ref}
                    vizThemeConfig={vizThemeConfig}
                    locale={i18n.language}
                    draggableFieldState={encodings}
                    visualConfig={viewConfig}
                    onGeomClick={handleGeomClick}
                    onChartResize={handleChartResize}
                    layout={visualLayout}
                    scales={props.scales}
                    onReportSpec={(spec) => {
                        vizStore.updateLastSpec(spec);
                    }}
                />
            </div>
        </div>
    );
});

const ObservedRenderer = observer(Renderer);

/**
 * Draws the current chart with the component that its kind and its renderer setting call for; see
 * `routeChart`. The worksheet renderer plans its own queries from the chart, so the query and Vega
 * pipeline above is not mounted for it. No renderer stands in for another: a chart that its renderer
 * cannot draw, or that failed while it was drawn, leaves a notice in the chart area and stays as saved.
 */
const RendererSwitch = forwardRef<IReactVegaHandler, RendererProps>(function (props, ref) {
    const vizStore = useVizStore();
    const source = vizStore.currentVis;
    const { route, retry, container, status, drawing, drawn, innerHandle, worksheet } = useChartRenderer(
        source, props.computationFunction, props.vizThemeConfig, ref
    );
    const { chart, computation, handle: nativeHandle } = worksheet;
    const { i18n } = useTranslation();
    // The host's chart count, chart index and openChart. They are registered here, above every renderer,
    // so they stay in place whichever one draws and while one is swapped for the other.
    useChartIndexControl({
        count: vizStore.visLength,
        index: vizStore.visIndex,
        onChange: (idx) => vizStore.selectVisualization(idx),
    });
    // The CSV button reads a slot the drawing renderer fills. The editor's own renderers fill it when they
    // mount. Otherwise it is filled here, also where nothing is drawn, so that it never holds an earlier chart's data.
    const { csvRef } = props;
    const chartName = chart.name;
    useEffect(() => {
        if (drawn === 'classic' || !csvRef) return;
        csvRef.current = {
            download() {
                if (drawing.current !== 'native') return console.warn('[chart] There is no data to export: the chart is not drawn.');
                try {
                    download(nativeHandle.current!.exportCSV(), `${chartName}.csv`, 'text/plain');
                } catch (error) {
                    console.error('[worksheet renderer] export failed:', error);
                }
            },
        };
    }, [drawn, csvRef, chartName]);

    // A click on a mark opens the editor's menu there, with the mark's dimension values as what the menu's
    // actions work on. The click must not reach the chart area, whose own handler closes the menu.
    const onMarkClick = useCallback(
        (mark: Record<string, unknown>, event: MouseEvent, origin?: MarkSource) => {
            if (GLOBAL_CONFIG.EMBEDED_MENU_LIST.length === 0 || vizStore.currentVis !== source) return;
            event.stopPropagation();
            runInAction(() => {
                vizStore.showEmbededMenu([event.clientX, event.clientY]);
                vizStore.setFilters(markFilters(mark));
                vizStore.updateSelectedMarkObject(mark as Record<string, string | number | undefined>);
                if (origin) markSources.set(vizStore.selectedMarkObject, origin);
            });
        },
        [vizStore, source]
    );

    if (route.to === 'classic' || route.to === 'dedicated') return <ObservedRenderer {...props} projectedChart={chart} computationFunction={computation} ref={innerHandle} />;
    if (route.to !== 'native') {
        return (
            <div className="w-full h-full relative overflow-auto" ref={container} data-testid="chart-not-drawn">
                {status === 'computing' && <LoadingLayer />}
                {route.to === 'notice' && <ChartNotice notice={route.notice} onRetry={retry} />}
            </div>
        );
    }
    const Native = worksheetRenderer.component;
    // Auto: value axes take the room the chart area has, member steps keep their size, and what does not fit scrolls.
    // Fixed: it fills a box of the chosen size, which the viewer can drag to resize.
    // Full: it fills the chart area.
    const size = props.overrideSize ?? chart.layout.size;
    const sheet = (
        <Native
            key={chart.visId}
            {...worksheet}
            onOpenChartSettings={props.onOpenChartSettings}
            colorScale={props.scales?.color}
            channelScales={props.scales}
            locale={i18n.language}
            fill={size.mode !== 'auto'}
            onMarkClick={onMarkClick}
        />
    );
    return (
        <div className={size.mode === 'fixed' ? 'w-full h-full relative overflow-auto' : 'w-full h-full relative'} ref={container}>
            {status === 'computing' && <LoadingLayer />}
            {size.mode === 'fixed' ? (
                <Resizable
                    className="border-primary border-2 max-h-screen max-w-[100vw]"
                    size={{ width: `${size.width}px`, height: `${size.height}px` }}
                    minWidth={120}
                    minHeight={120}
                    onResizeStop={(_event, _direction, _element, delta) => {
                        vizStore.setVisualLayout('size', { mode: 'fixed', width: size.width + delta.width, height: size.height + delta.height });
                    }}
                >
                    {sheet}
                </Resizable>
            ) : (
                sheet
            )}
        </div>
    );
});

export default observer(RendererSwitch);
