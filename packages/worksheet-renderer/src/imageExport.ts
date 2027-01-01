import type { LegendBlock } from './channels';
import type { Theme } from './color';
import { viewSpec } from './compiler';
import type { Formats } from './formats';
import { imageLimits, metrics, setFont, textWidth } from './layout';
import { buildModel, imageModel, legendWidth, type Zoom } from './model';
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
const { side: maxCanvasSide, area: maxCanvasArea, minScale, vectorArea } = imageLimits;
const abbreviatedWidth = 1024, minLegendScale = .5;

interface ImageLayout { width: number; height: number; legends?: LegendBlock[] }

const rasterScale = ({ width, height }: ImageLayout) => Math.min(maxCanvasSide / width, maxCanvasSide / height, Math.sqrt(maxCanvasArea / (width * height)));

const fitsVector = (image: ImageLayout) => image.width * image.height <= vectorArea;
const fitsPNG = (image: ImageLayout) => rasterScale(image) >= minScale;
function gainsFormat(image: ImageLayout, width: number) {
    if (width >= image.width) return false;
    const smaller = { width, height: image.height };
    return (!fitsVector(image) && fitsVector(smaller)) || (!fitsPNG(image) && fitsPNG(smaller));
}
// An individual answer may itself exceed a canvas side. Keep such outliers
// from dominating an otherwise small sheet, with the scene's usual ellipsis.
const columnWidth = (width: number) => width <= maxCanvasSide ? width : abbreviatedWidth;

// A tall plot may have no room for another column within the SVG area.
// Reduce only the row gaps needed to bring the list inside the PNG height.
// Leave at least 20 px for 18 px size samples and 14 px for 11 px labels.
function compactRows(model: WorksheetModel, single: ImageLayout, plotHeight: number): ImageLayout {
    const gap = (block: LegendBlock) => block.kind === 'list' ? block.step - (block.channel === 'size' ? 20 : metrics.fontSize + 3) : 0;
    const spare = model.legends.reduce((sum, block) => sum + gap(block) * block.entries.length, 0);
    const needed = model.legendHeight - maxCanvasSide / minScale;
    if (needed <= 0 || spare < needed) return single;
    let used = 0;
    const legends = model.legends.map(block => {
        const reduction = Math.ceil(gap(block) * needed / spare);
        const height = block.height - reduction * block.entries.length, offset = used;
        used += height;
        return { ...block, step: block.step - reduction, height, offset };
    });
    return { width: single.width, height: Math.max(used, plotHeight), legends };
}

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
    const strip = columnWidth(model.legendWidth ?? frame.right);
    const single = { width: body + strip, height: model.height };
    if (gainsFormat(single, body + abbreviatedWidth)) single.width = body + abbreviatedWidth;
    // Shared domains may expand into hundreds of thousands of labels. If even
    // minimum-width columns would give sub-6px text, reject before copying
    // those lists. This bound only affects lists far taller than one canvas.
    if (legendHeight <= plotHeight || legendHeight * metrics.legendMinWidth > maxCanvasArea / minLegendScale ** 2) return single;
    if (legendHeight <= maxCanvasSide / 2 && fitsVector(single)) return single;

    // Aim for a roughly square legend. Keep ramps intact, and reserve room
    // for at least one entry even for deeply nested facet titles.
    let target = Math.max(plotHeight, Math.ceil(Math.sqrt(legendHeight * Math.min(strip, abbreviatedWidth))));
    for (const block of model.legends) target = Math.max(target, block.height - (block.entries.length - 1) * block.step);
    const legends: LegendBlock[] = [], columns: { left: number; width: number }[] = [];
    let height = plotHeight, left = 0, used = 0, first = 0;
    function finish() {
        const width = columnWidth(legendWidth(legends.slice(first)));
        const column = { left, width };
        columns.push(column);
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
    // Preserve complete answers including their distinguishing suffixes. Only
    // abbreviate when the full columns would take an export over its limits.
    const narrower = columns.reduce((sum, c) => sum + Math.min(c.width, abbreviatedWidth), body);
    if (gainsFormat(folded, narrower)) {
        if (fitsVector(single) && fitsPNG(single)) return single;
        folded.width = body;
        for (const column of columns) {
            column.width = Math.min(column.width, abbreviatedWidth);
            column.left = folded.width - body;
            folded.width += column.width;
        }
    }
    // On a very wide plot, putting extra columns beside the chart can cost
    // more than it saves. Keep any formats already supported by one column.
    if (fitsPNG(single) && !fitsPNG(folded)) return single;
    if (fitsVector(single) && !fitsVector(folded)) {
        return !fitsPNG(single) && fitsPNG(folded) ? compactRows(model, single, plotHeight) : single;
    }
    return folded;
}

export function worksheetImageSize(model: WorksheetModel, theme: Theme): { width: number; height: number } {
    const { width, height } = imageLayout(imageModel(model), theme);
    return { width, height };
}

/** Render a complete sheet or one repeated view, including all its offscreen members. */
export async function worksheetImage(model: WorksheetModel, theme: Theme, mode: Mode, scale = 2, extent: 'sheet' | 'cell' = 'sheet'): Promise<Image> {
    model = imageModel(model);
    const layout = imageLayout(model, theme);
    // Keep the exact fractional plot and legend positions. Only the outer
    // image gets the extra fraction of a pixel when splitting a fitted sheet.
    const width = extent === 'cell' ? Math.ceil(layout.width) : layout.width;
    const height = extent === 'cell' ? Math.ceil(layout.height) : layout.height;
    const fit = Math.min(scale, rasterScale({ width, height }));
    if (mode === 'data-url' && fit < minScale) throw new WorksheetExportError('pngSize', 'The worksheet is too large for an image. Filter it first, or export SVG.');
    const scene = imageScene(model, theme, mode === 'svg', layout, width * height);
    scene.width = width;
    scene.height = height;
    return { width, height, data: mode === 'svg' ? await sceneToSVG(scene) : await sceneToPNG(scene, fit) };
}

/** SVG and portable Vega exports share the full scene, its empty-state handling and its size limit. */
export function worksheetImageScene(model: WorksheetModel, theme: Theme, vector = true) {
    model = imageModel(model);
    return imageScene(model, theme, vector, imageLayout(model, theme));
}

function imageScene(model: WorksheetModel, theme: Theme, vector: boolean, { width, height, legends }: ImageLayout, area = width * height) {
    if (vector && area > vectorArea) throw new WorksheetExportError('vectorSize', 'Full export is too large. Filter the worksheet first.');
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
    model = imageModel(model);
    const { plan, frame } = model;
    const nRows = plan.rows.length, nCols = plan.columns.length;
    const whole = await worksheetImage(model, theme, mode);
    const charts: WorksheetImageGrid['charts'] = [];
    // Keep each facet's fitted or stretched step. Averaging the full sheet
    // includes axis gaps and loses the widths of mixed or unequal branches.
    const imageSteps = new Map<string, number>();
    if (model.panes.length && plan.bindings.length > 1) for (const axis of [model.columns, model.rows]) {
        for (const group of axis.groups) imageSteps.set(group.id, group.layoutStep ?? axis.leaves[group.start].size);
    }
    const target = {
        width: model.width, height: model.height, imageSteps,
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
            theme, mode, 2, 'cell',
        );
        charts.push({ rowIndex: row.order, colIndex: column.order, ...image });
    }
    return { nRows, nCols, combinedData: whole.data, charts };
}
