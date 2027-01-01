import type { RefObject } from 'react';
import type { IChartExportOptions, IChartExportResult, IGWHandlerInsider } from '../interfaces';
import type { NativeRendererHandle } from './nativeTypes';

const empty = (mode: IChartExportResult['mode']): IChartExportResult => ({ mode, title: '', nCols: 0, nRows: 0, charts: [], chartType: 'worksheet', container: () => null });

async function exportImages(handle: NativeRendererHandle, mode: IChartExportResult['mode'], options?: IChartExportOptions) {
    if (options?.worksheet !== 'combined' && handle.exportGrid) return handle.exportGrid(mode);
    // A custom renderer may only implement the original whole-image methods.
    const { width, height } = handle.size();
    const data = mode === 'svg' ? await handle.exportSVG() : await handle.exportPNG();
    return { combinedData: data, nCols: 1, nRows: 1, charts: [{ rowIndex: 0, colIndex: 0, width, height, data }] };
}

/**
 * Gives the host's `exportChart` and `exportChartList` to the native renderer while it draws.
 * The Vega renderer installs its own on mount and removes them on unmount; this does the same,
 * so whichever renderer is on screen answers. Returns the function that takes them out again.
 */
export function installNativeExport(
    ctx: IGWHandlerInsider,
    source: { handle: RefObject<NativeRendererHandle | null>; container: RefObject<HTMLDivElement | null>; title: string }
): () => void {
    // As for the Vega renderer: wait for a chart that is still loading, up to ten seconds.
    const settled = () =>
        new Promise<void>((resolve, reject) => {
            if (ctx.renderStatus === 'idle') return resolve();
            if (ctx.renderStatus === 'error') return reject(new Error('Error occurred when rendering chart'));
            const timer = setTimeout(() => finish(new Error('Timeout')), 10_000);
            const dispose = ctx.onRenderStatusChange((status) => {
                if (status === 'idle') finish();
                else if (status === 'error') finish(new Error('Error occurred when rendering chart'));
            });
            function finish(error?: Error) {
                clearTimeout(timer);
                dispose();
                if (error) reject(error);
                else resolve();
            }
        });
    const exportChart = async (mode: IChartExportResult['mode'] = 'svg', options?: IChartExportOptions): Promise<IChartExportResult> => {
        try {
            await settled();
            const handle = source.handle.current;
            if (!handle) throw new Error('The chart is not drawn yet.');
            const { combinedData, nRows, nCols, charts } = await exportImages(handle, mode, options);
            const single = charts.length === 1;
            const canvas = () => {
                // Repeated cells render offscreen. The mounted surface belongs to the whole sheet.
                if (!single) return null;
                const root = source.container.current;
                const sheet = root?.querySelector('[data-testid="worksheet-scroll"]');
                return sheet ? sheet.querySelector<HTMLCanvasElement | SVGSVGElement>('canvas.marks, svg.marks')
                    : root?.querySelector('canvas') ?? root?.querySelector('svg') ?? null;
            };
            return {
                mode,
                title: source.title || 'untitled',
                combinedData,
                nCols,
                nRows,
                charts: charts.map((chart) => ({ ...chart, canvasWidth: chart.width, canvasHeight: chart.height, canvas })),
                container: () => source.container.current,
                chartType: 'worksheet',
            };
        } catch (error) {
            console.error('exportChart failed:', `${error}`);
            return empty(mode);
        }
    };
    // The editor reports the chart it shows once that chart is mounted. Two seconds is far more than that takes;
    // after it the export goes on and reports what it finds.
    const opened = async (index: number) => {
        const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
        const deadline = Date.now() + 2_000;
        await tick();
        while (ctx.chartIndex !== index && Date.now() < deadline) await tick();
    };
    const exportChartList = async function* (mode: IChartExportResult['mode'] = 'svg') {
        const total = ctx.chartCount;
        const current = ctx.chartIndex;
        for (let index = 0; index < total; index += 1) {
            ctx.openChart(index);
            // Wait until the editor shows that chart. By then whichever renderer draws it has put its own
            // exportChart in place and has said that it is at work, so the export waits for this chart
            // and not for the one that was on screen before.
            await opened(index);
            yield { mode, total, index, data: await ctx.exportChart(mode), hasNext: index < total - 1 };
        }
        ctx.openChart(current);
    };
    ctx.exportChart = exportChart as IGWHandlerInsider['exportChart'];
    ctx.exportChartList = exportChartList as IGWHandlerInsider['exportChartList'];
    return () => {
        // Only take out what is still ours; the next renderer may already have installed its own.
        if (ctx.exportChart === exportChart) ctx.exportChart = (async (mode: IChartExportResult['mode'] = 'svg') => empty(mode)) as IGWHandlerInsider['exportChart'];
        if (ctx.exportChartList === exportChartList) {
            ctx.exportChartList = async function* (mode: IChartExportResult['mode'] = 'svg') {
                yield { mode, total: 1, completed: 0, index: 0, data: empty(mode), hasNext: false };
            } as IGWHandlerInsider['exportChartList'];
        }
    };
}
