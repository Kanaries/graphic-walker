import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { parse, View } from 'vega';
import { withChannelScales } from './channels';
import { darkTheme, lightTheme, withColorScale, type Theme } from './color';
import { compileWorksheet, executePlan } from './compiler';
import { planQueryKey } from './keys';
import { defaultFont, legendPinned, setTextMeasure } from './layout';
import { englishLegend, type Formats } from './formats';
import { buildModel, markQuery, type Zoom } from './model';
import { withoutAxis, axesAt, panned, withRange, zoomed } from './zoom';
import { buildScene, type Primitive, type Scene } from './scene';
import { exportVegaSpec, sceneData, vegaSpec } from './vegaBackend';
import { WorksheetExportError, worksheetImage, worksheetImageGrid, worksheetImageScene, worksheetImageSize, type WorksheetImageGrid } from './imageExport';
import { resultTables, type ResultTable } from './export';
import type { ColorSource, Computation, MarkQuery, Row, ScaleResolver, Selection, WorksheetSpec, WorksheetWarning } from './types';

export interface WorksheetHandle {
    /** Return keyboard focus to the scrollable chart after a nearby control closes. */
    focus?(options?: FocusOptions): void;
    /** The whole sheet, not only the part in the window, with headers, axes and legend. */
    exportSVG(): Promise<string>;
    /**
     * The whole sheet as a PNG data URL, at `scale` device pixels per CSS pixel. A sheet too
     * large for a canvas at that scale is drawn at the largest scale that fits.
     */
    exportPNG(scale?: number): Promise<string>;
    /** A standalone Vega spec of the whole sheet, without the records used for interaction. */
    exportVega(): ReturnType<typeof exportVegaSpec>;
    /** The complete sheet plus one image for every row and column branch pair. */
    exportGrid(mode: 'svg' | 'data-url'): Promise<WorksheetImageGrid>;
    /** The records behind the marks, one table per query that is drawn. */
    exportRecords(): ResultTable[];
    /** Size of the whole sheet in CSS px, which is the size of an exported SVG. */
    size(): { width: number; height: number };
}
/**
 * querying: results are on their way; the last sheet stays on screen, faded and inert.
 * drawing: results are in and the sheet is being painted. idle: what is on screen is current.
 */
export type WorksheetStatus = 'querying' | 'drawing' | 'idle' | 'error';
export interface WorksheetProps {
    spec: WorksheetSpec;
    /** Live Vega renderer. Image exports are independent of this choice. */
    renderer?: 'canvas' | 'svg';
    computation: Computation;
    /** A palette or a function of the color field's values in query order. */
    colorScale?: ColorSource;
    /** Resolve position, size, opacity and polar scales without changing the query. */
    channelScales?: ScaleResolver;
    /** A palette error can be corrected or retried without remounting the sheet or repeating its query. */
    renderColorError?: (message: string, retry: () => void) => React.ReactNode;
    /**
     * Upper bound of the scroll window. A shorter worksheet takes only the height it needs. A sheet
     * that is fitted or stretched in height takes all of it.
     */
    height?: number;
    /** Available chart area before host controls take up space. Image exports default to the live chart size. */
    exportSize?: { width: number; height: number };
    /** Called with every selected mark. Click selects one, Ctrl or Cmd click adds or removes, a click on empty space or Escape clears. */
    onSelectionChange?: (selections: Selection[]) => void;
    /**
     * Called with the mark under a plain click, after the sheet's own selection, and with the DOM
     * event, whose position places a menu and whose propagation the host may stop.
     */
    onMarkClick?: (selection: Selection, event: MouseEvent, query?: MarkQuery) => void;
    onStatusChange?: (status: WorksheetStatus) => void;
    /** Data-dependent omissions in the current sheet. An empty list clears earlier warnings. */
    onWarningsChange?: (warnings: readonly WorksheetWarning[]) => void;
    /**
     * Lets the viewer zoom and pan the value axes: the wheel zooms around the pointer, a drag
     * pans, a double click returns every axis to the range the data asks for. Every pane that
     * shares an axis range moves together. Over a zoomable pane the wheel no longer scrolls.
     */
    zoomable?: boolean;
    /** How numbers, dates and the sheet's own words are written. Keep the object the same between renders while nothing in it changes. */
    formats?: Formats;
    /**
     * Called when the sheet cannot be drawn: the spec does not compile, a query fails, or the data
     * does not fit, with the message shown in its place. Called with '' once it draws again.
     */
    onError?: (message: string) => void;
    /** Surface, text, rule and mark colors. Pass the host's own surface color as `paper` so the sheet blends in, and its palette so marks match its other charts. */
    theme?: 'light' | 'dark' | Theme;
    /**
     * Draws nothing but the chart: no status line, no frame around the scroll area and no
     * panel listing the selected records. For hosts that already provide that chrome.
     */
    compact?: boolean;
}
// Header widths and label truncation use the same font the canvas draws with.
if (typeof document !== 'undefined') {
    const context = document.createElement('canvas').getContext('2d');
    if (context) setTextMeasure((text, fontSize, fontWeight, font) => {
        context.font = `${fontWeight} ${fontSize}px ${font || defaultFont}`;
        return context.measureText(text).width;
    });
}
// Cap row headers at about 40% of the window. Quantize so dragging the
// window edge doesn't rebuild the header layout on every pixel.
const headerLimit = (width: number) => Math.max(96, Math.round(width * 0.4 / 24) * 24);
const emptyScene = (background: string): Scene => ({ width: 1, height: 1, items: [], visiblePanes: 0, background, legend: 'none', body: { x0: 0, y0: 0, x1: 0, y1: 0 } });
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function VegaViewport({ scene, renderer, zoomable, onClick, onPainted }: { scene: Scene; zoomable: boolean; renderer: 'canvas' | 'svg'; onClick: (item: Primitive | undefined, additive: boolean, event: MouseEvent) => void; onPainted?: () => void }) {
    const host = useRef<HTMLDivElement>(null);
    const tip = useRef<HTMLDivElement>(null);
    const instance = useRef<View | null>(null);
    // Undefined means no touch. Null means a rejected gesture whose browser
    // click must not be mistaken for a click on the empty canvas.
    const tap = useRef<{ x: number; y: number; datum?: Primitive } | null | undefined>(undefined);
    const click = useRef(onClick);
    click.current = onClick;
    const painted = useRef(onPainted);
    painted.current = onPainted;
    const [error, setError] = useState('');
    const description = `Worksheet chart, ${scene.visiblePanes} visible ${scene.visiblePanes === 1 ? 'pane' : 'panes'}.`;
    useEffect(() => {
        // Vega writes the host's ARIA attributes during initialize, even if the
        // pane count stayed the same across a change of renderer.
        const view = new View(parse(vegaSpec(emptyScene(scene.background), renderer)), { renderer })
            .description(description).initialize(host.current!);
        instance.current = view;
        tap.current = undefined;
        // On canvas, pointerout clears the hovered mark before a touch's
        // compatibility click arrives. Retain Vega's touch pick for that
        // click only. Scrolling, cancellation and new gestures invalidate it.
        const touchPick = (point: MouseEvent | Touch) => {
            const picked = tap.current;
            return picked && Math.hypot(point.clientX - picked.x, point.clientY - picked.y) < 4 ? picked : undefined;
        };
        if (renderer === 'canvas') {
            const cancel = () => { tap.current = null; };
            view.addEventListener('pointerdown', () => { tap.current = undefined; });
            view.addEventListener('touchstart', (event, item) => {
                const { touches } = event as TouchEvent;
                tap.current = touches.length === 1
                    ? { x: touches[0].clientX, y: touches[0].clientY, datum: item?.datum as Primitive | undefined }
                    : null;
            });
            view.addEventListener('touchmove', event => {
                const { touches } = event as TouchEvent;
                if (touches.length !== 1 || !touchPick(touches[0])) cancel();
            });
            view.addEventListener('touchcancel', cancel);
        }
        view.addEventListener('click', (event, item) => {
            const mouse = event as MouseEvent;
            const wasTouch = tap.current !== undefined;
            const picked = touchPick(mouse);
            tap.current = undefined;
            if (wasTouch && !picked) return;
            const datum = picked ? picked.datum : item?.datum as Primitive | undefined;
            click.current(datum, mouse.ctrlKey || mouse.metaKey, mouse);
        });
        // The tooltip follows the pointer and is moved without a React render.
        const hide = () => { if (tip.current) tip.current.style.visibility = 'hidden'; };
        view.addEventListener('mousemove', (event, item) => {
            const box = tip.current, text = (item?.datum as Primitive | undefined)?.tooltip;
            if (!box || !text) return hide();
            if (box.textContent !== text) box.textContent = text;
            const area = host.current!.getBoundingClientRect();
            const x = (event as MouseEvent).clientX - area.left, y = (event as MouseEvent).clientY - area.top;
            // Flip to the other side of the pointer near the right and bottom edges.
            box.style.left = `${x + 14 + box.offsetWidth > area.width ? Math.max(0, x - 14 - box.offsetWidth) : x + 14}px`;
            box.style.top = `${y + 16 + box.offsetHeight > area.height ? Math.max(0, y - 12 - box.offsetHeight) : y + 16}px`;
            box.style.visibility = 'visible';
        });
        view.addEventListener('mouseout', hide);
        return () => { instance.current = null; view.finalize(); };
    }, [renderer]);
    useEffect(() => {
        let active = true;
        const view = instance.current;
        // What was under the pointer may have moved or gone; the next pointer move brings the tooltip back.
        if (tap.current) tap.current = null;
        if (tip.current) tip.current.style.visibility = 'hidden';
        if (view) {
            view.description(description).width(scene.width).height(scene.height).background(scene.background);
            for (const [name, values] of sceneData(scene, renderer)) view.data(name, values);
            // The callback of the render this scene came from, so a host learns which sheet is now on screen.
            const notify = painted.current;
            void view.runAsync().then(() => { if (active) { setError(''); notify?.(); } }, reason => { if (active) setError(message(reason)); });
        }
        return () => { active = false; };
    }, [scene, renderer]);
    return <div style={{ position: 'relative', width: scene.width, height: scene.height }}>
        {/* Inline SVG and canvas baselines must not add a line gap below a fitted scene. */}
        <div ref={host} role="graphics-document" style={{ lineHeight: 0, ...(zoomable ? { userSelect: 'none', WebkitUserSelect: 'none' } : {}) }} aria-label={description} />
        <div ref={tip} role="tooltip" style={{ position: 'absolute', left: 0, top: 0, visibility: 'hidden', maxWidth: 360, whiteSpace: 'pre-line', background: '#172033', color: '#fff', borderRadius: 6, padding: '8px 12px', fontSize: 12, lineHeight: 1.5, pointerEvents: 'none', zIndex: 1 }} />
        {error ? <div role="alert">{error}</div> : null}
    </div>;
}

function selectionText(selection: ReadonlyMap<string, Selection>): string {
    const data = [...selection.values()].map(s => ({ predicates: s.predicates, values: s.values }));
    return JSON.stringify(data, function (key, value) {
        const raw = this[key];
        if (typeof raw === 'bigint') return `BigInt(${raw})`;
        return typeof value === 'string' && /^(BigInt|String)\(/.test(value) ? `String(${value})` : value;
    }, 2);
}

export const Worksheet = forwardRef<WorksheetHandle, WorksheetProps>(function Worksheet({ spec, renderer = 'canvas', computation, colorScale, channelScales, renderColorError, height = 570, exportSize, onSelectionChange, onMarkClick, onStatusChange, onWarningsChange, onError, formats, zoomable = false, theme: themeProp = 'light', compact = false }, ref) {
    const theme = useMemo<Theme>(() => themeProp === 'light' ? lightTheme : themeProp === 'dark' ? darkTheme : themeProp,
        [typeof themeProp === 'string' ? themeProp : JSON.stringify(themeProp)]);
    const compiled = useMemo(() => {
        try {
            const plan = compileWorksheet(spec);
            return { plan, queryKey: planQueryKey(plan), error: '' };
        } catch (error) {
            return { plan: undefined, queryKey: '', error: message(error) };
        }
    }, [spec]);
    const { queryKey } = compiled;
    const latestPlan = useRef(compiled.plan);
    latestPlan.current = compiled.plan;
    const [cached, setResult] = useState<{ key: string; computation: Computation; data?: Map<string, Row[]>; error?: string }>();
    // Host filters, joins and data sources can change without changing the worksheet payload.
    // Never build the next chart from rows returned by the previous computation.
    const result = cached?.computation === computation ? cached : undefined;
    const [pending, setPending] = useState(false);
    // Keep the last sheet mounted, faded and inert from the first render of a new
    // request. Waiting for the effect would briefly collapse the scroll surface.
    const loading = pending || Boolean(compiled.plan && result?.key !== queryKey);
    const [selection, setSelection] = useState<ReadonlyMap<string, Selection>>(new Map());
    const notify = useRef(onSelectionChange);
    notify.current = onSelectionChange;
    const current = useRef(selection);
    current.current = selection;
    const select = (next: ReadonlyMap<string, Selection>) => { current.current = next; setSelection(next); notify.current?.([...next.values()]); };
    // A chart edit can keep the same query while changing which records
    // identify a box or a line. Ignore appearance changes, including widths.
    const grouped = spec.mark === 'boxplot' || spec.mark === 'line' || spec.views?.some(row => row.some(v => v.mark === 'line'));
    const selectionGroups = grouped ? JSON.stringify([
        spec.mark, spec.views?.map(row => row.map(v => [v.mark, v.tooltipOnly])),
        spec.rows, spec.columns, spec.color, spec.size, spec.opacity, spec.detail, spec.shape, spec.text,
        Object.values(spec.instances).map(f => [f.id, f.field, f.aggregate, f.display, f.scale, f.timeUnit, f.timeOffset]),
    ]) : '';
    useEffect(() => { if (current.current.size) select(new Map()); }, [selectionGroups]);
    // Axis ranges the viewer zoomed or panned to. They belong to one set of queries and go when it changes.
    const [zoom, setZoom] = useState<Zoom>({});
    useEffect(() => setZoom({}), [queryKey]);
    useEffect(() => { if (!zoomable) setZoom({}); }, [zoomable]);
    useEffect(() => {
        const plan = latestPlan.current;
        if (!plan) { setPending(false); setResult(undefined); return; }
        const controller = new AbortController();
        setPending(true);
        // Marks of the previous result may not exist in the next one.
        if (current.current.size) select(new Map());
        void executePlan(plan, computation, controller.signal).then(data => {
            if (!controller.signal.aborted) { setResult({ key: queryKey, computation, data }); setPending(false); }
        }, error => {
            if (!controller.signal.aborted) { setResult({ key: queryKey, computation, error: message(error) }); setPending(false); }
        });
        return () => controller.abort();
    }, [queryKey, computation]);
    const scrollHost = useRef<HTMLDivElement>(null);
    // `outer` is the width of the window with a vertical scroll bar counted in, `bar` how thick a scroll bar is.
    const [viewport, setViewport] = useState({ x: 0, y: 0, width: 800, height, outer: 800, bar: 0, horizontal: 0 });
    // Only a fitted or stretched axis makes the layout depend on the window size.
    const fit = compiled.plan?.spec.fit;
    const fitHeight = fit === 'height' || fit === 'both';
    const stretch = fit ? undefined : compiled.plan?.spec.stretch;
    // A stretched sheet decides for itself where scroll bars come, so it is told the window without them.
    const layoutWidth = (outer: number, content: number) => stretch ? outer : fit === 'width' || fit === 'both' ? content : 0;
    const targetWidth = layoutWidth(viewport.outer, viewport.width);
    const layoutHeight = (size: number) => stretch ? size - (compact ? 0 : 2) : fitHeight ? size - 2 : 0;
    // Reserving the link bar changes tick density and the width of the y
    // labels. Keep the reservation for this host size and query so that a
    // narrower set of ticks cannot immediately switch the bar off again.
    // Keep it across zoom and pan frames too, so a horizontal drag cannot
    // briefly give the Y axis the space used by the legend links.
    const legendSpace = useMemo(() => ({ height: Math.min(24, Math.floor(height / 4)) }),
        [height, viewport.outer, viewport.bar, compact, result, compiled.plan, theme.font, formats]);
    const [reserved, reserve] = useState<typeof legendSpace>();
    const legendBar = reserved === legendSpace ? legendSpace.height : 0;
    const targetHeight = layoutHeight(height - legendBar);
    // Fit uses the client width, so a vertical bar is already accounted for.
    // The height target already leaves two pixels even on a borderless host.
    const scrollbar = stretch ? viewport.bar : fitHeight ? Math.max(0, viewport.horizontal - (compact ? 2 : 0)) : 0;
    const [header, setHeader] = useState<{ space: typeof legendSpace; width: number }>();
    const headerWidth = Math.min(headerLimit(viewport.width), header?.space === legendSpace ? header.width : Infinity);
    // Resolve once per result and scale setting, independently of layout and zoom.
    const [colorAttempt, retryColor] = useState(0);
    const colored = useMemo(() => {
        if (!compiled.plan || result?.key !== queryKey || !result.data) return undefined;
        try {
            const plan = withChannelScales(compiled.plan, result.data, channelScales);
            return { plan: withColorScale(plan, result.data, colorScale), error: '' };
        }
        catch (error) { return { plan: undefined, error: message(error) }; }
    }, [compiled.plan, result, queryKey, colorScale, channelScales, colorAttempt]);
    // Editing a fixed range does not change the query. Compare the resolved
    // bounds per shelf so an equivalent inline callback preserves both zooms.
    const settings = (shelf: 'rows' | 'columns') => {
        const plan = colored?.plan;
        const saved = spec.scales?.[shelf];
        // Only continuous positions zoom. A category list can be large, or
        // contain BigInt values returned by a custom computation.
        return JSON.stringify(plan?.[shelf].map(({ position }) =>
            position?.display === 'continuous' ? plan.axisScales?.[position.id] ?? saved : undefined
        ));
    };
    const xSettings = settings('columns'), ySettings = settings('rows');
    const lastSettings = useRef({ x: xSettings, y: ySettings });
    useEffect(() => {
        // A failed callback temporarily has no plan. A retry with the same
        // bounds should return the viewer to the same part of their chart.
        if (!xSettings || !ySettings) return;
        const { x, y } = lastSettings.current;
        lastSettings.current = { x: xSettings, y: ySettings };
        if (x !== xSettings) setZoom(current => withoutAxis(current, 'x'));
        if (y !== ySettings) setZoom(current => withoutAxis(current, 'y'));
    }, [xSettings, ySettings]);
    // A palette change can repaint the same result without starting a new
    // rendering/idle cycle. Hosts may create an inline palette on each status.
    const layout = useMemo(() => ({
        plan: compiled.plan, result, target: { width: targetWidth, height: targetHeight, headerWidth, font: theme.font, scrollbar }, formats, zoom,
    }), [compiled.plan, result, targetWidth, targetHeight, scrollbar, headerWidth, formats, zoom, theme.font]);
    const built = useMemo(() => {
        if (!colored?.plan || !layout.result?.data) return undefined;
        try { return { model: buildModel(colored.plan, layout.result.data, layout.target, layout.formats, layout.zoom), error: '' }; }
        catch (error) { return { model: undefined, error: message(error) }; }
    }, [colored, layout]);
    const fresh = built?.model;
    // While the next result is on its way the last sheet stays up, so a change of fields does not blank the chart.
    const last = useRef(fresh);
    if (fresh) last.current = fresh;
    const model = fresh ?? (loading ? last.current : undefined);
    // With an overflowing legend, link to the first block of each channel.
    // The links navigate the same scene the viewer can scroll with the keyboard.
    const links = useMemo(() => model?.legends.filter((block, i, all) => !i || all[i - 1].channel !== block.channel), [model]);
    const tooWide = model && model.width > viewport.width + .5;
    const horizontal = fitHeight ? viewport.horizontal : viewport.bar;
    const room = height - (compact ? 0 : 2) - (tooWide ? horizontal : 0);
    // A temporary vertical bar can disappear when the fit accounts for the
    // horizontal one. Do not latch legend links based on that narrower width.
    const fitsHeight = fitHeight && model && model.height <= room - legendBar + .5;
    const narrow = model && !legendPinned(model, fitsHeight ? viewport.outer : viewport.width);
    const clipped = model && model.legendHeight > room;
    const linkHeight = links?.length && (narrow || clipped || legendBar) ? legendSpace.height : 0;
    // A vertical bar can shrink the rounded header cap by more than the
    // width it costs. If that resolves an overflow seen at the full width,
    // keep the smaller cap for this layout and reconsider the legend links.
    const overflowed = useRef<{ space: typeof legendSpace; header: number } | undefined>(undefined);
    const legendSize = useRef('');
    useEffect(() => {
        if (!fresh) return;
        // An inline palette can change on every status notification. Only a
        // change in the space its legend occupies invalidates a previous fit.
        const size = `${fresh.frame.right}x${fresh.legendHeight}`;
        const changed = legendSize.current !== size;
        legendSize.current = size;
        if (changed && (header?.space === legendSpace || reserved === legendSpace)) {
            overflowed.current = undefined;
            setHeader(undefined);
            reserve(undefined);
            return;
        }
        const actual = fresh.frame.left - fresh.frame.yAxisWidth;
        if (fitHeight && viewport.width === viewport.outer) overflowed.current = tooWide ? { space: legendSpace, header: actual } : undefined;
        // A shorter scale can shrink Y ticks without shrinking any headers.
        // Only release once, and only when the headers themselves got smaller.
        if (overflowed.current?.space === legendSpace && header?.space !== legendSpace && fitsHeight && !tooWide && actual < overflowed.current.header) {
            overflowed.current = undefined;
            setHeader({ space: legendSpace, width: headerWidth });
            reserve(undefined);
        } else if (linkHeight) reserve(legendSpace);
    }, [fitHeight, fresh, viewport.width, viewport.outer, header, reserved, headerWidth, tooWide, fitsHeight, linkHeight, legendSpace]);
    // A fitted host keeps its full height even with a thick custom scrollbar.
    const hostHeight = !model || (fitHeight && model.panes.length) ? height - linkHeight : Math.min(height - linkHeight, model.height + 18);
    useEffect(() => {
        const host = scrollHost.current!;
        // The thickness of a scroll bar here, read off a box that always shows one. Zero where bars lie over the content.
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;visibility:hidden;width:80px;height:80px;overflow:scroll';
        host.parentNode!.appendChild(probe);
        const bar = probe.offsetWidth - probe.clientWidth;
        probe.remove();
        let outer: number;
        const read = () => setViewport(v => {
            const horizontal = Math.max(0, host.offsetHeight - host.clientHeight - host.clientTop * 2);
            const next = { x: host.scrollLeft, y: host.scrollTop, width: host.clientWidth, height: host.clientHeight, outer, bar, horizontal };
            return next.x === v.x && next.y === v.y && next.width === v.width && next.height === v.height && next.outer === v.outer
                && next.bar === v.bar && next.horizontal === v.horizontal ? v : next;
        });
        // A one-pixel border can be fractional at non-integer display scales.
        // Subtract both borders before rounding to match the client width.
        const resize = (entry?: ResizeObserverEntry) => {
            const style = getComputedStyle(host);
            outer = Math.round((entry?.borderBoxSize?.[0]?.inlineSize ?? host.offsetWidth)
                - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth));
            read();
        };
        const observer = new ResizeObserver(([entry]) => resize(entry));
        observer.observe(host);
        resize();
        let frame = 0;
        const scroll = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(read); };
        host.addEventListener('scroll', scroll, { passive: true });
        return () => { observer.disconnect(); cancelAnimationFrame(frame); host.removeEventListener('scroll', scroll); };
    }, []);
    // The scroll range can shrink when the worksheet changes; the browser clamps the offsets without a scroll event.
    useEffect(() => {
        const host = scrollHost.current!;
        setViewport(v => v.x === host.scrollLeft && v.y === host.scrollTop ? v : { ...v, x: host.scrollLeft, y: host.scrollTop });
    }, [model, hostHeight]);
    const selected = useMemo(() => new Set(selection.keys()), [selection]);
    const scene = useMemo(() => model ? buildScene(model, viewport, { selected, theme }) : emptyScene(theme.paper), [model, viewport, selected, theme]);
    useImperativeHandle(ref, () => {
        // Relayout lazily once for exports. model.plan already contains the resolved host color
        // scale, so sizing and downloading never rerun a query or call the host's scale function.
        // The on-screen legend links and chart notices are navigation controls.
        // Neither should consume any of the exported chart's height.
        const sameSize = !exportSize || (exportSize.width === viewport.outer && exportSize.height === height && !legendBar);
        let imageModel = sameSize ? model : undefined;
        const ready = () => {
            if (!model || loading || result?.key !== queryKey || !result.data) throw new WorksheetExportError('pending', 'Wait for the worksheet query to finish.');
            if (!imageModel && exportSize) {
                // A vertical scrollbar caused by the controls disappears at the full height.
                // Keep its width only when the sheet itself (e.g. a tall legend) still overflows.
                const bar = model.height > exportSize.height ? viewport.outer - viewport.width : 0;
                const content = exportSize.width - bar;
                const target = { ...layout.target, width: layoutWidth(exportSize.width, content), height: layoutHeight(exportSize.height), headerWidth: headerLimit(content) };
                imageModel = buildModel(model.plan, result.data, target, formats, zoom);
            }
            return { model: imageModel ?? model, data: result.data };
        };
        return {
            focus: options => scrollHost.current?.focus(options),
            async exportSVG() {
                return (await worksheetImage(ready().model, theme, 'svg')).data;
            },
            async exportPNG(scale) {
                return (await worksheetImage(ready().model, theme, 'data-url', scale)).data;
            },
            async exportGrid(mode) {
                const { model, data } = ready();
                return worksheetImageGrid(model, data, theme, mode, formats, zoom);
            },
            exportVega: () => exportVegaSpec(worksheetImageScene(ready().model, theme)),
            exportRecords() {
                if (!model || !compiled.plan || loading || result?.key !== queryKey || !result.data) throw new WorksheetExportError('pending', 'Wait for the worksheet query to finish.');
                return resultTables(compiled.plan, result.data);
            },
            size() {
                return worksheetImageSize(ready().model, theme);
            },
        };
    }, [model, loading, theme, compiled.plan, result, queryKey, formats, zoom, layout, exportSize, height, legendBar, viewport.outer, viewport.width, compact]);
    const error = compiled.error || colored?.error || built?.error || (result?.key === queryKey ? result.error : '');
    const [painted, setPainted] = useState<typeof layout>();
    const status: WorksheetStatus = error ? 'error' : loading ? 'querying' : fresh && painted !== layout ? 'drawing' : 'idle';
    const reportStatus = useRef(onStatusChange);
    reportStatus.current = onStatusChange;
    useEffect(() => { reportStatus.current?.(status); }, [status]);
    // Keep the last report while a new query is pending. The faded previous
    // sheet can still be visible, but only the new result can change the report.
    const reportedWarnings = useRef<string>('');
    useEffect(() => {
        if (loading || !onWarningsChange) return;
        const warnings = fresh?.warnings ?? [];
        const key = JSON.stringify(warnings);
        if (reportedWarnings.current === key) return;
        reportedWarnings.current = key;
        onWarningsChange(warnings);
    }, [loading, fresh, onWarningsChange]);
    const markClick = useRef(onMarkClick);
    markClick.current = onMarkClick;

    // Zooming and panning. The listeners read the latest sheet through a ref, so they are attached once.
    const surface = useRef<HTMLDivElement>(null);
    const live = useRef({ model, scene, viewport, zoom });
    live.current = { model, scene, viewport, zoom };
    useEffect(() => {
        const element = surface.current;
        if (!zoomable || !element) return;
        const at = (event: MouseEvent) => {
            const { model, scene, viewport } = live.current;
            if (!model) return {};
            const area = element.getBoundingClientRect();
            return axesAt(model, scene.body, viewport, event.clientX - area.left, event.clientY - area.top);
        };
        // Several wheel or move events between two frames are folded into one rebuild of the sheet.
        let pending: Zoom | undefined, frame = 0;
        const apply = (change: (zoom: Zoom) => Zoom) => {
            pending = change(pending ?? live.current.zoom);
            if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (pending) setZoom(pending); pending = undefined; });
        };
        const wheel = (event: WheelEvent) => {
            const axes = at(event);
            if (!axes.x && !axes.y) return;
            // The wheel belongs to the axes here; elsewhere it still scrolls the sheet.
            event.preventDefault();
            const factor = Math.exp(event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0015));
            apply(zoom => {
                let next = zoom;
                for (const axis of [axes.x, axes.y]) {
                    if (!axis) continue;
                    // An axis without an entry shows the range the data asks for.
                    const { key, full, domain } = axis.leaf.scale!;
                    next = withRange(next, axis.leaf, zoomed(axis.leaf, next[key!] ?? full ?? domain, axis.t, factor));
                }
                return next;
            });
        };
        let drag: { x: number; y: number; axes: ReturnType<typeof at>; from: { x?: readonly [number, number]; y?: readonly [number, number] }; moved: boolean } | undefined;
        let swallow = false;
        const down = (event: PointerEvent) => {
            if (event.button !== 0) return;
            const axes = at(event);
            swallow = false;
            if (axes.x || axes.y) drag = { x: event.clientX, y: event.clientY, axes, from: { x: axes.x?.leaf.scale!.domain, y: axes.y?.leaf.scale!.domain }, moved: false };
        };
        const move = (event: PointerEvent) => {
            if (!drag) return;
            const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
            if (!drag.moved && Math.hypot(dx, dy) < 4) return;
            drag.moved = true;
            const { axes, from } = drag;
            apply(zoom => {
                let next = zoom;
                if (axes.x && from.x) next = withRange(next, axes.x.leaf, panned(axes.x.leaf, from.x, dx));
                // Screen y runs down, values run up.
                if (axes.y && from.y) next = withRange(next, axes.y.leaf, panned(axes.y.leaf, from.y, -dy));
                return next;
            });
        };
        const up = () => { swallow = Boolean(drag?.moved); drag = undefined; };
        const cancel = () => { swallow = false; drag = undefined; };
        // The click that ends a drag must not select the mark under it.
        const click = (event: MouseEvent) => { if (swallow) { event.stopPropagation(); swallow = false; } };
        const reset = (event: MouseEvent) => { const axes = at(event); if ((axes.x || axes.y) && Object.keys(live.current.zoom).length) setZoom({}); };
        element.addEventListener('wheel', wheel, { passive: false });
        element.addEventListener('pointerdown', down);
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', cancel);
        element.addEventListener('click', click, true);
        element.addEventListener('dblclick', reset);
        return () => {
            cancelAnimationFrame(frame);
            element.removeEventListener('wheel', wheel);
            element.removeEventListener('pointerdown', down);
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', cancel);
            element.removeEventListener('click', click, true);
            element.removeEventListener('dblclick', reset);
        };
    }, [zoomable]);
    const legend = model?.format.words.legend ?? englishLegend;
    const jump = (offset?: number) => {
        const host = scrollHost.current;
        if (!host || !model) return;
        if (narrow) host.scrollLeft = offset === undefined ? 0 : model.width - Math.max(model.frame.right, viewport.width);
        host.scrollTop = offset ?? 0;
        host.focus({ preventScroll: true });
    };
    const report = useRef(onError);
    report.current = onError;
    const localError = colored?.error && renderColorError;
    const reportedError = localError ? '' : error;
    useEffect(() => { report.current?.(reportedError || ''); }, [reportedError]);
    return <div style={{ position: 'relative', color: theme.text, fontFamily: 'system-ui, sans-serif', fontSize: 13 }}>
        {/* Compact hosts still get the status, for screen readers and tests, without it taking space. */}
        <div aria-live="polite" data-testid="worksheet-status" style={compact
            ? { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' }
            : { display: 'flex', gap: 16, padding: '10px 0', flexWrap: 'wrap', color: theme.muted }}>
            {loading ? 'Querying…' : model ? `${model.panes.length} panes · ${scene.visiblePanes} visible · ${model.rows.leaves.length} × ${model.columns.leaves.length} positions · ${model.plan.tasks.length} query tasks · ${model.panes.reduce((n, p) => n + p.records.length, 0)} ${model.plan.spec.allowCategoricalArea ? 'records' : 'marks'}` : 'Worksheet'}
        </div>
        {linkHeight > 0 && <div data-testid="worksheet-legend" role="group" aria-label={legend.heading}
            style={{ height: linkHeight, display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: theme.text, background: theme.paper }}>
            <button type="button" onClick={() => jump()} aria-label={legend.back} style={{ color: 'inherit', cursor: 'pointer', padding: '0 4px' }}>↖</button>
            {links?.map(block => {
                const name = legend[block.channel];
                const description = `${block.title} (${name})`;
                const duplicate = links.some(other => other !== block && other.title === block.title);
                return <button type="button" key={block.channel} onClick={() => jump(block.offset)} title={description} aria-label={description}
                    style={{ color: 'inherit', cursor: 'pointer', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', borderBottom: `1px solid ${theme.line}` }}>
                    {duplicate ? name : block.title} {narrow ? '→' : '↓'}
                </button>;
            })}
        </div>}
        {error && (localError
            ? <div style={{ position: 'absolute', inset: 0, zIndex: 1, overflow: 'auto', background: theme.paper }}>
                {localError(error, () => retryColor(n => n + 1))}
            </div>
            : <p role="alert" style={{ color: '#d92d20' }}>{error}</p>)}
        {!loading && model && !model.panes.length ? <p>{model.format.words.empty}</p> : null}
        <div ref={scrollHost} data-testid="worksheet-scroll" aria-label="Scrollable worksheet" tabIndex={0} onKeyDown={event => { if (event.key === 'Escape' && selection.size) select(new Map()); }} style={{ position: 'relative', overflow: 'auto', height: hostHeight, background: theme.paper, ...(compact ? {} : { border: `1px solid ${theme.line}`, borderRadius: 8 }) }}>
            {/* A rounded client size may exceed the CSS box by a fraction of a
                pixel. Only the worksheet, never its sticky surface, should scroll. */}
            <div style={{ width: tooWide ? model.width : '100%', height: model?.height ?? 1, minHeight: '100%', position: 'relative', overflow: 'clip' }}>
                <div ref={surface} style={{ position: 'sticky', top: 0, left: 0, width: viewport.width, height: viewport.height, visibility: error ? 'hidden' : 'visible', ...(loading ? { opacity: 0.5, pointerEvents: 'none' as const } : {}) }}>
                    <VegaViewport scene={scene} renderer={renderer} zoomable={zoomable} onPainted={() => setPainted(fresh ? layout : undefined)} onClick={(item, additive, event) => {
                        const hit = item?.selection;
                        if (!hit) { if (!additive && selection.size && (!item || item.layer === 'body')) select(new Map()); return; }
                        const next = new Map(additive ? selection : []);
                        if (additive && next.has(hit.id)) next.delete(hit.id); else next.set(hit.id, hit);
                        select(next);
                        if (!additive) markClick.current?.(hit, event, model && markQuery(model, hit));
                    }} />
                </div>
            </div>
        </div>
        {selection.size && !compact ? <details style={{ marginTop: 12 }}><summary data-testid="worksheet-selection-count">{selection.size} selected · Esc clears</summary><pre data-testid="worksheet-selection" style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{selectionText(selection)}</pre></details> : null}
    </div>;
});
