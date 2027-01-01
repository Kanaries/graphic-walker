import type { Theme } from './color';
import { viewSpec } from './compiler';
import type { Formats } from './formats';
import { metrics, setFont, textWidth } from './layout';
import { buildModel, type Zoom } from './model';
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
const maxCanvasSide = 16_000, maxCanvasArea = 64_000_000;

export function worksheetImageSize(model: WorksheetModel, theme: Theme): { width: number; height: number } {
    if (model.panes.length) {
        const extra = (model.legendWidth ?? model.frame.right) - model.frame.right;
        return { width: model.width + extra, height: model.height };
    }
    // A filtered-out view has no axes and can be 0 × 0. Its DOM message needs space in the image too.
    setFont(theme.font);
    const width = Math.ceil(textWidth(model.format.words.empty) + 4 * metrics.headerPadding);
    return { width: Math.max(metrics.slotWidth, width), height: metrics.slotMinHeight };
}

/** Render a complete sheet or one repeated view, including all its offscreen members. */
export async function worksheetImage(model: WorksheetModel, theme: Theme, mode: Mode, scale = 2): Promise<Image> {
    const { width, height } = worksheetImageSize(model, theme);
    const area = width * height;
    const fit = Math.min(scale, maxCanvasSide / width, maxCanvasSide / height, Math.sqrt(maxCanvasArea / area));
    if (mode === 'data-url' && fit < 0.25) throw new WorksheetExportError('pngSize', 'The worksheet is too large for an image. Filter it first, or export SVG.');
    const scene = worksheetImageScene(model, theme, mode === 'svg');
    return { width, height, data: mode === 'svg' ? await sceneToSVG(scene) : await sceneToPNG(scene, fit) };
}

/** SVG and portable Vega exports share the full scene, its empty-state handling and its size limit. */
export function worksheetImageScene(model: WorksheetModel, theme: Theme, vector = true) {
    const { width, height } = worksheetImageSize(model, theme);
    if (vector && width * height > 100_000_000) throw new WorksheetExportError('vectorSize', 'Full export is too large. Filter the worksheet first.');
    // Restore full labels without taking any space from the axes and marks.
    const complete = model.panes.length && width > model.width
        ? { ...model, width, frame: { ...model.frame, right: model.frame.right + width - model.width } }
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
            buildModel({ ...plan, spec: viewSpec(plan.spec, row, column), rows: [row], columns: [column], bindings: [binding] }, results, target, formats, zoom),
            theme, mode,
        );
        charts.push({ rowIndex: row.order, colIndex: column.order, ...image });
    }
    return { nRows, nCols, combinedData: whole.data, charts };
}
