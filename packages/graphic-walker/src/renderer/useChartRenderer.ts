import { datasetComputation, planDatasets } from '../utils/datasets';
import { getAllFields } from '../store/storeStateLib';
import { useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type ForwardedRef } from 'react';
import type { IChart, IComputationFunction, IRenderStatus, IThemeKey } from '../interfaces';
import type { IReactVegaHandler } from '../vis/react-vega';
import type { GWGlobalConfig } from '../vis/theme';
import { filterCacheKey } from '../utils';
import { download } from '../utils/save';
import type { NativeRendererColors, NativeRendererHandle } from './nativeTypes';
import { routeChart, type ChartRoute } from './route';
import { getColor, getTheme } from '../utils/useTheme';
import { installNativeExport } from './nativeHostExport';
import { useAppRootContext } from '@/components/appRoot';
import { themeContext } from '@/store/theme';
import { pieFacetsEnabled } from '../models/visSpec';
import { worksheetRenderer } from './native';

// The same default name the Vega renderer gives its downloads.
const defaultExportName = () => `gw chart ${Date.now() % 1_000_000}`.padStart(6, '0');
function saveDataURL(url: string, filename: string) {
    const anchor = document.createElement('a');
    anchor.download = filename;
    anchor.href = url;
    anchor.click();
}

/** Geometry callbacks and the editor's filter menu consume arrays of field values. */
export function markFilters(mark: Record<string, unknown>) {
    return Object.fromEntries(Object.entries(mark).map(([fid, value]) => [fid, [value]]));
}

/** Share the query plan, theme, routing and export lifetime between the editor
 * and a standalone preview. Each mounted chart owns its handles and status. */
export function useChartRenderer(
    source: IChart,
    computationFunction: IComputationFunction,
    vizThemeConfig: IThemeKey | GWGlobalConfig | undefined,
    ref: ForwardedRef<IReactVegaHandler>
) {
    const plan = useMemo(() => planDatasets(source), [source]);
    const { chart } = plan;
    const computation = useMemo(() => datasetComputation(plan, computationFunction), [plan, computationFunction]);
    const fields = useMemo(() => getAllFields(chart.encodings), [chart.encodings]);
    // The same resolution the Vega path does: theme preset, then the chart's primary color and palette on top.
    const mediaTheme = useContext(themeContext);
    const { primaryColor, colorPalette, background } = chart.layout;
    const colors = useMemo<NativeRendererColors>(() => {
        // The theme is a Vega config. What the native renderer can use of it is read out here, so that it
        // does not need to know that format. A setting that is not a plain color or number is left out.
        const config: any = getTheme({ vizThemeConfig, mediaTheme, primaryColor, colorPalette });
        const resolved = getColor(config);
        const plain = (value: unknown) => (typeof value === 'string' && value !== 'transparent' ? value : undefined);
        const amount = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
        const dash = config.axis?.gridDash;
        return {
            dark: mediaTheme === 'dark',
            primary: resolved.primaryColor,
            category: resolved.nominalPalette,
            ramp: resolved.quantitativePalette,
            diverging: resolved.divergingPalette,
            heatmap: resolved.heatmapPalette,
            background: background || undefined,
            text: plain(config.header?.labelColor) ?? plain(config.legend?.labelColor) ?? plain(config.text?.color),
            muted: plain(config.axis?.labelColor),
            line: plain(config.view?.stroke),
            grid: plain(config.axis?.gridColor),
            style: {
                font: plain(config.font),
                gridDash: Array.isArray(dash) && dash.length === 2 && dash.every((n: unknown) => typeof n === 'number') ? [dash[0], dash[1]] : undefined,
                lineWidth: amount(config.line?.strokeWidth),
                pointStrokeWidth: amount(config.point?.strokeWidth),
                pointFilled: config.point?.filled === true ? true : undefined,
                barRadius: amount(config.bar?.cornerRadiusEnd),
            },
        };
    }, [vizThemeConfig, mediaTheme, primaryColor, colorPalette, background]);
    // A chart that failed while it was queried or drawn shows the error until someone tries again, or until
    // its fields, filters, mark type, aggregation or data source change. Size and color changes keep the error.
    const { encodings, config } = chart;
    const facets = config.geoms[0] === 'arc' && pieFacetsEnabled(chart.layout);
    const shape = useMemo(() => filterCacheKey([encodings, config, facets]), [encodings, config, facets]);
    const [failed, setFailed] = useState<{ shape: string; source: IComputationFunction; reason: string }>();
    const onError = useCallback((reason: string) => setFailed({ shape, source: computationFunction, reason }), [shape, computationFunction]);
    const retry = useCallback(() => setFailed(undefined), []);
    useEffect(() => {
        // A child can report a synchronous model error on cached rows before this effect runs.
        // Discard only a previous chart's failure so revisiting that chart starts a fresh attempt.
        setFailed(previous => previous?.shape === shape && previous.source === computationFunction ? previous : undefined);
    }, [computationFunction, shape]);
    const planned = useMemo<ChartRoute>(() => plan.error
        ? { to: 'notice', notice: { state: 'unsupported', reason: plan.error } }
        : routeChart(chart, worksheetRenderer), [chart, plan.error]);
    const route: ChartRoute = planned.to === 'native' && failed?.shape === shape && failed.source === computationFunction
        ? { to: 'notice', notice: { state: 'failed', reason: failed.reason } }
        : planned;

    // Who answers the export buttons and the host: the worksheet renderer, the editor's own renderers,
    // or nobody while a notice or a blank area stands where the chart would be.
    const drawn: 'native' | 'classic' | 'nothing' = route.to === 'native' ? 'native' : route.to === 'classic' || route.to === 'dedicated' ? 'classic' : 'nothing';
    const nativeHandle = useRef<NativeRendererHandle>(null);
    const innerHandle = useRef<IReactVegaHandler>(null);
    const drawing = useRef(drawn);
    drawing.current = drawn;
    useImperativeHandle(ref, () => {
        // An export that cannot be made, such as one asked for while the chart is loading, saves nothing.
        const guarded = async (make: () => Promise<string>, save?: (data: string) => void): Promise<string[]> => {
            try {
                const data = await make();
                save?.(data);
                return [data];
            } catch (error) {
                console.error('[worksheet renderer] export failed:', error);
                return [];
            }
        };
        const fromNative: IReactVegaHandler = {
            getSVGData: () => guarded(() => nativeHandle.current!.exportSVG()),
            getCanvasData: () => guarded(() => nativeHandle.current!.exportPNG()),
            downloadSVG: (filename = defaultExportName()) => guarded(() => nativeHandle.current!.exportSVG(), (svg) => download(svg, `${filename}.svg`, 'image/svg+xml')),
            downloadPNG: (filename = defaultExportName()) => guarded(() => nativeHandle.current!.exportPNG(), (url) => saveDataURL(url, `${filename}.png`)),
        };
        // A chart that is not drawn has nothing to export. In particular it does not hand out what an earlier chart left behind.
        const pick = <K extends keyof IReactVegaHandler>(key: K): IReactVegaHandler[K] =>
            ((...args: [string?]) =>
                drawing.current === 'native'
                    ? fromNative[key](...args)
                    : drawing.current === 'classic'
                    ? innerHandle.current?.[key](...args) ?? Promise.resolve([])
                    : Promise.resolve([])) as IReactVegaHandler[K];
        return { getSVGData: pick('getSVGData'), getCanvasData: pick('getCanvasData'), downloadSVG: pick('downloadSVG'), downloadPNG: pick('downloadPNG') };
    }, []);
    const chartName = chart.name;
    // Where the chart stands, for the loading layer here and for the host's render status.
    const appRoot = useAppRootContext();
    const [status, setStatus] = useState<IRenderStatus>('idle');
    const onStatusChange = useCallback(
        (next: IRenderStatus) => {
            setStatus(next);
            appRoot.current?.updateRenderStatus(next);
        },
        [appRoot]
    );
    const container = useRef<HTMLDivElement>(null);
    const hosted = drawn !== 'classic';
    useEffect(() => {
        if (!hosted) return;
        // The host's exportChart is answered from here also while nothing is drawn. It then reports a chart without images.
        const ctx = appRoot.current;
        return ctx ? installNativeExport(ctx, { handle: nativeHandle, container, title: chartName ?? '' }) : undefined;
    }, [hosted, appRoot, chartName]);
    useEffect(() => {
        if (!hosted) return;
        // The editor's own renderers start from a clean state when they take over. Between two charts that are
        // both answered from here the status is left alone: the sheet goes on reporting it, and a sheet that
        // was loading one chart and now loads the next has nothing new to say.
        return () => {
            setStatus('idle');
            appRoot.current?.updateRenderStatus('idle');
        };
    }, [hosted, appRoot]);
    // Empty charts are idle; unsupported or failed charts report an error and export no image.
    const standing: IRenderStatus | undefined = route.to === 'notice' ? 'error' : route.to === 'blank' ? 'idle' : undefined;
    useEffect(() => {
        if (standing) onStatusChange(standing);
    }, [standing, onStatusChange, chartName]);
    return {
        route, retry, container, status, drawing, drawn, innerHandle,
        worksheet: { chart, fields, computation, colors, onError, handle: nativeHandle, onStatusChange },
    };
}
