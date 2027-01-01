import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Worksheet, WorksheetValidationError, compileWorksheet, darkTheme, lightTheme, tableToCSV, type Computation, type QueryPayload, type Theme, type WorksheetHandle, type WorksheetWarning } from '@kanaries/worksheet-renderer';
import type { IChart } from '../../interfaces';
import type { NativeRendererProps, NativeUnsupported } from '../nativeTypes';
import { filterCacheKey } from '../../utils';
import { toWorkflow } from '../../utils/workflow';
import { chartToWorksheet, markFields } from './adapter';
import { composeWorkflow, drawnAtGrain, splitWorkflow } from './having';
import { ChartWarnings, omission, summarizeOmissions } from './warnings';
import { chartFormats } from './formats';
import { chartColorScale } from './colorScale';
import { chartChannelScales, scaleKey } from './channelScales';
import ChartNotice from '../chartNotice';
import { WorksheetActions } from './actions';

const padding = 8;
const initialHeight = 520;

/** Red, green, blue and alpha of a CSS rgb(), rgba() or #rrggbb color. Alpha is 1 where the color names none. */
function channels(color: string): [number, number, number, number] {
    const hex = /^#([0-9a-f]{6})$/i.exec(color.trim())?.[1];
    if (hex) return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), 1];
    const [r = 255, g = 255, b = 255, a = 1] = (color.match(/[\d.]+/g) ?? []).map(Number);
    return [r, g, b, a];
}
const isDark = (color: string) => { const [r, g, b] = channels(color); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.45; };
/** `top` painted over `bottom`, as one opaque color. The sheet's frozen headers must hide what scrolls under them. */
function over(top: string | undefined, bottom: string): string {
    if (!top) return bottom;
    const [r, g, b, a] = channels(top), under = channels(bottom);
    if (a <= 0) return bottom;
    return `rgb(${[r, g, b].map((v, i) => Math.round(v * a + under[i] * (1 - a))).join(', ')})`;
}

/**
 * The color of the surface the chart sits on: the first opaque background above it, through
 * shadow roots. The editor has no single value for this; its look comes from classes and
 * from the system setting. Until one is found, `fallback` stands in.
 */
function useSurface(host: RefObject<HTMLElement | null>, fallback: string): string {
    const [surface, setSurface] = useState<string>();
    useEffect(() => {
        const ancestors: Element[] = [];
        for (let node: Node | null = host.current; node; node = node.parentNode ?? (node as ShadowRoot).host ?? null) {
            if (node instanceof Element) ancestors.push(node);
        }
        const media = window.matchMedia('(prefers-color-scheme: dark)');
        const read = () => setSurface(ancestors.map((element) => getComputedStyle(element).backgroundColor).find((color) => channels(color)[3] > 0.9));
        read();
        // A theme switch shows up as a class or style change on some ancestor, or as a system change.
        const observer = new MutationObserver(read);
        for (const element of ancestors) observer.observe(element, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
        media.addEventListener('change', read);
        return () => { observer.disconnect(); media.removeEventListener('change', read); };
    }, [host]);
    return surface ?? fallback;
}

/**
 * The worksheet renderer inside the editor. The chart is mapped on every change and is
 * never rewritten. Filters and computed fields go through the editor's own workflow
 * builder; only the grouping step comes from the worksheet, which asks for one result
 * per grain it draws.
 */
function NativeWorksheet({ chart, fields, computation, colors, colorScale, channelScales, locale, fill, onError, handle, onStatusChange, onMarkClick, onOpenChartSettings }: NativeRendererProps) {
    const adapted = useMemo(() => chartToWorksheet(chart), [chart]);
    // In the fixed and full layout modes the whole sheet is scaled to the box the editor gives it. In the auto
    // mode only the value axes take up the room of the chart area, and a sheet that is too large scrolls.
    const spec = useMemo(() => adapted.spec && (fill ? { ...adapted.spec, fit: 'both' as const } : { ...adapted.spec, stretch: 'both' as const }), [adapted.spec, fill]);
    // Inline objects are commonly reconstructed by a host on each render.
    const appearance = colors.dark ? 'dark' : 'light';
    const scale = useMemo(() => chartColorScale(chart, spec, colorScale, appearance), [chart, spec, scaleKey(colorScale), appearance]);
    const resolve = useMemo(() => chartChannelScales(chart, channelScales, appearance), [
        chart, appearance, scaleKey(channelScales?.row), scaleKey(channelScales?.column),
        scaleKey(channelScales?.size), scaleKey(channelScales?.opacity),
        scaleKey(channelScales?.theta), scaleKey(channelScales?.radius),
    ]);
    const aggregated = chart.config.defaultAggregated;
    // Everything the editor would run before its own view step: row filters, computed fields, filters on
    // those. The aggregate expressions as it would send them. And what it would run after: filters on
    // aggregated values, which go into the worksheet's queries.
    const [around, aroundKey] = useMemo(() => {
        const steps = toWorkflow(chart.encodings.filters, fields, adapted.viewDimensions, adapted.viewMeasures, aggregated, 'none', chart.config.folds, undefined, chart.config.timezoneDisplayOffset);
        const around = splitWorkflow(steps);
        return [around, filterCacheKey(around)] as const;
    }, [chart, fields, adapted, aggregated]);
    // Compare workflows by key to avoid restarting queries on unrelated updates.
    // Send the original values so filters retain BigInt members through to the computation.
    const { run, requestFor } = useMemo(() => {
        const requestFor = (payload: QueryPayload) => ({ workflow: composeWorkflow(around, aggregated, payload), limit: payload.limit });
        const run: Computation = async payload => {
            const request = requestFor(payload);
            return request.workflow.length ? computation(request) : [];
        };
        return { run, requestFor };
    }, [aroundKey, aggregated, computation]);

    // Exports are of the whole sheet, not only the part scrolled into view. The CSV holds the query
    // result the marks are drawn from, with the values as stored.
    const sheet = useRef<WorksheetHandle>(null);
    useImperativeHandle(handle, () => {
        const ready = () => { if (!sheet.current) throw new Error('The chart is not drawn yet.'); return sheet.current; };
        return {
            exportSVG: async () => ready().exportSVG(),
            exportPNG: async () => ready().exportPNG(),
            exportGrid: async (mode) => ready().exportGrid(mode),
            exportCSV: () => ready().exportRecords().map(tableToCSV).join('\n\n'),
            size: () => ready().size(),
        };
    }, []);
    // Number and time formats from the chart settings, and the editor's language for everything they leave open.
    const { numberFormat, timeFormat, normalizedNumberFormat } = chart.layout.format ?? {};
    const written = useMemo(() => chartFormats({ numberFormat, timeFormat, normalizedNumberFormat }, locale), [numberFormat, timeFormat, normalizedNumberFormat, locale]);
    // Preserve the host diagnostics while also explaining dropped fields and settings in the chart area.
    const dropped = [...adapted.notes, ...written.problems].join(' ');
    useEffect(() => { if (dropped) console.info(`[worksheet renderer] ${dropped}`); }, [dropped]);
    const [omitted, setOmitted] = useState<readonly WorksheetWarning[]>([]);
    const [querying, setQuerying] = useState(true);
    const warnings = [...adapted.warnings, ...written.warnings, ...omitted.map(omission)];
    const focusSheet = useCallback(() => sheet.current?.focus?.({ preventScroll: true }), []);
    const frame = useRef<HTMLDivElement>(null);
    const ruler = useRef<HTMLDivElement>(null);
    const host = useRef<HTMLDivElement>(null);
    const surface = useSurface(host, colors.dark ? darkTheme.paper : lightTheme.paper);
    // The view paints the surface color itself, or the chart's own background over it, so it blends in.
    // Text and rules follow how bright that is; marks follow the editor's theme, primary color and palette.
    const theme = useMemo<Theme>(() => {
        const paper = over(colors.background, surface);
        const dark = isDark(paper);
        const base = dark ? darkTheme : lightTheme;
        // The theme's text and rule colors are made for the editor's own surface. On a background the user
        // set that is the other way round, light on dark or dark on light, they would not read, and the standard ones stay.
        const fits = dark === colors.dark;
        return {
            ...base, paper, mark: colors.primary,
            category: colors.category.length ? colors.category : base.category,
            ramp: colors.ramp.length ? colors.ramp : base.ramp,
            diverging: colors.diverging?.length ? colors.diverging : base.diverging,
            heatmap: colors.heatmap,
            ...(fits && colors.text ? { text: colors.text } : {}),
            ...(fits && colors.muted ? { muted: colors.muted } : {}),
            ...(fits && colors.line ? { line: colors.line } : {}),
            ...(fits && colors.grid ? { grid: colors.grid } : {}),
            ...colors.style,
        };
    }, [surface, colors]);
    const [{ height, exportSize }, setSize] = useState({ height: initialHeight, exportSize: { width: 0, height: initialHeight } });
    useLayoutEffect(() => {
        const element = host.current!, box = frame.current!, available = ruler.current!;
        // Only the on-screen worksheet shares its available space with the notices. The image fills
        // the frame's content box regardless of their presence, expansion or language.
        const minHeight = fill ? 60 : 160;
        const measure = () => {
            // In a content-sized host a percentage height on an empty element
            // resolves to zero. Keep the export budget stable when notes wrap,
            // while the actual sheet can still shrink to a few member rows.
            const bounded = available.clientHeight > 0;
            const fullHeight = bounded ? Math.max(minHeight, box.clientHeight - 2 * padding) : initialHeight;
            const height = Math.max(minHeight, bounded ? element.clientHeight : fullHeight - (element.offsetTop - padding));
            // offsetWidth includes room taken up by the host's own scrollbar in very short charts.
            const width = element.offsetWidth;
            setSize(prev => prev.height === height && prev.exportSize.height === fullHeight && prev.exportSize.width === width
                ? prev : { height, exportSize: { width, height: fullHeight } });
        };
        // List exports may read a freshly mounted chart before the first resize notification.
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        observer.observe(box);
        observer.observe(available);
        return () => observer.disconnect();
    }, [fill]);
    const { useSvg, showActions } = chart.layout;
    const renderer = useSvg ? 'svg' : 'canvas';
    return (
        <div ref={frame} style={{ position: 'relative', height: '100%', display: 'flex', flexDirection: 'column', padding: showActions ? `${padding}px 44px ${padding}px ${padding}px` : padding, color: theme.text, overflow: 'hidden', boxSizing: 'border-box' }}>
            {showActions && spec && <WorksheetActions key={'actions:' + chart.visId} sheet={sheet} spec={spec} renderer={renderer} />}
            {warnings.length > 0 && <ChartWarnings onReturnFocus={focusSheet} pending={querying && omitted.length > 0} warnings={warnings} onOpenChartSettings={onOpenChartSettings} />}
            <div ref={host} style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
                <div ref={ruler} aria-hidden style={{ float: 'left', width: 0, height: '100%' }} />
                {spec ? <Worksheet key={'sheet:' + chart.visId} ref={sheet} spec={spec} renderer={renderer} computation={run} colorScale={scale} channelScales={resolve} height={height} exportSize={exportSize.width ? exportSize : undefined} theme={theme} formats={written.formats} compact zoomable={chart.layout.interactiveScale}
                    renderColorError={(reason, retry) => <ChartNotice notice={{ state: 'failed', reason }} onRetry={retry} />}
                    onError={(message) => { if (message) onError(message); }}
                    onWarningsChange={(warnings) => {
                        const summary = summarizeOmissions(warnings);
                        setOmitted(summary);
                        for (const warning of summary) {
                            if (warning.code === 'axis-range-fallback') {
                                console.info(`[worksheet renderer] The ${warning.axis} axis range for ${warning.label} was ${warning.reason}. Used the natural category spacing in ${warning.count} pane(s).`);
                            } else if (warning.code === 'axis-slots-export') {
                                const format = warning.reason === 'png-svg' ? 'PNG and SVG' : warning.reason.toUpperCase();
                                console.info(`[worksheet renderer] The ${warning.axis} axis for ${warning.label} includes ${warning.count} empty slots and exceeds the ${format} export limit. Shorten the domain or filter the parent categories.`);
                            } else if (warning.code === 'axis-slots-omitted') {
                                console.info(`[worksheet renderer] The ${warning.axis} axis domain for ${warning.label} omitted ${warning.count} empty slots across facets. Use a smaller domain or filter the parent categories to show them.`);
                            } else if (warning.code === 'log-axis-omitted') {
                                console.info(`[worksheet renderer] The logarithmic ${warning.axis} axis for ${warning.label} omitted ${warning.count} ${warning.reason} value${warning.count === 1 ? '' : 's'}.`);
                            } else {
                                const reason = { missing: 'missing', 'invalid-number': 'invalid numeric', 'invalid-date': 'invalid date' }[warning.reason];
                                console.info(`[worksheet renderer] The ${warning.axis} axis for ${warning.label} omitted ${warning.count} ${reason} value${warning.count === 1 ? '' : 's'}.`);
                            }
                        }
                    }}
                    // The worksheet's own words for where it stands, in the editor's.
                    onStatusChange={(status) => {
                        setQuerying(status === 'querying');
                        onStatusChange?.(status === 'querying' ? 'computing' : status === 'drawing' ? 'rendering' : status);
                    }}
                    // What identifies the mark: its dimension values, as stored. Measures are left out, as an aggregated value is not a filter on rows.
                    onMarkClick={(selection, event, query) => onMarkClick?.(
                        markFields(selection.predicates, spec.fold), event, query && { request: requestFor(query.payload), box: query.box, path: query.path }
                    )}
                /> : null}
            </div>
        </div>
    );
}

// Says why a chart cannot be drawn here, before anything is mounted or queried: it does not map to a
// worksheet, or the worksheet does not compile. The editor shows the reason in the chart area.
function check(chart: IChart): NativeUnsupported | undefined {
    const { spec, error, message, empty, viewDimensions, viewMeasures } = chartToWorksheet(chart);
    if (!spec) return { reason: error ?? 'The chart does not map to a worksheet.', message, empty };
    try {
        const plan = compileWorksheet(spec);
        // A filter on an aggregated value holds at the grain of the editor's one query. A sheet that draws
        // from another grain would show marks the filter should have removed.
        const fields = [...chart.encodings.dimensions, ...chart.encodings.measures];
        const { having } = splitWorkflow(toWorkflow(chart.encodings.filters, fields, viewDimensions, viewMeasures, chart.config.defaultAggregated, 'none', chart.config.folds));
        if (having && !drawnAtGrain(plan, having.groupBy)) {
            const names = chart.encodings.filters.filter((f) => f.enableAgg && f.aggName && f.rule).map((f) => f.name);
            return { reason: `The filter on an aggregated value (${names.join(', ')}) applies to groups of rows, and this chart is not drawn from those groups.`,
                message: { key: 'aggregate_filter', values: { fields: names.join(', ') } } };
        }
    } catch (error) {
        if (error instanceof WorksheetValidationError) return { reason: error.message, message: { key: error.code } };
        return { reason: error instanceof Error ? error.message : String(error) };
    }
}
export const worksheetRenderer = { component: NativeWorksheet, check };
