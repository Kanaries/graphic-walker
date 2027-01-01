import type { LegendBlock } from './channels';
import type { Theme } from './color';
import type { Formats } from './formats';
import { metrics, setFont, textWidth } from './layout';
import { buildModel, legendWidth, type Zoom } from './model';
import { buildScene } from './scene';
import type { Row, WorksheetModel } from './types';
import { sceneToPNG, sceneToSVG } from './vegaBackend';

export class WorksheetExportError extends Error {
    constructor(public readonly code: 'pending' | 'pngSize' | 'vectorSize', message: string) { super(message); }
}

type Mode = 'svg' | 'data-url';
interface Image { width: number; height: number; data: string }
export interface WorksheetImageGrid {
    nRows: number;
    nCols: number;
    combinedData: string;
    charts: (Image & { rowIndex: number; colIndex: number })[];
}

// The canvas limits that hold across current browsers.
const maxCanvasSide = 16_000, maxCanvasArea = 64_000_000, minScale = .25, vectorArea = 100_000_000;
const maxColumnWidth = 1024;

interface ImageLayout { width: number; height: number; legends?: LegendBlock[] }

const rasterScale = ({ width, height }: ImageLayout) => Math.min(maxCanvasSide / width, maxCanvasSide / height, Math.sqrt(maxCanvasArea / (width * height)));

/** Leave the live, scrollable list alone. In the image, continue tall lists in
 * adjacent columns and repeat the field and facet headings on each fragment. */
function imageLayout(model: WorksheetModel, theme: Theme): ImageLayout {
    setFont(theme.font);
    if (!model.panes.length) {
        // A filtered-out view has no axes and can be 0 × 0.
        const width = Math.ceil(textWidth(model.format.words.empty) + 4 * metrics.headerPadding);
        return { width: Math.max(metrics.slotWidth, width), height: metrics.slotMinHeight };
    }
    const { frame, legendHeight } = model;
    const body = model.width - frame.right, plotHeight = frame.top + model.rows.size + frame.bottom;
    // Even a single free-text answer can be wider than a canvas. Use the
    // scene's usual ellipsis for exceptionally long labels.
    const strip = Math.min(maxColumnWidth, model.legendWidth ?? frame.right);
    const single = { width: body + strip, height: model.height };
    // Repeated independent panes may share the very same large domain.
    // Reject impossible images before making any per-pane copies of that list.
    if (legendHeight <= plotHeight || legendHeight * metrics.legendMinWidth > maxCanvasArea / minScale ** 2) return single;
    if (legendHeight <= maxCanvasSide / 2 && single.width * single.height <= vectorArea) return single;

    // Aim for a roughly square legend. Keep ramps intact, and reserve room
    // for at least one entry even for deeply nested facet titles.
    let target = Math.max(plotHeight, Math.ceil(Math.sqrt(legendHeight * strip)));
    for (const block of model.legends) target = Math.max(target, block.height - (block.entries.length - 1) * block.step);
    const legends: LegendBlock[] = [];
    let height = plotHeight, left = 0, used = 0, first = 0;
    function finish() {
        const width = Math.min(maxColumnWidth, legendWidth(legends.slice(first)));
        const column = { left, width };
        for (; first < legends.length; first++) legends[first].column = column;
        height = Math.max(height, used);
        left += width;
        used = 0;
    }
    for (const block of model.legends) {
        if (block.height <= target) {
            if (used + block.height > target) finish();
            legends.push({ ...block, offset: used });
            used += block.height;
            continue;
        }
        const header = block.height - block.entries.length * block.step;
        for (let i = 0; i < block.entries.length;) {
            if (used + header + block.step > target) finish();
            const count = Math.min(block.entries.length - i, Math.floor((target - used - header) / block.step));
            const height = header + count * block.step;
            legends.push({ ...block, offset: used, height, entries: block.entries.slice(i, i + count) });
            used += height;
            i += count;
        }
    }
    finish();
    const folded = { width: body + left, height, legends };
    // On a very wide plot, putting extra columns beside the chart can cost
    // more than it saves. Keep any formats already supported by one column.
    if (rasterScale(single) >= minScale && rasterScale(folded) < minScale) return single;
    if (single.width * single.height <= vectorArea && folded.width * folded.height > vectorArea) return single;
    return folded;
}

export function worksheetImageSize(model: WorksheetModel, theme: Theme): { width: number; height: number } {
    const { width, height } = imageLayout(model, theme);
    return { width, height };
}

/** Render a complete sheet or one repeated view, including all its offscreen members. */
export async function worksheetImage(model: WorksheetModel, theme: Theme, mode: Mode, scale = 2): Promise<Image> {
    const layout = imageLayout(model, theme);
    const { width, height } = layout;
    const fit = Math.min(scale, rasterScale(layout));
    if (mode === 'data-url' && fit < minScale) throw new WorksheetExportError('pngSize', 'The worksheet is too large for an image. Filter it first, or export SVG.');
    const scene = imageScene(model, theme, mode === 'svg', layout);
    return { width, height, data: mode === 'svg' ? await sceneToSVG(scene) : await sceneToPNG(scene, fit) };
}

/** SVG and portable Vega exports share the full scene, its empty-state handling and its size limit. */
export function worksheetImageScene(model: WorksheetModel, theme: Theme, vector = true) {
    return imageScene(model, theme, vector, imageLayout(model, theme));
}

function imageScene(model: WorksheetModel, theme: Theme, vector: boolean, { width, height, legends }: ImageLayout) {
    if (vector && width * height > vectorArea) throw new WorksheetExportError('vectorSize', 'Full export is too large. Filter the worksheet first.');
    // Changing the legend must leave the original plot and axes untouched.
    const complete = model.panes.length && (legends || width !== model.width)
        ? { ...model, width, height, legends: legends ?? model.legends, frame: { ...model.frame, right: model.frame.right + width - model.width } }
        : model;
    const scene = buildScene(complete, { x: 0, y: 0, width, height }, { theme });
    if (!model.panes.length) scene.items = [{
        kind: 'text', layer: 'body', x: width / 2, y: height / 2 + metrics.fontSize / 3,
        align: 'center', text: model.format.words.empty, fontSize: metrics.fontSize, font: theme.font, fill: theme.text,
    }];
    return scene;
}

/**
 * Repeated fields define the image grid. A dimension may create many panes in a single image.
 * Keep the original branch IDs and query results so ordering, zoom and duplicate source rows
 * survive. Each image gets its own complete axes, headers and legend.
 */
export async function worksheetImageGrid(
    model: WorksheetModel, results: Map<string, Row[]>, theme: Theme, mode: Mode, formats?: Formats, zoom?: Zoom,
): Promise<WorksheetImageGrid> {
    const { plan, frame } = model;
    const nRows = plan.rows.length, nCols = plan.columns.length;
    const whole = await worksheetImage(model, theme, mode);
    const charts: WorksheetImageGrid['charts'] = [];
    const target = {
        width: Math.ceil(frame.left + model.columns.size / nCols + frame.right),
        height: Math.ceil(frame.top + model.rows.size / nRows + frame.bottom),
        // This target reserves the same space for headers as the on-screen sheet.
        // Uncapped labels would otherwise take that space out of the fitted plot.
        headerWidth: frame.left - frame.yAxisWidth,
        imageCell: true,
        boxSource: plan.spec.mark === 'boxplot' ? model : undefined,
        font: theme.font,
    };
    // Render in shelf order and release each temporary view before creating the next one.
    for (const binding of plan.bindings) {
        const { row, column } = binding;
        const image = !model.panes.length || plan.bindings.length === 1 ? whole : await worksheetImage(
            buildModel({ ...plan, rows: [row], columns: [column], bindings: [binding] }, results, target, formats, zoom),
            theme, mode,
        );
        charts.push({ rowIndex: row.order, colIndex: column.order, ...image });
    }
    return { nRows, nCols, combinedData: whole.data, charts };
}
