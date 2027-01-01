import { continuousColor, fillOf, isTransparent, labelInk, lightTheme, type Theme } from './color';
import { inRange, legendFacetHeight, legendTitleHeight, level, memberIndex, opacityAt, paneChannel, paneColor, shapes, symbolArea, thicknessShare, tickLength } from './channels';
import { trailPath } from './trail';
import { binTextRoom, markFontSize, markText } from './text';
import { position, warp } from './warp';
import { isBin, isStructured, valueKey } from './keys';
import { clipLine, clipPolygon, clipRect, inside, type Box } from './clip';
import { branchFields, hasAreaExtent, isAggregateNumericBar, isRawNumericBar, lineOrderAxis, valueAxis, viewSpec } from './compiler';
import { boxFields, cartesianStack, lineMembers } from './model';
import { bandIndex, fitMemberText, fitText, headerBounds, visibleRange, legendPinned, lowerBound, metrics, plotScrollTop, scaleInsets, scaleSpan, scaleStart, setFont, spansIn, textWidth } from './layout';
import { memberLabel as labelMember, numberValue, periodBounds, periodEnd, positionValue, timeLabel } from './time';
import { groupsMarks, resultKey, type AxisGroup, type AxisLeaf, type FieldInstance, type Pane, type Row, type Selection, type Value, type WorksheetModel } from './types';

const cellSide = (leaf: AxisLeaf, group: AxisGroup) => leaf.size - (group.bandRange ? Math.min(1, leaf.size / 2) : 1);

/** x and y are the scroll offsets, width and height the size of the visible window. */
export interface Viewport { x: number; y: number; width: number; height: number }
/**
 * Painted in this order. The body scrolls both ways, row headers and the value axis on
 * the left scroll vertically, column headers and the bottom axis scroll horizontally,
 * corners and short legends stay put. Each later layer has an opaque background and covers
 * what is below. The xAxis layer is the strip under the body: the value axis of the
 * columns, or the innermost column headers when those are placed at the bottom.
 */
export const layers = ['body', 'rowHeader', 'columnHeader', 'xAxis', 'corner', 'legend'] as const;
export type Layer = typeof layers[number];
export interface Primitive {
    /** path is an open stroked line. shape is a closed filled outline, such as a pie slice; its path is relative to x and y. */
    kind: 'rect' | 'symbol' | 'path' | 'shape' | 'text';
    layer: Layer;
    x: number; y: number; width?: number; height?: number;
    fill?: string; stroke?: string; strokeWidth?: number; path?: string; text?: string;
    /** Dash and gap of a path in px. */
    dash?: [number, number];
    /** Painted before everything else in its layer, whatever its kind: the surface and the grid, which marks cover. */
    under?: boolean;
    /** Optional paint order for overlapping rectangles. Larger values are on top. */
    zindex?: number;
    /** Corner radii of a rect: top left, top right, bottom right, bottom left. */
    radius?: [number, number, number, number];
    /** Font family of a text. The system font when absent. */
    font?: string;
    /** Vertical text offset in px, preserving the data anchor at a pane edge. */
    dy?: number;
    /** Outline of a symbol. A circle when absent. */
    symbol?: string;
    align?: 'left' | 'center' | 'right'; angle?: number; size?: number; fontSize?: number; fontWeight?: number; opacity?: number;
    selection?: Selection; tooltip?: string;
    /** A stroke identifies its whole series, independently of the records at its vertices. */
    seriesSelection?: Selection;
    /** Geometry for a sector and visibility of transparent series hit targets in live SVG. */
    sector?: Sector; aria?: boolean;
}
export interface Scene {
    width: number; height: number; items: Primitive[]; visiblePanes: number;
    /** The surface color. Every layer paints it, so the backend may also clear with it. */
    background: string;
    /** 'omitted' when the legend strip is outside a narrow viewport. Scroll right to reveal it. */
    legend: 'none' | 'side' | 'omitted';
    /** Screen rectangle of the scrolling body, where the marks are. */
    body: Box;
}
/** Opacity of marks outside a non-empty selection. */
const dimmed = 0.25;
/** A clockwise sector, from twelve o'clock. The inner arc winds back so
 * the central hole is transparent and hit tests reach the marks below it. */
function sector(inner: number, outer: number, start: number, end: number): string {
    if (end === start || outer === inner) return 'M0,0Z';
    // A rounded diameter shorter than 2r shifts an SVG semicircle's center.
    // Fractional radii are common when centering stacks within a band.
    const coordinate = (v: number) => v.toFixed(6).replace(/(\.\d{2}\d*?)0+$/, '$1');
    const point = (r: number, t: number) => `${coordinate(Math.sin(t * 2 * Math.PI) * r)},${coordinate(-Math.cos(t * 2 * Math.PI) * r)}`;
    const arc = (r: number, to: number, large: boolean, sweep: number) => `A${r},${r} 0 ${large ? 1 : 0} ${sweep} ${point(r, to)}`;
    // A one-arc SVG path collapses when both ends round to the same point.
    // Split a near-circle into two arcs before that can happen on either rim.
    const gap = (1 - (end - start)) * 2 * Math.PI * (inner || outer);
    if (end - start >= 1 - 1e-9 || (end - start > .5 && gap < .015)) {
        // A whole circle needs two arcs because its start and end coincide.
        const circle = (r: number, sweep: number) => `M${point(r, 0)}${arc(r, .5, false, sweep)}${arc(r, 1, false, sweep)}Z`;
        return circle(outer, 1) + (inner ? circle(inner, 0) : '');
    }
    const large = end - start > .5;
    const rim = point(outer, start) + arc(outer, end, large, 1);
    return inner ? `M${rim}L${point(inner, end)}${arc(inner, start, large, 0)}Z` : `M0,0L${rim}Z`;
}

interface Sector { inner: number; outer: number; start: number; end: number }

// Adjacent bands and pie slices share an edge, but do not cover one
// another. Angular intervals may wrap around twelve o'clock.
function overlap(a: Sector, b: Sector) {
    if (a.outer <= b.inner || b.outer <= a.inner) return false;
    const offset = b.start - a.start - Math.floor(b.start - a.start);
    return offset < a.end - a.start - 1e-9 || offset + b.end - b.start > 1 + 1e-9;
}

// A positive margin keeps a label inside its sector. A negative one also
// detects labels partly covered by the boundary of a later sector.
function inSector({ inner, outer, start, end }: Sector, angle: number, distance: number, margin: number) {
    if (distance > outer - margin || (inner && distance < inner + margin)) return false;
    if (end - start >= 1 - 1e-9) return true;
    if (distance <= Math.abs(margin)) return margin < 0;
    const gap = Math.asin(margin / distance) / (2 * Math.PI);
    const offset = angle - start - gap;
    return offset - Math.floor(offset) <= end - start - 2 * gap;
}
export interface SceneState {
    /** Selection ids. While any is set, every other mark is dimmed. */
    selected?: ReadonlySet<string>;
    /** Surface, text and rule colors. Light when absent. */
    theme?: Theme;
}

// Positions in the query can be in any order and need not be equally spaced.
function areaNeighbors(orders: Iterable<number>) {
    const sorted = [...orders].sort((a, b) => a - b);
    return new Map(sorted.map((order, i) => [order, { before: sorted[i - 1], after: sorted[i + 1] }]));
}

/** Produces pixel geometry for the window. The drawing backend does no grouping, stacking or scaling. */
export function buildScene(model: WorksheetModel, viewport: Viewport, state: SceneState = {}): Scene {
    const items: Primitive[] = [];
    const { spec } = model.plan;
    const { rows, columns, frame } = model;
    const { left, top } = frame;
    const theme = state.theme ?? lightTheme;
    const palette = model.plan.colorMapping?.range;
    const ink = palette?.length ? { ...theme, category: palette } : theme;
    setFont(ink.font);
    const { format } = model, { words } = format;
    const memberLabel = (field: FieldInstance | undefined, value: Value) => labelMember(field, value, format);
    const pad = metrics.headerPadding;
    // In a narrow window the legend scrolls into view after the last column.
    const roomy = legendPinned(model, viewport.width);
    const scrollTop = plotScrollTop(model, viewport.y, viewport.height);
    const right = frame.right && roomy ? frame.right : 0;
    // Screen rectangle of the body. The bottom axis sits under the last row, or on the window edge when the sheet is taller.
    const axisY = Math.max(top, Math.min(viewport.height - frame.bottom, top + rows.size - scrollTop));
    const bodyRight = Math.max(left, Math.min(viewport.width - right, left + columns.size - viewport.x));
    const visibleColumns = visibleRange(columns, viewport.x, viewport.x + bodyRight - left);
    const visibleRows = visibleRange(rows, scrollTop, scrollTop + axisY - top);
    const { start: c0, end: c1, leading: firstColumn } = visibleColumns;
    const { start: r0, end: r1, trailing: lastRow } = visibleRows;
    const sx = (logical: number) => left + logical - viewport.x;
    const sy = (logical: number) => top + logical - scrollTop;
    const rect = (layer: Layer, x: number, y: number, width: number, height: number, fill: string, extra: Partial<Primitive> = {}) => {
        if (width > 0 && height > 0) items.push({ kind: 'rect', layer, x, y, width, height, fill, ...extra });
    };
    const text = (layer: Layer, x: number, y: number, value: string, extra: Partial<Primitive> = {}) => {
        if (value) items.push({ kind: 'text', layer, x, y, text: value, fill: ink.text, fontSize: metrics.fontSize, ...(ink.font ? { font: ink.font } : {}), ...extra });
    };
    // Distance of a value from the start of its slot.
    const along = (leaf: AxisLeaf, value: number) => {
        // A bin that crosses zero on a log axis ends at the edge nearest zero.
        const { domain, type } = leaf.scale!;
        const share = position(domain, value, type);
        const baseline = type === 'log' && Math.abs(domain[1]) < Math.abs(domain[0]) ? 1 : 0;
        return scaleStart(leaf) + (Number.isNaN(share) ? baseline : share) * scaleSpan(leaf);
    };
    const px = (leaf: AxisLeaf, value: number) => sx(leaf.offset + along(leaf, value));
    // Compute the local Y before adding the facet offset. Adding two
    // fractional row heights first can put pixel zero just outside its facet.
    const py = (leaf: AxisLeaf, value: number) => sy(leaf.offset + (leaf.size - along(leaf, value)));
    // A descending log bar or area starts at the first end of the full
    // scale. Ascending log marks retain their baseline nearest zero.
    const intervalStart = (leaf: AxisLeaf, value: number) => {
        const { type, domain, full } = leaf.scale!;
        if (type !== 'log' || value !== 0) return value;
        return domain[0] > domain[1] ? (full ?? domain)[0] : domain[0] < 0 ? domain[1] : domain[0];
    };
    const paneOrigin = (leaf: AxisLeaf, project: typeof px) => project === px ? sx(leaf.offset) : sy(leaf.offset + leaf.size);
    // Intervals without a meaningful zero extend to the pane edge, not to
    // an inset scale endpoint. Natural axes keep their full-domain baseline.
    const intervalOrigin = (leaf: AxisLeaf, project: typeof px) => {
        const { output, full, domain } = leaf.scale!;
        return output ? paneOrigin(leaf, project) : project(leaf, (full ?? domain)[0]);
    };
    // A log scale cannot project zero. With a custom pixel range the
    // baseline remains at x = 0 or y = pane height, independent of the range.
    const intervalPixel = (leaf: AxisLeaf, value: number, project: typeof px) => {
        if (value === 0 && leaf.scale!.output && leaf.scale!.type === 'log') {
            return paneOrigin(leaf, project);
        }
        return project(leaf, intervalStart(leaf, value));
    };
    // Calendar periods and bins share Vega's one-pixel spacing. It stays
    // attached to the lower edge on X and upper edge on Y, even in reverse.
    const rangedBand = (a: number, b: number, onX: boolean, minimum = 0) => {
        // For calendar bands narrower than the minimum, expand each end
        // by half the deficit instead of leaving the one-pixel gap.
        const span = Math.abs(b - a);
        // Do not let a one-pixel separator consume the entire bar. Keep
        // its target centered in the actual interval when space is tight.
        if (span > 0 && (span < minimum || (span < 2 && (onX ? b > a : a > b)))) {
            return { center: (a + b) / 2, width: Math.max(.25, Math.min(1, span)) };
        }
        const spacing = span < minimum ? span - minimum : 1;
        return { center: (a + b + 1) / 2, width: Math.abs(b - a + (onX ? -spacing : spacing)) };
    };
    // A custom output can cover only part of the pane. Clip the rectangle
    // to the pane, including the space between its baseline and the range.
    const rectSpan = (leaf: AxisLeaf, project: typeof px) => {
        const field = leaf.branch.position!;
        const { domain, output, type, singleDate } = leaf.scale!;
        const baseline = !output && singleDate !== undefined ? project(leaf, singleDate)
            : field.scale === 'time' || type === 'log' || field.zero === false ? intervalOrigin(leaf, project) : project(leaf, 0);
        const a = output ? paneOrigin(leaf, project) : project(leaf, domain[0]);
        // Project both edges exactly as the marks do. Subtracting the size
        // from a rounded facet offset can otherwise admit the next period.
        const b = output ? (project === px ? sx(leaf.offset + leaf.size) : sy(leaf.offset)) : project(leaf, domain[1]);
        const low = Math.min(a, b), high = Math.max(a, b);
        const unit = field.scale === 'time' && field.timeUnit;
        if (unit) return (point: number, value: number) => {
            // A calendar rectangle fills its own period without the bar gap.
            // Clip both ends before positioning the label or the hit target.
            const [from, until] = periodBounds(value, unit);
            const first = from === value ? point : project(leaf, from), last = project(leaf, until);
            // Clip the projected edges directly. Reconstructing them from a
            // midpoint can leave a sliver of the previous month after zoom.
            const span = Math.abs(last - first);
            let start = Math.min(first, last), stop = Math.max(first, last);
            if (span > 0 ? stop <= low || start >= high : stop < low || start > high) return;
            // Test the actual interval before Vega's half-pixel alignment.
            // A very narrow period stays centered on its date even in reverse.
            const shift = output && (span >= .25 || span === 0) && start + .5 < high ? .5 : 0;
            const pad = Math.max(0, .25 - span) / 2;
            start += shift - pad;
            stop += shift + pad;
            start = Math.max(low, start);
            stop = Math.min(high, stop);
            if (stop > start) return { center: (start + stop) / 2, size: stop - start };
        };
        return (end: number) => {
            // Both ends may be off the screen while the interval spans the entire axis.
            const start = Math.max(low, Math.min(baseline, end));
            const stop = Math.min(high, Math.max(baseline, end));
            if (stop < start || (start === stop && (end < low || end > high))) return;
            // A zero or first date remains selectable. Keep the pixel inside the axis.
            const size = Math.max(1, stop - start);
            const center = Math.max(low + size / 2, Math.min(high - size / 2, (start + stop) / 2));
            return { center, size };
        };
    };
    // Project both edges to preserve empty bins and non-linear spacing.
    const binAt = (leaf: AxisLeaf, value: unknown, project: typeof px, gap: boolean) => {
        if (!isBin(value)) return;
        const a = project(leaf, value[0]), b = project(leaf, value[1]);
        const span = Math.abs(b - a), { output } = leaf.scale!;
        if (!Number.isFinite(span) || (!span && value[0] !== value[1] && output?.span !== 0)) return;
        if (output) {
            if (gap) return rangedBand(a, b, project === px);
            // Rectangles translate both edges by half a pixel. Leave a
            // selectable pixel at a collapsed interval, inside its pane.
            const edge = project === px ? sx(leaf.offset + leaf.size) : sy(leaf.offset + leaf.size);
            const center = !span && a === edge ? a - .5 : (a + b + 1) / 2;
            return { center, width: span || 1 };
        }
        // Leave a small gap between bars. Rectangles occupy the whole bin.
        const space = gap ? Math.min(1, span / 2) : 0;
        return { center: (a + b) / 2, width: span ? span - space : 12 };
    };
    const tickLabel = (leaf: AxisLeaf, index: number) => leaf.scale!.labels?.[index] ?? format.tick(leaf.scale!.ticks[index]);
    // Exact timestamps and aggregate positions use narrow bars. Other continuous fields share a step
    // so every pane on the same scale gets the same width.
    const barAt = (leaf: AxisLeaf, slots = 1) => {
        const field = leaf.branch.position;
        const exactDate = spec.mark !== 'boxplot' && field?.scale === 'time';
        if ((spec.mark !== 'boxplot' && field?.aggregate) || (exactDate && !leaf.scale?.step)) return metrics.aggregateBarWidth;
        const { step, domain, type } = leaf.scale!;
        const pixels = Math.max(1, Math.abs(scaleSpan(leaf)));
        // Keep default widths compact, but give explicit Size ranges their full
        // span plus a separator when the data and pane leave enough space.
        const box = spec.mark === 'boxplot';
        const cap = box && sizeScale?.range ? Math.max(1, ...sizeScale.range) + 1 : step ? 28 : 12;
        if (!step) return box ? Math.min(cap, pixels * metrics.barFill / slots) : 12;
        const { to } = warp(spec.mark === 'boxplot' ? type : undefined, domain[0]);
        const room = step / Math.abs(to(domain[1]) - to(domain[0])) * pixels * metrics.barFill / slots;
        // The body itself stays at least one pixel wide. In a fitted pane the
        // distance between centers may be smaller so the set stays inside it.
        return Math.min(exactDate ? metrics.aggregateBarWidth : cap, box ? room : Math.max(1, room));
    };

    const colorField = spec.color ? spec.instances[spec.color] : undefined;
    // Cells of a heat map take the theme's heat map stops, other marks its ramp.
    const cells = spec.mark === 'rect';
    const fill = fillOf(colorField, model.colors, model.colorScale, ink, cells);
    const textField = spec.mark === 'text' && spec.text ? spec.instances[spec.text] : undefined;
    // On other marks the text field is a label next to the mark. A box stands for many records and gets none.
    const labelField = spec.mark !== 'text' && spec.mark !== 'boxplot' && spec.text ? spec.instances[spec.text] : undefined;
    const polarFields = spec.mark === 'arc' ? [spec.angle, spec.radius] : [];
    const { size: sizeScale, opacity: opacityScale, shape: shapeScale } = model.channels;
    // Ranges set by hand: sizes in px, opacities from 0 to 1.
    const opacityRange = opacityScale?.range;
    const pointView = spec.views?.flat().find(view => view.mark === 'point');
    const pointRange = pointView?.sizeRange ?? sizeScale?.range;
    const areaAt = (level: number) => symbolArea(level, pointRange);
    // Fit an explicit pixel range into a slot without mapping all large sizes to one width.
    const fitSize = (step: number, t: number, range: [number, number]) => {
        const low = Math.min(...range), high = Math.max(...range);
        const px = inRange(range, t);
        if (high <= step) return Math.max(1, px);
        const min = low < step ? low : low * step / high;
        return Math.max(1, high === low ? step : min + (step - min) * (px - low) / (high - low));
    };
    const isTrail = spec.mark === 'trail';
    const trailWidth = (t: number, scale = sizeScale) => {
        if (!Number.isFinite(t)) return spec.size ? 1 : 2;
        const count = scale?.members?.length;
        // Nominal sizes have an ordinal range from 1 to 4. Measures scale from zero.
        const ratio = count && !scale?.range ? count === 1 ? .5 : (t * count - 1) / (count - 1) : t;
        // Vega's trail falls back to one pixel at zero. Keep positive subpixel widths.
        return Math.max(0, inRange(sizeScale?.range ?? [count || scale?.type === 'log' || scale?.field.scale === 'time' ? 1 : 0, 4], ratio)) || 1;
    };
    // Label boxes already written, so that a later label does not run into them.
    const written: [number, number, number, number][] = [];
    const inkOn = (fill: string) => labelInk(fill, ink);
    const selecting = Boolean(state.selected?.size);
    // Labels of members squeezed below one line of text are thinned out, the members themselves stay.
    const stride = (size: number, room: number) => Math.max(1, Math.ceil(room / size));

    const stackColumns = spec.stack !== false && (spec.mark === 'bar' || spec.views) ? model.plan.columns : undefined;
    const paneAt = (row: AxisGroup, column: AxisGroup) => model.paneIndex.get(JSON.stringify([row.id, column.id]));

    // ---- body
    rect('body', left, top, bodyRight - left, axisY - top, ink.paper, { under: true });
    let visiblePanes = 0;
    for (let r = visibleRows.first; r < visibleRows.last; r++) {
        for (let c = visibleColumns.first; c < visibleColumns.last; c++) drawPane(rows.groups[r], columns.groups[c]);
    }
    // A grid line is one px wide. A dashed one is a stroked path, as a rect has no dashes.
    function gridLine(x0: number, y0: number, x1: number, y1: number, zero: boolean) {
        if (zero || !ink.gridDash) rect('body', x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0), zero ? ink.zero : ink.grid, { under: true });
        else if (x1 > x0 || y1 > y0) items.push({ kind: 'path', layer: 'body', under: true, x: 0, y: 0, path: `M${x0 + (x1 === x0 ? .5 : 0)},${y0 + (y1 === y0 ? .5 : 0)}L${x1 + (x1 === x0 ? .5 : 0)},${y1 + (y1 === y0 ? .5 : 0)}`, stroke: ink.grid, strokeWidth: 1, dash: ink.gridDash });
    }
    // Grid lines cover the other axis's visible output, in screen order.
    // Use the unscrolled slot origin before intersecting with the viewport.
    function gridRange(leaf: AxisLeaf, onX: boolean, low: number, high: number) {
        const output = leaf.scale?.output;
        if (!output) return [low, high];
        const a = onX ? sx(leaf.offset + output.start) : sy(leaf.offset + (leaf.size - output.start));
        const b = a + (onX ? output.span : -output.span);
        return [Math.max(low, Math.min(a, b)), Math.min(high, Math.max(a, b))];
    }
    function drawPane(row: AxisGroup, column: AxisGroup) {
        const x0 = Math.max(sx(column.offset), left), x1 = Math.min(sx(column.offset + column.size), bodyRight);
        const y0 = Math.max(sy(row.offset), top), y1 = Math.min(sy(row.offset + row.size), axisY);
        const pane = paneAt(row, column);
        const xLeaf = pane?.xAxis ?? columns.leaves[column.start], yLeaf = pane?.yAxis ?? rows.leaves[row.start];
        // Zero on a date axis is the start of 1970, which is a date like any other and gets no zero line.
        const xTime = xLeaf.branch.position?.scale === 'time', yTime = yLeaf.branch.position?.scale === 'time';
        // Empty intersections inherit shared grid lines, but have no local axes.
        const [gx0, gx1] = gridRange(xLeaf, true, x0, x1), [gy0, gy1] = gridRange(yLeaf, false, y0, y1);
        if (xLeaf.scale && gy1 > gy0) for (const tick of xLeaf.scale.ticks) {
            const x = Math.round(px(xLeaf, tick));
            if (x >= left && x < bodyRight) gridLine(x, gy0, x, gy1, tick === 0 && !xTime);
        }
        if (yLeaf.scale && gx1 > gx0) for (const tick of yLeaf.scale.ticks) {
            const y = Math.round(py(yLeaf, tick));
            if (y >= top && y < axisY) gridLine(gx0, y, gx1, y, tick === 0 && !yTime);
        }
        if (sx(column.offset) >= left && column.offset > 0) rect('body', sx(column.offset), y0, 1, y1 - y0, ink.line);
        if (sy(row.offset) >= top && row.offset > 0) rect('body', x0, sy(row.offset), x1 - x0, 1, ink.line);
        if (pane?.yAxis && column !== firstColumn) drawYAxis(pane.yAxis, 'body', x0);
        if (pane?.xAxis && row !== lastRow) {
            rect('body', x0, y1, x1 - x0, 1, ink.line);
            drawXAxis(pane.xAxis, 'body', y1);
        }
        if (!pane) return;
        visiblePanes++;
        if (row.start < r1 && row.end > r0 && column.start < c1 && column.end > c0) drawMarks(pane);
    }
    function drawMarks(pane: Pane) {
        const spec = viewSpec(model.plan.spec, pane.row.branch, pane.column.branch);
        const sizeRange = spec.scales?.size?.range ?? sizeScale?.range;
        const encodingFields = [...new Set([spec.color, ...(spec.detail ?? []), spec.text, ...polarFields, spec.size, spec.opacity, spec.shape].filter((id): id is string => Boolean(id)))].map(id => spec.instances[id]);
        const tooltipFields = (spec.tooltip ?? []).map(id => spec.instances[id]);
        // A trail can vary in width, but a single filled path has one color and opacity.
        // Group both channels by their returned values, including aggregate aliases.
        const seriesFields = encodingFields.filter(f => isTrail
            ? f.id === spec.color || f.id === spec.opacity || (groupsMarks(f) && spec.detail?.includes(f.id))
            : groupsMarks(f) && f !== textField && (spec.mark !== 'line' || f.id !== spec.shape ||
                f.id === spec.color || f.id === spec.size || f.id === spec.opacity || spec.detail?.includes(f.id)));
        const lineWidth = (level: number) => sizeRange ? Math.max(.5, inRange(sizeRange, level)) : 1 + 5 * level;
        const xField = pane.column.branch.position, yField = pane.row.branch.position;
        const xContinuous = xField?.display === 'continuous', yContinuous = yField?.display === 'continuous';
        const used = [...branchFields(pane.row.branch), ...branchFields(pane.column.branch), ...encodingFields, ...tooltipFields];
        const dimensions = [...new Map(used.filter(f => !f.aggregate).map(f => [f.field, f])).values()];
        // A field that is on a shelf twice, such as a measure that is both the axis and the label, is described once.
        const distinct = (fields: FieldInstance[]) => fields.filter((f, i) => fields.findIndex(g => g.field === f.field && g.aggregate === f.aggregate) === i);
        const described = distinct(used);
        const groups = spec.mark === 'boxplot' ? distinct(boxFields(spec, pane.row.branch, pane.column.branch)) : [];
        // A computed channel value distinguishes boxes without being a predicate on the source rows.
        const boxPredicates = groups.filter(f => !f.aggregate);
        const outlierKeys = spec.mark === 'boxplot' ? [...dimensions, ...groups.filter(f => f.aggregate)] : dimensions;
        // What a value of a field reads as: a moment or a period for a time field, a number for a continuous one, the member's name otherwise.
        const read = (f: FieldInstance, value: unknown, number = format.number): string => {
            if (f.display === 'continuous' && f.scale !== 'time') {
                const n = numberValue(value);
                if (Number.isFinite(n)) return number(n);
            }
            return memberLabel(f, value as Value);
        };
        const describe = (f: FieldInstance, value: unknown) => `${f.label}: ${read(f, value, format.tooltipNumber)}`;
        const stack = cartesianStack(spec, xField, yField);
        const endpoint = stack?.endpoint ? stack.axis : undefined;
        const lengthAxis = stack?.axis ?? valueAxis(spec.mark, xField, yField);
        const noAxes = !xField && !yField;
        const isLine = spec.mark === 'line' && !noAxes, isArea = spec.mark === 'area' && !noAxes;
        // A categorical area keeps hit targets for its source records, but
        // there is no path to join or filled region to label.
        const axesOnly = isArea && !hasAreaExtent(xField, yField);
        const joined = isLine || (isArea && !axesOnly) || isTrail;
        const binX = xContinuous && xField?.scale === 'bin', binY = yContinuous && yField?.scale === 'bin';
        // Trails follow X. Areas run across the value axis or along Y for two bins.
        const alongY = isArea || endpoint ? lengthAxis === 'x' || (!lengthAxis && binY) : !isTrail && lineOrderAxis(xField, yField) === 'y';
        // x and y are where the mark is; for an area that is its upper edge, and bx and by its lower edge.
        // A missing series contributes zero at the previous series' endpoint.
        // Extra vertices belong only to the path, never to the source data.
        const levels = joined && stack && (stack.mode !== 'stack' || (isArea && xContinuous && yContinuous)) && seriesFields.length ? new Map<number, { x: number; y: number }>() : undefined;
        // A line is shared by all positions in one series of one pane. Keep the
        // facet path but omit the terminal axis members and individual measures.
        const lineFields = isLine ? distinct([...pane.row.branch.facets, ...pane.column.branch.facets, ...seriesFields]) : [];
        const lineId = (key: string) => JSON.stringify(['line', pane.id, key]);
        type Vertex = { order: number; x: number; y: number; bx: number; by: number; missing: boolean; positive: boolean; color: string; size: number; alpha: number; hit?: Primitive };
        const lines = new Map<string, { selected: boolean; seriesSelected: boolean; record: Row; transparent: boolean; points: Vertex[]; members?: Row[] }>();
        const box = { x0: sx(pane.column.offset), x1: sx(pane.column.offset + pane.column.size), y0: sy(pane.row.offset), y1: sy(pane.row.offset + pane.row.size) };
        // On a zoomed or panned axis some marks lie outside the pane. They are cut off at its edge.
        const moved = (leaf: AxisLeaf) => Boolean(leaf.scale?.full && (leaf.scale.domain[0] !== leaf.scale.full[0] || leaf.scale.domain[1] !== leaf.scale.full[1]));
        const cut = (leaf: AxisLeaf) => moved(leaf) || Boolean(leaf.scale?.fixed || leaf.scale?.output);
        const aggregateBar = isAggregateNumericBar(spec.mark, xField, yField);
        const dateX = xContinuous && xField?.scale === 'time', dateY = yContinuous && yField?.scale === 'time';
        const intervals = spec.mark === 'bar' || spec.mark === 'rect';
        const interval = spec.mark === 'rect' && spec.rectFromBaseline;
        const rectX = interval && xContinuous && !binX ? rectSpan(pane.xAxis ?? columns.leaves[pane.column.start], px) : undefined;
        const rectY = interval && yContinuous && !binY ? rectSpan(pane.yAxis ?? rows.leaves[pane.row.start], py) : undefined;
        const dateBar = spec.mark === 'bar' && (dateX || dateY);
        const unit = dateBar && dateX !== dateY && !binX && !binY ? (dateX ? xField : yField)?.timeUnit : undefined;
        const clip: Box | undefined = aggregateBar || dateBar || binX || binY || cut(pane.xAxis ?? columns.leaves[pane.column.start]) || cut(pane.yAxis ?? rows.leaves[pane.row.start]) ? box : undefined;
        const labelValue = textField ?? (xField?.aggregate ? xField : yField?.aggregate ? yField : undefined);
        const textWidths = spec.mark === 'text' && binX ? binTextRoom(pane, labelValue,
            value => px(pane.xAxis ?? columns.leaves[pane.column.start], value), box.x0, box.x1, true, r0, r1) : undefined;
        const textHeights = spec.mark === 'text' && binY ? binTextRoom(pane, labelValue,
            value => py(pane.yAxis ?? rows.leaves[pane.row.start], value), box.y0, box.y1, false, c0, c1) : undefined;
        // A pane that ranges over its own values on a channel reads its marks against that range.
        const paneFill = pane.members?.color || pane.domains?.color
            ? fillOf(colorField, pane.members?.color ?? model.colors, paneColor(model.colorScale, pane), pane.palette ? { ...ink, category: pane.palette } : ink, cells)
            : fill;
        const paneSize = paneChannel('size', sizeScale, pane, spec);
        // Graphic Walker keeps bars with a valid category and quantity even
        // when a visual bin is absent. The fallback is independent of its range.
        const binSize = spec.size && spec.instances[spec.size].scale === 'bin';
        const defaultAlpha = spec.mark === 'bar' && spec.opacity && spec.instances[spec.opacity].scale === 'bin' ? .96 : 1;
        // Fit the whole set to the cell, not to the scrolling window or each size
        // individually. Reserve the outer corners of stroked shapes, too.
        const largest = pane.marks[0]?.symbolSize;
        const side = Math.min(pane.column.size, pane.row.size);
        const hollow = spec.mark === 'point' && !ink.pointFilled;
        const stroke = Math.min(ink.pointStrokeWidth ?? 1.5, largest ? side / 4 : Infinity);
        const capacity = spec.mark === 'tick' ? pane.row.size : (side - (hollow ? 2 * stroke : 0)) ** 2;
        const symbolFit = largest ? Math.min(1, capacity / largest) : 1;
        const paneOpacity = paneChannel('opacity', opacityScale, pane);
        const paneShape = spec.shape ? paneChannel('shape', shapeScale, pane) : undefined;
        // Only values on the same side of zero as the log domain can be drawn.
        const placed = (leaf: AxisLeaf, value: number, record: Record<string, unknown>) => {
            if (leaf.scale!.type !== 'log') return true;
            const negative = leaf.scale!.domain[0] < 0;
            const field = leaf.branch.position;
            if (intervals && field?.scale === 'bin') {
                const bounds = record[field.field];
                return isBin(bounds) && (negative ? bounds[0] < 0 : bounds[1] > 0);
            }
            return negative ? value < 0 : value > 0;
        };
        // What counts as inside is the range of the axes themselves, without the margin a slot keeps around it.
        // A mark that lies wholly in that margin is outside the range and is not drawn.
        // Explicit output coordinates already include the requested margins.
        const inset = (leaf: AxisLeaf) => !leaf.scale?.output && scaleInsets(leaf);
        const xInset = xContinuous && inset(pane.xAxis ?? columns.leaves[pane.column.start]);
        const yInset = yContinuous && inset(pane.yAxis ?? rows.leaves[pane.row.start]);
        const range: Box | undefined = clip && {
            x0: clip.x0 + (xInset ? xInset.start : 0), x1: clip.x1 - (xInset ? xInset.end : 0),
            y0: clip.y0 + (yInset ? yInset.end : 0), y1: clip.y1 - (yInset ? yInset.start : 0),
        };
        const bar = (x: number, y: number, width: number, height: number, fill: string, extra: Partial<Primitive>) => {
            if (range && !clipRect(range, x, y, Math.max(width, 1e-6), Math.max(height, 1e-6))) return;
            const cut = clip ? clipRect(clip, x, y, width, height) : [x, y, width, height] as const;
            // A bar cut short has lost its rounded end.
            if (cut) rect('body', cut[0], cut[1], cut[2], cut[3], fill, extra.radius && (cut[2] < width - 1e-6 || cut[3] < height - 1e-6) ? { ...extra, radius: undefined } : extra);
            return cut;
        };
        // Marks drawn at one point are either in or out; bars, boxes, ticks and cells are cut to what is inside.
        const pointLike = spec.mark !== 'bar' && spec.mark !== 'boxplot' && spec.mark !== 'tick' && spec.mark !== 'rect';
        type Spot = { x: number; y: number; align: 'left' | 'center' | 'right'; fill?: string };
        // Writes a label at the first spot that lies inside its pane and clear of the labels already written.
        const write = (value: string, width: number, spots: (Spot | false)[]) => {
            for (const spot of spots) {
                if (!spot) continue;
                const x0 = spot.align === 'left' ? spot.x : spot.align === 'right' ? spot.x - width : spot.x - width / 2;
                const next: [number, number, number, number] = [x0, spot.y - 10, x0 + width, spot.y + 2];
                if (next[0] < box.x0 + 1 || next[2] > box.x1 - 1 || next[1] < box.y0 || next[3] > box.y1) continue;
                if (written.some(w => next[0] < w[2] && next[2] > w[0] && next[1] < w[3] && next[3] > w[1])) continue;
                written.push(next);
                // Labels outside the window take their place all the same, so scrolling does not reshuffle them.
                if (next[2] >= left && next[0] <= bodyRight && next[3] >= top && next[1] <= axisY) text('body', spot.x, spot.y, value, { align: spot.align, fontSize: 10, fill: spot.fill ?? ink.text });
                return;
            }
        };
        const labelOf = (record: Record<string, unknown>) => {
            const raw = record[resultKey(labelField!)];
            if (raw == null) return '';
            return read(labelField!, raw);
        };
        const sectorLabels = new Map<string, (Sector & { x: number; y: number; color: string; label: string; width: number })[]>();
        // With aggregate positions, Color alone does not imply several bars share a stack.
        const counts = new Map<number, number>();
        const datePosition = dateBar && !!lengthAxis;
        const intervalPosition = datePosition || ((binX || binY) && !!lengthAxis);
        const intervalOnY = intervalPosition && lengthAxis === 'x';
        if ((aggregateBar || intervalPosition) && labelField) for (const mark of pane.marks) {
            if (!Number.isFinite(mark.end)) continue;
            const at = positionValue(intervalOnY ? yField! : xField!, mark.record);
            if (Number.isFinite(at)) counts.set(at, (counts.get(at) ?? 0) + 1);
        }
        // Use the same projected interval for the mark and for label clearance.
        // A calendar month need not have the same length as its neighbour.
        const dateBand = (leaf: AxisLeaf, value: number, near: number) => {
            if (!unit) return;
            const end = periodEnd(value, unit);
            if (!Number.isFinite(end)) return;
            const far = dateX ? px(leaf, end) : py(leaf, end);
            if (leaf.scale!.output) {
                const { center, width } = rangedBand(near, far, dateX, .25);
                return { center, size: width };
            }
            return { center: (near + far) / 2, size: Math.max(1, Math.abs(far - near) - 1) };
        };
        // Check both sides in screen order. One close pair must not suppress
        // labels on other dates. Only populated periods reserve space.
        type DateSlot = { center: number; size?: number; gaps: [number, number] };
        const dates = new Map<number, DateSlot>();
        if (datePosition && counts.size) {
            const leaf = dateY ? pane.yAxis ?? rows.leaves[pane.row.start] : pane.xAxis ?? columns.leaves[pane.column.start];
            for (const value of counts.keys()) {
                const center = dateY ? py(leaf, value) : px(leaf, value);
                const band = dateBand(leaf, value, center);
                dates.set(value, { center: band?.center ?? center, size: band?.size, gaps: [Infinity, Infinity] });
            }
            const ordered = [...dates.values()].sort((a, b) => a.center - b.center);
            for (let i = 1; i < ordered.length; i++) {
                const a = ordered[i - 1], b = ordered[i];
                a.gaps[1] = b.gaps[0] = b.center - a.center - ((a.size ?? 0) + (b.size ?? 0)) / 2;
            }
        }
        const besideDate = (date: DateSlot | undefined, side: 0 | 1, thickness: number, span: number, x: number, y: number) => {
            // Zoom may cut through the middle of a period. The edge facing
            // the proposed label must be visible even if the centre is not.
            const edge = unit ? (side ? 1 : -1) * thickness / 2 : 0;
            if (!date || (range && !inside(range, dateY ? x : x + edge, dateY ? y + edge : y))) return false;
            // Drilled gaps already exclude both calendar intervals. An exact
            // timestamp needs room for the two halves of the neighbouring bars.
            const occupied = unit ? 0 : sizeRange ? Math.max(thickness, ...sizeRange) : Math.max(thickness, metrics.aggregateBarWidth);
            // Text spans [baseline - 10, baseline + 2]. A horizontal bar
            // leaves a pixel above and below its label, including at 20px steps.
            return date.gaps[side] >= occupied + span + (dateY ? 2 : 8);
        };
        type Cell = { x: number; y: number; width: number; height: number; color: string;
            label: string; labelWidth: number; extra: Partial<Primitive> };
        const cellsToPaint: Cell[] = [];
        // An omitted palette member can still have a useful label. Reserve
        // space for the painted cells first, regardless of the drawing order.
        const emptyLabels: { value: string; width: number; spots: (Spot | false)[] }[] = [];
        const writeCell = (unpainted: boolean, value: string, width: number, spots: (Spot | false)[]) => {
            if (unpainted) emptyLabels.push({ value, width, spots });
            else write(value, width, spots);
        };
        for (const mark of pane.marks) {
            // Points of a line outside the window still shape the visible segments.
            if (!joined && (mark.row < r0 || mark.row >= r1 || mark.column < c0 || mark.column >= c1)) continue;
            if (spec.mark === 'arc' && !Number.isFinite(mark.start)) continue;
            const { record } = mark;
            const rowLeaf = pane.yAxis ?? rows.leaves[mark.row], columnLeaf = pane.xAxis ?? columns.leaves[mark.column];
            const xValue = mark.box && lengthAxis === 'x' ? mark.box.median : endpoint === 'x' ? mark.end : xContinuous ? positionValue(xField!, record, spec.mark) : 0;
            const yValue = mark.box && lengthAxis === 'y' ? mark.box.median : endpoint === 'y' ? mark.end : yContinuous ? positionValue(yField!, record, spec.mark) : 0;
            let missing = !Number.isFinite(xValue) || !Number.isFinite(yValue) || (xContinuous && !placed(columnLeaf, xValue, record)) || (yContinuous && !placed(rowLeaf, yValue, record));
            // An unknown position has no order in a line. A missing measure at
            // a known position still breaks the line at that point.
            if (missing && (!joined || !Number.isFinite(alongY ? yValue : xValue))) continue;
            // A midpoint must be calculated before scaling. Only interval marks
            // use the midpoint of the projected edges on a non-linear scale.
            const xBin = intervals && binX ? binAt(columnLeaf, record[xField.field], px, spec.mark === 'bar') : undefined;
            const yBin = intervals && binY ? binAt(rowLeaf, record[yField.field], py, spec.mark === 'bar') : undefined;
            if (intervals && ((binX && !xBin) || (binY && !yBin))) continue;
            let x = xBin?.center ?? (xContinuous ? px(columnLeaf, xValue) : sx(columnLeaf.offset + columnLeaf.size / 2));
            let y = yBin?.center ?? (yContinuous ? py(rowLeaf, yValue) : sy(rowLeaf.offset + rowLeaf.size / 2));
            // A drilled date spans one calendar period, even if the next period is
            // absent or has a different length. This also covers a lone date axis.
            const date = dates.size ? dates.get(dateX ? xValue : yValue) : undefined;
            const period = unit && (date ?? (dateX ? dateBand(columnLeaf, xValue, x) : dateBand(rowLeaf, yValue, y)));
            const band = period?.size;
            if (period) {
                if (dateX) x = period.center;
                else y = period.center;
            }
            let bx = x, by = y;
            if (isArea && lengthAxis) {
                // The edges are where the mark's interval starts and ends, which under a stack is not its own value.
                missing ||= !Number.isFinite(mark.start) || !Number.isFinite(mark.end);
                if (lengthAxis === 'x') { bx = intervalPixel(columnLeaf, mark.start, px); x = px(columnLeaf, mark.end); }
                else { by = intervalPixel(rowLeaf, mark.start, py); y = py(rowLeaf, mark.end); }
            } else if (isArea && !missing && (binX || binY)) {
                // Two pre-binned channels form a horizontal ribbon from each X
                // midpoint to its upper bound. Dates span from their baseline.
                if (binX && binY) bx = px(columnLeaf, record[xField.field][1]);
                else if (dateX) bx = intervalOrigin(columnLeaf, px);
                else if (dateY) by = intervalOrigin(rowLeaf, py);
            }
            const color = paneFill(record);
            // Where the record sits on size and opacity. Without a value there it keeps the default look.
            const sizeLevel = paneSize && mark.symbolSize === undefined ? level(paneSize, record, true) : NaN;
            const sized = Number.isFinite(sizeLevel);
            const opacityLevel = paneOpacity ? level(paneOpacity, record) : NaN;
            const alpha = !Number.isFinite(opacityLevel) ? defaultAlpha : opacityRange ? Math.min(1, Math.max(0, inRange(opacityRange, opacityLevel))) : opacityAt(opacityLevel);
            const shapeIndex = paneShape ? memberIndex(paneShape, record[resultKey(paneShape.field)] as Value) : -1;
            const symbol = shapeIndex < 0 ? undefined : shapes[shapeIndex % shapes.length];
            const label = !axesOnly && labelField && !mark.outlier ? labelOf(record) : '';
            const labelWidth = label ? textWidth(label, 10) : 0;
            const keys = mark.box ? groups : mark.outlier ? outlierKeys : dimensions;
            const id = missing ? '' : JSON.stringify([pane.row.branch.order, pane.column.branch.order, ...keys.map(f => valueKey(record[resultKey(f)]))]);
            let selected = selecting && state.selected!.has(id);
            let vertex: Vertex | undefined;
            if (joined) {
                // Follow the data order even when a continuous axis runs backwards.
                const order = alongY ? (yContinuous ? (isArea || dateY || binY ? yValue : -yValue) : bandIndex(pane.row, mark.row)) : (xContinuous ? xValue : bandIndex(pane.column, mark.column));
                if (Number.isFinite(order)) {
                    if (levels && !missing && !levels.has(order)) {
                        levels.set(order, isArea ? { x: bx, y: by } : lengthAxis === 'x' ? { x: px(columnLeaf, mark.start), y } : { x, y: py(rowLeaf, mark.start) });
                    }
                    const key = JSON.stringify(seriesFields.map(f => valueKey(record[resultKey(f)])));
                    const line = lines.get(key) ?? {
                        selected: false, transparent: false, seriesSelected: isLine && selecting && state.selected!.has(lineId(key)), record, points: [],
                        members: isLine && (spec.limit || spec.hasAggregateFilter) ? [] : undefined,
                    };
                    selected ||= line.seriesSelected;
                    vertex = { order, x, y, bx, by, missing, positive: mark.end >= mark.start, color, size: sizeLevel, alpha };
                    line.transparent ||= alpha === 0;
                    line.points.push(vertex);
                    if (!missing) line.members?.push(record);
                    line.selected ||= selected;
                    lines.set(key, line);
                }
            }
            if (missing) continue;
            if (range && pointLike && !inside(range, x, y)) continue;
            const selection: Selection = { id, paneId: pane.id, rowPath: rowLeaf.path, columnPath: columnLeaf.path,
                predicates: (mark.box ? boxPredicates : dimensions).map(f => ({ field: f.field, value: record[f.field] as Value })), values: mark.box ? { ...record, ...mark.box } : record };
            const extra: Partial<Primitive> = { selection, tooltip: described.map(f => {
                const value = record[resultKey(f)];
                return mark.stackTotal !== undefined && f.field === yField!.field && !f.aggregate
                    ? `${words.recordValue(f.label)}: ${read(f, value, format.tooltipNumber)}` : describe(f, value);
            }).join('\n') };
            if (mark.stackTotal !== undefined) extra.tooltip += `\n${words.stackTotal}: ${format.tooltipNumber(mark.stackTotal)}`;
            if (mark.share !== undefined) extra.tooltip += `\n${words.share}: ${format.share(mark.share)}`;
            const fade = alpha * (selecting && !selected ? dimmed : 1);
            if (fade < 1) extra.opacity = fade;
            if (spec.mark === 'arc') {
                if (!mark.sector) continue;
                const { start, end, inner, outer } = mark.sector;
                if (![inner, outer, start, end].every(Number.isFinite)) continue;
                if (mark.angleShare !== undefined) {
                    const shareLabel = mark.magnitudeTotal === undefined ? words.share
                        : `${words.magnitudeShare ?? words.share} (${format.tooltipNumber(mark.magnitudeTotal)})`;
                    extra.tooltip += `\n${shareLabel}: ${mark.magnitudeTotal === 0 ? '—' : format.share(mark.angleShare)}`;
                }
                // A paper-coloured stroke on both sides can erase the entire
                // fill of a thin ring or sliver, especially in a raw chart.
                const outline = outer - inner >= 2 && (end - start) * 2 * Math.PI * outer >= 2
                    ? { stroke: ink.paper, strokeWidth: 1 } : {};
                items.push({ kind: 'shape', layer: 'body', x, y, path: sector(inner, outer, start, end), sector: mark.sector, fill: color, ...outline, ...extra });
                if (labelField && outer > inner && end > start && fade > 0) {
                    const key = `${mark.row}|${mark.column}`;
                    const sectors = sectorLabels.get(key) ?? [];
                    sectors.push({ inner, outer, start, end, x, y, color, label, width: labelWidth });
                    sectorLabels.set(key, sectors);
                }
            } else if (spec.mark === 'boxplot') {
                // The box sits in the member step across the value axis. Groups share the step side by side.
                const flat = lengthAxis === 'x';
                const group = flat ? rowLeaf : columnLeaf;
                const [index, count] = mark.slot ?? [0, 1];
                // Size must mean the same thickness at sparse and crowded members.
                // Use the same step for each box but center only the slots present here.
                const slots = sizeScale && model.boxSlotCount ? model.boxSlotCount : count;
                let room = group.kind === 'continuous' ? barAt(group, slots) : group.size * metrics.barFill / slots;
                const field = group.branch.position;
                const bounds = group.kind === 'continuous' && field?.scale === 'bin' && record[field.field];
                if (isBin(bounds) && bounds[0] < bounds[1]) {
                    // Sparse tails inflate the average gap. Keep the whole
                    // group inside the nearer edge on a warped axis too.
                    const middle = flat ? y : x;
                    const project = flat ? py : px;
                    const radius = Math.min(Math.abs(project(group, bounds[0]) - middle), Math.abs(project(group, bounds[1]) - middle));
                    if (radius > 0) room = Math.min(room, 2 * radius * metrics.barFill / slots);
                }
                const available = slots > 1 ? room - Math.min(1, room / 4) : room;
                // Fit and the automatic sheet limit can leave less than one pixel per group.
                const width = Math.max(1, sized && sizeRange ? fitSize(available, sizeLevel, sizeRange)
                    : Math.min(28, available) * (sized ? thicknessShare(sizeLevel) : 1));
                const thickness = isBin(bounds) ? Math.min(width, room) : width;
                const center = (flat ? y : x) + (index - (count - 1) / 2) * room;
                const reach = mark.outlier ? 4 : thickness / 2;
                if (center + reach < (flat ? top : left) || center - reach > (flat ? axisY : bodyRight)) continue;
                const at = (value: number) => flat ? px(columnLeaf, value) : py(rowLeaf, value);
                if (mark.outlier) {
                    const ox = flat ? at(mark.start) : center, oy = flat ? center : at(mark.start);
                    if (!range || inside(range, ox, oy)) items.push({ kind: 'symbol', layer: 'body', x: ox, y: oy, size: 18, fill: 'transparent', stroke: color, strokeWidth: 1, ...extra });
                    continue;
                }
                const box = mark.box!, measure = flat ? xField! : yField!;
                const statistic = measure.scale === 'time' ? (value: number) => timeLabel(value, measure.timeUnit, format) : format.tooltipNumber;
                const tooltip = [...groups.map(f => describe(f, record[resultKey(f)])), measure.label,
                    ...([[words.upperWhisker, box.high], [words.upperQuartile, box.q3], [words.median, box.median], [words.lowerQuartile, box.q1], [words.lowerWhisker, box.low]] as const).map(([name, value]) => `${name}: ${statistic(value)}`),
                    `${words.records}: ${box.count}`].join('\n');
                // A stretch along the value axis, `across` px wide and at least `least` px long.
                const stretch = (from: number, to: number, across: number, color: string, least = 1, opacity = extra.opacity) => {
                    const a = Math.min(at(from), at(to)), length = Math.max(least, Math.abs(at(to) - at(from)));
                    const start = Math.abs(at(to) - at(from)) < least ? a - least / 2 : a;
                    if (flat) bar(start, center - across / 2, length, across, color, { ...extra, tooltip, opacity });
                    else bar(center - across / 2, start, across, length, color, { ...extra, tooltip, opacity });
                };
                // Drawing the whisker under a translucent box leaves a stripe through its body.
                const whisker = Math.min(1, thickness / 2);
                if (box.low < box.q1) stretch(box.low, box.q1, whisker, color, 0);
                if (box.high > box.q3) stretch(box.q3, box.high, whisker, color, 0);
                stretch(box.low, box.low, thickness / 2, color);
                stretch(box.high, box.high, thickness / 2, color);
                // A box too short to hold a median line, as when it has a single record, is drawn as a dash.
                const short = Math.abs(at(box.q3) - at(box.q1)) < 4;
                stretch(box.q1, box.q3, thickness, color, short ? 2 : 1);
                if (!short && alpha > 0) {
                    // A translucent fill reads against the paper. Keep its median distinct while preserving selection dimming.
                    const median = alpha < 0.5 ? ink.text : ink.paper;
                    stretch(box.median, box.median, thickness, median, 2, selecting && !selected ? dimmed : 1);
                }
            } else if (spec.mark === 'tick') {
                // A tick is a short line across its value axis. Between two value axes it stands upright.
                const length = (leafSize: number, continuous: boolean) => tickLength(continuous ? 14 : Math.max(3, leafSize * metrics.barFill), sizeLevel, sizeRange);
                const upright = noAxes || binY || (xContinuous && !(binX && yContinuous));
                if (mark.symbolSize !== undefined) {
                    const h = mark.symbolSize * symbolFit, w = Math.min(2, columnLeaf.size);
                    bar(x - w / 2, y - h / 2, w, h, color, extra);
                } else if (upright) { const h = length(rowLeaf.size, yContinuous); bar(Math.round(x) - 1, y - h / 2, 2, h, color, extra); }
                else { const w = length(columnLeaf.size, xContinuous); bar(x - w / 2, Math.round(y) - 1, w, 2, color, extra); }
                if (label) write(label, labelWidth, upright ? [{ x: x + 5, y: y + 4, align: 'left' }, { x: x - 5, y: y + 4, align: 'right' }] : [{ x, y: y - 5, align: 'center' }, { x, y: y + 14, align: 'center' }]);
            } else if (spec.mark === 'bar' && !noAxes && !lengthAxis) {
                if (xContinuous && yContinuous) {
                    // A bin spans its own edges. On a custom range the second
                    // coordinate of a date stays at the pane's left or bottom.
                    const originX = intervalOrigin(columnLeaf, px), originY = intervalOrigin(rowLeaf, py);
                    const width = xBin?.width ?? Math.max(1, Math.abs(x - originX));
                    const height = yBin?.width ?? Math.max(1, Math.abs(y - originY));
                    cellsToPaint.push({
                        x: xBin?.center ?? Math.min(originX, x) + width / 2,
                        y: yBin?.center ?? Math.max(originY, y) - height / 2,
                        width, height, color, label, labelWidth, extra,
                    });
                    continue;
                }
                // Size controls the date or bin thickness, otherwise the first category
                // axis. An omitted axis always fills the available space.
                const interval = band ?? xBin?.width ?? yBin?.width;
                const extent = (step: number, member: boolean, continuous: boolean, resize: boolean) => {
                    if (continuous) return sized && sizeRange ? Math.min(interval ?? Infinity, Math.max(1, inRange(sizeRange, sizeLevel)))
                        : (interval ?? metrics.aggregateBarWidth) * (sized ? thicknessShare(sizeLevel) : 1);
                    if (!member) return step;
                    if (!resize || !sized) return step * .9;
                    if (!sizeRange) return step * .9 * thicknessShare(sizeLevel);
                    return fitSize(step, sizeLevel, sizeRange);
                };
                const width = extent(columnLeaf.size, !!xField, xContinuous, !yContinuous);
                const height = extent(rowLeaf.size, !!yField, yContinuous, !xField);
                cellsToPaint.push({ x, y, width, height, color, label, labelWidth, extra });
            } else if (spec.mark === 'bar' && !noAxes) {
                if (!Number.isFinite(mark.start) || !Number.isFinite(mark.end)) continue;
                const slim = sized && !sizeRange ? thicknessShare(sizeLevel) : 1;
                // A thickness set in px may not spill over the member's own step.
                const thick = (full: number, step: number) => !sized && binSize ? Math.min(step, metrics.aggregateBarWidth)
                    : sized && sizeRange ? Math.min(step, Math.max(1, inRange(sizeRange, sizeLevel))) : full * slim;
                const horizontal = lengthAxis === 'x';
                const across = horizontal ? rowLeaf : columnLeaf;
                const bin = horizontal ? yBin : xBin;
                let thickness: number;
                if (bin) {
                    thickness = thick(bin.width, bin.width);
                } else if (band !== undefined) {
                    thickness = thick(band, band);
                } else {
                    thickness = thick(across.kind === 'continuous' ? barAt(across) : Math.max(1, across.size * metrics.barFill), across.size);
                }
                // The far end of the bar is rounded where the theme asks for it.
                const round = ink.barRadius ?? 0;
                // A stack label stays beside its own segment or within it.
                // A single bar is labelled past its end, or just inside the end when there is no room.
                const piled = aggregateBar ? (counts.get(xValue) ?? 0) > 1
                    : mark.stackTotal !== undefined || (Boolean(stack) && seriesFields.length > 0)
                        || (intervalPosition && !!stack && (counts.get(intervalOnY ? yValue : xValue) ?? 0) > 1);
                const leaf = horizontal ? columnLeaf : rowLeaf;
                const { type, domain, output } = leaf.scale!;
                const start = intervalStart(leaf, mark.start);
                // Clip the real interval before giving a zero-length log bar its half-pixel hit target.
                if (type === 'log' && !output && mark.start === 0) {
                    // An excluded bar can touch the baseline at the domain edge.
                    // Fractional facet offsets can turn that contact into a visible
                    // sliver after projection. Only real zero-length targets get a pixel.
                    const low = Math.min(...domain), high = Math.max(...domain);
                    if (start === mark.end ? start < low || start > high
                        : Math.max(start, mark.end) <= low || Math.min(start, mark.end) >= high) continue;
                }
                if (mark.start === mark.end && (mark.start < Math.min(...domain) || mark.start > Math.max(...domain))) continue;
                // Flip a zero label only at an edge. A collision in the middle
                // is another label, so putting this one across zero could misidentify a bar.
                const zero = !piled && mark.start === mark.end;
                const project = horizontal ? px : py;
                const a = intervalPixel(leaf, mark.start, project), b = project(leaf, mark.end);
                // Caps and labels point away from the baseline. At an endpoint, grow inward.
                let forward = horizontal ? b > a : b < a;
                if (a === b) {
                    forward = start !== domain[1];
                    if (output) {
                        if (output.span < 0) forward = !forward;
                        const at = horizontal ? a - box.x0 : box.y1 - a;
                        if (at <= 0 || at >= leaf.size) forward = at <= 0;
                    }
                }
                const length = Math.max(.5, Math.abs(b - a));
                // Leave ordinary zero marks at their anchor. Clipped and log axes need the hit target inside.
                const offset = b < a || (a === b && (clip || type === 'log') && forward !== horizontal) ? a - length : a;
                // With stacking disabled, a transparent bar can overlap a
                // painted one. Rank the painted bars above unranked hits
                // and let them claim their label positions first.
                const unpainted = alpha === 0 || isTransparent(color);
                if (!unpainted && (colorField || paneOpacity)) extra.zindex = 1;
                if (horizontal) {
                    const visible = bar(offset, y - thickness / 2, length, thickness, color, round ? { ...extra, radius: forward ? [0, round, round, 0] : [round, 0, 0, round] } : extra);
                    const end = b, out = forward ? 1 : -1, fits = Math.abs(b - a) >= labelWidth + 8 && thickness >= 11;
                    if (label && visible) {
                        const at = piled ? (a + b) / 2 : end - out * (labelWidth / 2 + 4);
                        const beside = !fits && length >= labelWidth + 8;
                        writeCell(unpainted, label, labelWidth, [
                            !piled && { x: end + out * 4, y: y + 4, align: forward ? 'left' : 'right' },
                            zero && (forward ? end + labelWidth + 5 > box.x1 : end - labelWidth - 5 < box.x0)
                                && { x: end - out * 4, y: y + 4, align: forward ? 'right' : 'left' },
                            piled && fits && { x: at, y: y + 4, align: 'center', fill: inkOn(color) },
                            !piled && fits && { x: end - out * 4, y: y + 4, align: forward ? 'right' : 'left', fill: inkOn(color) },
                            beside && besideDate(date, 0, thickness, 12, at, y) && { x: at, y: y - thickness / 2 - 3, align: 'center' },
                            beside && besideDate(date, 1, thickness, 12, at, y) && { x: at, y: y + thickness / 2 + 11, align: 'center' },
                        ]);
                    }
                } else {
                    const visible = bar(x - thickness / 2, offset, thickness, length, color, round ? { ...extra, radius: forward ? [round, round, 0, 0] : [0, 0, round, round] } : extra);
                    const end = b, fits = Math.abs(b - a) >= 14 && thickness >= labelWidth + 2;
                    if (label && visible) {
                        const at = piled ? (a + b) / 2 : end + (forward ? 8 : -8);
                        const beside = !fits && length >= 14;
                        writeCell(unpainted, label, labelWidth, [
                            !piled && { x, y: forward ? end - 4 : end + 12, align: 'center' },
                            zero && (forward ? end - 14 < box.y0 : end + 14 > box.y1)
                                && { x, y: forward ? end + 12 : end - 4, align: 'center' },
                            fits && { x, y: at + 4, align: 'center', fill: inkOn(color) },
                            beside && besideDate(date, 1, thickness, labelWidth, x, at) && { x: x + thickness / 2 + 4, y: at + 4, align: 'left' },
                            beside && besideDate(date, 0, thickness, labelWidth, x, at) && { x: x - thickness / 2 - 4, y: at + 4, align: 'right' },
                        ]);
                    }
                }
            } else if (spec.mark === 'text') {
                // Bins change position on a numeric scale but still identify a text table's cells.
                const cell = (!xContinuous || binX) && (!yContinuous || binY);
                const shown = markText(labelValue, record, format, cell);
                if (!shown) continue;
                let fontSize = markFontSize(sizeLevel, sizeRange);
                let width = cell ? columnLeaf.size - 6 : Infinity;
                const fill = colorField ? color : ink.text;
                if (binX || binY) {
                    const height = Math.min(rowLeaf.size, textHeights?.get(mark.column)?.get(y) ?? Infinity);
                    const before = x - box.x0, after = box.x1 - x;
                    width = Math.min(width, textWidths?.get(mark.row)?.get(x) ?? Infinity, Math.max(before, after, 2 * Math.min(before, after)));
                    fontSize = Math.min(fontSize, Math.floor(height / 1.2));
                    if (fontSize < 6 || (width < textWidth('…', fontSize) && width < textWidth(shown, fontSize))) {
                        // Even an ellipsis cannot fit. Keep a small target for the
                        // original value and tooltip until the viewer zooms in.
                        const w = Math.max(1, Math.min(4, width)), h = Math.max(1, Math.min(4, height));
                        rect('body', x - w / 2, y - h / 2, w, h, fill, extra);
                        continue;
                    }
                    // Large Size settings need more than the normal 7px inset.
                    const aligned = Math.max(box.y0 + fontSize * .6, Math.min(box.y1 - fontSize * .6, y));
                    if (aligned !== y) extra.dy = aligned - y;
                }
                const content = width === Infinity ? shown : fitText(shown, width, fontSize) || (binX || binY ? '…' : '');
                const half = binX || binY ? textWidth(content, fontSize) / 2 : 0;
                const list = noAxes && (labelValue?.display === 'discrete' || columnLeaf.size > bodyRight - left);
                const align = list || x - half < box.x0 ? 'left' : x + half > box.x1 ? 'right' : 'center';
                text('body', list ? sx(columnLeaf.offset) + 3 : x, y + fontSize * 0.36, content, { align, fill, fontSize, ...extra });
            } else if (noAxes && (spec.mark === 'rect' || spec.mark === 'bar' || spec.mark === 'area')) {
                // Every record shares this centre. Paint the widest cells first
                // so smaller records can still be selected and labelled.
                const side = (step: number) => sized && sizeRange ? fitSize(step, sizeLevel, sizeRange)
                    : (step - 1) * (sized ? .3 + .7 * sizeLevel : 1);
                cellsToPaint.push({ x, y, width: side(columnLeaf.size), height: side(rowLeaf.size), color, label, labelWidth, extra });
            } else if (spec.mark === 'rect') {
                const xSpan = rectX?.(x, xValue), ySpan = rectY?.(y, yValue);
                if ((rectX && !xSpan) || (rectY && !ySpan)) continue;
                if (xSpan) x = xSpan.center;
                if (ySpan) y = ySpan.center;
                // Size shrinks cells about their center. A continuous interval
                // must still reach its value, even if the other axis is sized.
                const share = sized ? 0.3 + 0.7 * sizeLevel : 1;
                // A one-pixel gap can erase a whole category in a short output range.
                const width = xSpan?.size ?? (xBin?.width ?? (xContinuous ? 10 : cellSide(columnLeaf, pane.column))) * share;
                const height = ySpan?.size ?? (yBin?.width ?? (yContinuous ? 10 : cellSide(rowLeaf, pane.row))) * share;
                // Vega visits unranked marks first, then nonzero z-indices in
                // increasing order. Keep unfilled hits behind painted marks.
                // Within each set the smaller nested interval stays on top.
                const empty = alpha === 0 || isTransparent(color);
                const area = xSpan || ySpan ? width * height : 0;
                const zindex = empty ? -(1 + area) : 1 / (1 + area);
                bar(x - width / 2, y - height / 2, width, height, color, { ...extra, zindex });
                if (label && alpha !== 0 && width >= labelWidth + 4 && height >= 12) {
                    writeCell(empty, label, labelWidth, [{ x, y: y + 4, align: 'center', fill: inkOn(color) }]);
                }
            } else if (joined || axesOnly) {
                // A path width is a length, but a symbol size is an area. Keep a
                // visible margin around the path and outline the symbol against it.
                let hit: Primitive;
                if (symbol && !isArea) {
                    const width = isTrail ? trailWidth(sizeLevel, paneSize) : sized ? lineWidth(sizeLevel) : ink.lineWidth ?? 1.8;
                    const diameter = 8 + Math.min(8, width);
                    hit = { kind: 'symbol', layer: 'body', x, y, symbol, size: diameter ** 2, fill: color,
                        stroke: ink.paper, strokeWidth: 1.25, ...extra };
                } else if (isLine) hit = { kind: 'symbol', layer: 'body', x, y, size: 22, fill: color, ...extra };
                else {
                    const diameter = isTrail ? Math.max(8, trailWidth(sizeLevel, paneSize)) : 8;
                    // Without an area to dim, outline the selected hit target.
                    // Image exports build a fresh scene with no selection.
                    hit = { kind: 'symbol', layer: 'body', x, y, size: diameter ** 2, fill: 'transparent', ...extra,
                        opacity: axesOnly && !selected ? 0 : undefined,
                        ...(axesOnly && selected && { stroke: ink.muted, strokeWidth: 1.5 }) };
                }
                if (alpha === 0 && vertex) {
                    hit.aria = false;
                    vertex.hit = hit;
                }
                items.push(hit);
                if (label) write(label, labelWidth, isLine
                    ? [{ x, y: y - 7, align: 'center' }, { x, y: y + 15, align: 'center' }]
                    : [{ x, y: y - 6, align: 'center' }]);
            } else {
                const area = mark.symbolSize !== undefined ? mark.symbolSize * symbolFit : symbolArea(sizeLevel, sizeRange ?? pointRange, noAxes && spec.mark === 'line');
                const reach = Math.sqrt(area / Math.PI) + 3;
                // A point is hollow, with a transparent fill so the inside still takes the pointer. A circle is filled.
                items.push(hollow ? { kind: 'symbol', layer: 'body', x, y, size: area, symbol, fill: 'transparent', stroke: color, strokeWidth: stroke, ...extra }
                    : { kind: 'symbol', layer: 'body', x, y, size: area, symbol, fill: color, ...extra });
                if (label) write(label, labelWidth, [{ x: x + reach, y: y + 4, align: 'left' }, { x, y: y - reach - 1, align: 'center' }, { x: x - reach, y: y + 4, align: 'right' }]);
            }
        }
        // A label must belong to a visible part of its own sector. Work from
        // the top down, including any covering sectors that have no label.
        for (const sectors of sectorLabels.values()) {
            const above: Sector[] = [];
            for (let i = sectors.length - 1; i >= 0; i--) {
                const s = sectors[i];
                const { inner, outer, start, end, x, y, color, label, width } = s;
                if (label && outer - inner >= 12 && end - start >= .05 - 1e-9) {
                    const margin = Math.hypot(width / 2, 6);
                    const sweep = Math.min(1, end - start);
                    // Keep ordinary pies' and rings' original label positions.
                    // A wide label can fit across a thin ring or a narrow slice
                    // even when a circle around that label does not fit.
                    const single = !spec.angle || !spec.radius;
                    const first = spec.radius && !spec.angle ? [0, .5] : [.5, single ? .62 : .55];
                    const spots = [first, [.5, .8], [.5, .3], [.25, .55], [.75, .55]].map(([part, ratio], index): Spot | false => {
                        const angle = start + part * sweep, r = inner + (outer - inner) * ratio;
                        if ((!single || index > 0) && !inSector(s, angle, r, margin)) return false;
                        if (above.some(next => (!single || overlap(s, next)) && inSector(next, angle, r, -margin))) return false;
                        return { x: x + Math.sin(angle * 2 * Math.PI) * r, y: y - Math.cos(angle * 2 * Math.PI) * r + 4, align: 'center', fill: inkOn(color) };
                    });
                    write(label, width, spots);
                }
                above.push(s);
            }
        }
        if (cellsToPaint.length) {
            const overlapping = xContinuous && yContinuous && !(binX && binY);
            // Keep transparent hit targets behind visible rectangles. The
            // smallest visible bar owns the label and pointer at their overlap.
            const byArea = paneSize || paneOpacity || xContinuous && yContinuous;
            const empty = (cell: Cell) => cell.extra.opacity === 0 || isTransparent(cell.color);
            if (byArea || cellsToPaint.some(empty)) cellsToPaint.sort((a, b) => {
                const priority = Number(empty(b)) - Number(empty(a));
                return priority || (byArea ? b.width * b.height - a.width * a.height : 0);
            });
            const top = new Map<string, Cell>();
            const stacks = new Map<number, Map<Cell, Spot[]>>();
            const at = (x: number, y: number): Spot => ({ x, y: y + 4, align: 'center' });
            for (const cell of cellsToPaint) {
                const { x, y, width, height, color, extra, label, labelWidth } = cell;
                const cut = bar(x - width / 2, y - height / 2, width, height, color, extra);
                if (!labelField || !cut || extra.opacity === 0) continue;
                if (!overlapping) {
                    top.set(`${x}|${y}`, cell);
                    continue;
                }
                // A bin paired with a date only overlaps other dates in that bin.
                const key = binX ? x : binY ? y : 0;
                let exposed = stacks.get(key);
                if (!exposed) {
                    exposed = new Map();
                    stacks.set(key, exposed);
                }
                // Bars anchored at the same baseline overlap even when their
                // centres differ. Remove covered candidates as we paint, even
                // if the new bar has no label or is too small to carry one.
                const [left, topEdge, w, h] = cut;
                for (const [lower, spots] of exposed) {
                    const half = lower.labelWidth / 2;
                    for (let i = spots.length - 1; i >= 0; i--) {
                        const p = spots[i];
                        if (p.x + half > left && p.x - half < left + w && p.y + 2 > topEdge && p.y - 10 < topEdge + h) spots.splice(i, 1);
                    }
                    if (!spots.length) exposed.delete(lower);
                }
                if (!label || w < labelWidth + 4 || h < 12) continue;
                const dx = labelWidth / 2 + 2, dy = Math.min(8, h / 2);
                exposed.set(cell, [at(left + w / 2, topEdge + h / 2),
                    at(left + w - dx, topEdge + dy), at(left + dx, topEdge + dy),
                    at(left + w - dx, topEdge + h - dy), at(left + dx, topEdge + h - dy)]);
            }
            for (const exposed of stacks.values()) for (const [cell, spots] of exposed) {
                const fill = inkOn(cell.color);
                writeCell(isTransparent(cell.color), cell.label, cell.labelWidth, spots.map(spot => ({ ...spot, fill })));
            }
            for (const { x, y, width, height, color, label, labelWidth } of top.values()) {
                if (!label) continue;
                if (width >= labelWidth + 4 && height >= 12) {
                    writeCell(isTransparent(color), label, labelWidth, [{ x, y: y + 4, align: 'center', fill: inkOn(color) }]);
                } else if (xContinuous && !yContinuous) {
                    writeCell(isTransparent(color), label, labelWidth, [{ x: x + width / 2 + 4, y: y + 4, align: 'left' }, { x: x - width / 2 - 4, y: y + 4, align: 'right' }]);
                } else if (yContinuous && !xContinuous) {
                    writeCell(isTransparent(color), label, labelWidth, [{ x, y: y - height / 2 - 4, align: 'center' }, { x, y: y + height / 2 + 13, align: 'center' }]);
                }
            }
        }
        for (const { value, width, spots } of emptyLabels) write(value, width, spots);
        // Areas that pile up do not cover each other and can be solid; areas that overlap must let the others show through.
        const areaOpacity = stack ? 0.85 : 0.5;
        let neighbors: ReturnType<typeof areaNeighbors> | undefined;
        for (const [key, { points, selected, record, transparent, members }] of lines) {
            type Point = typeof points[number];
            let vertices = points;
            // Each populated area run tapers to zero at its immediate neighbours.
            // When that is less work than scanning the whole axis, share one index
            // across all sparse series. Lines still need every point of their stroke.
            const sparse = isArea && levels && levels.size > 3 * points.length
                ? neighbors ??= areaNeighbors(levels.keys()) : undefined;
            if (levels && lines.size > 1) {
                const present = new Set<number>();
                for (const point of points) {
                    present.add(point.order);
                    // A zero belongs to the positive pile, even after a negative series.
                    if (!point.missing && (!isArea || point.positive)) {
                        levels.set(point.order, { x: point.x, y: point.y });
                    }
                }
                if (present.size < levels.size || points.some(p => p.missing)) {
                    vertices = [...points];
                    const adjacent = sparse ? new Set<number>() : undefined;
                    if (sparse && adjacent) for (const point of points) {
                        if (point.missing) continue;
                        const { before, after } = sparse.get(point.order)!;
                        if (before !== undefined) adjacent.add(before);
                        if (after !== undefined) adjacent.add(after);
                    }
                    for (const order of adjacent ?? levels.keys()) if (!present.has(order)) {
                        const pos = levels.get(order)!;
                        vertices.push({ ...points[0], ...pos, hit: undefined, bx: pos.x, by: pos.y, order, missing: false, size: NaN, alpha: NaN });
                    }
                }
            }
            // A repeated position is a gap only when every observation there is missing.
            if (isArea && points.some(p => p.missing)) {
                const populated = new Set(points.filter(p => !p.missing).map(p => p.order));
                vertices = vertices.filter(p => !p.missing || !populated.has(p.order));
            }
            vertices.sort((a, b) => a.order - b.order);
            // A missing value ends the current segment; the next valid point starts a new one.
            const segments: Point[][] = [];
            let open: Point[] | undefined;
            for (const point of vertices) {
                if (point.missing) { open = undefined; continue; }
                if (sparse && open) {
                    // Do not draw a diagonal stroke through the omitted, zero-thickness run.
                    const previous = open[open.length - 1].order;
                    if (point.order !== previous && point.order !== sparse.get(previous)!.after) open = undefined;
                }
                if (!open) segments.push(open = []);
                open.push(point);
            }
            if (!segments.length) continue;
            if (isTrail) {
                const visible = {
                    x0: Math.max(box.x0, left), x1: Math.min(box.x1, bodyRight),
                    y0: Math.max(box.y0, top), y1: Math.min(box.y1, axisY),
                };
                if (visible.x0 >= visible.x1 || visible.y0 >= visible.y1) continue;
                const first = segments[0][0];
                const path = segments.map(segment => trailPath(segment.map(p => ({
                    x: p.x, y: p.y, width: trailWidth(p.size, paneSize),
                })), visible)).join('');
                if (path) items.push({ kind: 'shape', layer: 'body', x: 0, y: 0, path, fill: first.color,
                    opacity: first.alpha * (selecting && !selected ? dimmed : 1) });
                continue;
            }
            // A line or an area has one color. With a measure on color only its points are tinted.
            const color = colorField?.display === 'continuous' && !colorField.dimension ? ink.mark : points[0].color;
            // It has one width and one opacity too: the average over its points, which for a dimension is the member's own.
            const drawn = segments.flat();
            const mean = (values: number[]) => { const finite = values.filter(Number.isFinite); return finite.length ? finite.reduce((a, b) => a + b, 0) / finite.length : NaN; };
            const sizeLevel = mean(drawn.map(p => p.size));
            const alpha = mean(drawn.map(p => p.alpha));
            const faded = (selecting && !selected ? dimmed : 1) * (Number.isFinite(alpha) ? alpha : 1);
            // A nonzero series average paints the entire area or line. An
            // isolated line vertex has no stroke to reveal a transparent point.
            if (transparent && faded > 0) for (const segment of segments) {
                if (isArea || segment.length > 1) for (const p of segment) if (p.hit) p.hit.aria = true;
            }
            const at = (x: number, y: number) => `${x.toFixed(1)},${y.toFixed(1)}`;
            if (isArea) for (const segment of segments) {
                const [only] = segment;
                // One point has no extent along the axis, so it is drawn as a thin bar from edge to edge.
                if (segment.length === 1) { bar(Math.min(only.x, only.bx) - (alongY ? 0 : 1.5), Math.min(only.y, only.by) - (alongY ? 1.5 : 0),
                    alongY ? Math.max(1, Math.abs(only.x - only.bx)) : 3, alongY ? 3 : Math.max(1, Math.abs(only.y - only.by)), color, { opacity: faded * areaOpacity }); continue; }
                // Out along the upper edge and back along the lower one.
                const outline: [number, number][] = [...segment.map(p => [p.x, p.y] as [number, number]), ...[...segment].reverse().map(p => [p.bx, p.by] as [number, number])];
                const shown = clip ? clipPolygon(clip, outline) : outline;
                if (shown.length > 2) items.push({ kind: 'shape', layer: 'body', x: 0, y: 0, fill: color, opacity: faded * areaOpacity, path: `M${shown.map(p => at(p[0], p[1])).join('L')}Z` });
            }
            const strokes = segments.flatMap(segment => { const line = segment.map(p => [p.x, p.y] as [number, number]); return clip ? clipLine(clip, line) : [line]; });
            if (!strokes.length) continue;
            let seriesSelection: Selection | undefined;
            if (isLine && faded > 0 && strokes.some(line => line.length > 1)) {
                const predicates = lineFields.map(f => ({ field: f.field, value: record[f.field] as Value }));
                seriesSelection = {
                    id: lineId(key), paneId: pane.id, rowPath: pane.row.path, columnPath: pane.column.path,
                    predicates, values: Object.fromEntries(predicates.map(p => [p.field, p.value])),
                };
                if (members) lineMembers.set(seriesSelection, members);
            }
            items.push({ kind: 'path', layer: 'body', x: 0, y: 0, seriesSelection, path: strokes.map(line => `M${line.map(p => at(p[0], p[1])).join('L')}`).join(' '), stroke: color,
                ...(isLine && Number.isFinite(sizeLevel) ? { strokeWidth: lineWidth(sizeLevel) } : ink.lineWidth ? { strokeWidth: ink.lineWidth } : {}),
                ...(faded < 1 ? { opacity: faded } : {}) });
        }
    }

    // ---- row headers and the value axis on the left
    rect('rowHeader', 0, top, left, axisY - top, ink.paper);
    let headerX = 0;
    rows.levels.forEach((spans, level) => {
        const width = frame.rowHeaderWidths[level];
        for (const span of spansIn(spans, visibleRows.headerStart, visibleRows.headerEnd)) {
            const { first, member, start, end } = headerBounds(rows, span, level);
            const y0 = sy(start), y1 = sy(end);
            const label = memberLabel(spec.instances[span.part.instanceId], span.part.value);
            const tooltip = `${spec.instances[span.part.instanceId].label}: ${label}`;
            // Dividers separate groups, not the members inside a pane.
            if (!member && y0 >= top && start > 0) rect('rowHeader', headerX, y0, left - headerX, 1, ink.line);
            // A parent whose start has scrolled away keeps its label in the visible part.
            if (member && span.start % stride(first.size, 13)) continue;
            const baseline = member ? (y0 + y1) / 2 + 4 : Math.max(y0, top) + 16;
            if (baseline > top + 6 && baseline <= (member ? axisY : Math.min(y1, axisY) - 3)) text('rowHeader', headerX + pad, baseline, fitMemberText(label, width - pad * 2, isStructured(span.part.value)), { tooltip });
        }
        headerX += width;
    });
    for (let i = r0; i < r1; i++) {
        const leaf = rows.leaves[i];
        const local = !leaf.scale && leaf.kind === 'continuous' && firstColumn ? paneAt(rows.groups[leaf.group], firstColumn)?.yAxis : undefined;
        drawYAxis(local ?? leaf, 'rowHeader', left);
    }
    function drawYAxis(leaf: AxisLeaf, layer: Layer, edge: number) {
        // A repeated measure with no finite values has a title but no pane scale.
        if (!leaf.scale && !(spec.mark === 'boxplot' && leaf.kind === 'continuous')) return;
        const y0 = Math.max(sy(leaf.offset), top), y1 = Math.min(sy(leaf.offset + leaf.size), axisY);
        // A 10px tick can extend 11px above its baseline and 3px below it.
        // Leave a pixel above the next facet or the frozen strip.
        const firstBaseline = y0 + 11, lastBaseline = y1 - 4, lineHeight = 14;
        const labels: { y: number; baseline: number; value: string }[] = [];
        leaf.scale?.ticks.forEach((tick, index) => {
            const y = Math.round(py(leaf, tick));
            if (y < top || y > axisY) return;
            rect(layer, edge - 4, y, 4, 1, ink.line);
            const value = tickLabel(leaf, index);
            if (!value || lastBaseline < firstBaseline) return;
            labels.push({ y, baseline: Math.max(firstBaseline, Math.min(y + 3.5, lastBaseline)), value });
        });
        // Clamping the ends can bring neighbours together, particularly on
        // a non-linear scale. Keep both ends if they fit in the visible part.
        labels.sort((a, b) => b.y - a.y);
        const bottom = labels[0], upper = labels[labels.length - 1];
        const reserveTop = bottom && bottom.y - upper.y >= lineHeight && lastBaseline - firstBaseline >= lineHeight;
        if (reserveTop) {
            upper.baseline = Math.min(upper.baseline, lastBaseline - lineHeight);
            bottom.baseline = Math.max(bottom.baseline, firstBaseline + lineHeight);
        }
        let free = Infinity;
        for (const label of labels) {
            if (label.baseline > free || (reserveTop && label !== upper && label.baseline - lineHeight < upper.baseline)) continue;
            text(layer, edge - 7, label.baseline, label.value, { align: 'right', fontSize: 10, fill: ink.muted });
            free = label.baseline - lineHeight;
        }
        const yField = leaf.branch.position!;
        const title = stackColumns?.every(column => {
            const view = viewSpec(spec, leaf.branch, column);
            return isRawNumericBar(view.mark, column.position, yField) && cartesianStack(view, column.position, yField);
        })
            ? words.stackedBy(yField.label, [...new Set(stackColumns.map(column => column.position!.label))].join(', ')) : yField.label;
        if (y1 - y0 > 40) text(layer, edge - frame.yAxisWidth + 11, (y0 + y1) / 2, fitText(title, y1 - y0 - 8, 10, 600), { angle: 270, align: 'center', fontSize: 10, fontWeight: 600, tooltip: title });
    }
    rect('rowHeader', left - 1, top, 1, axisY - top, ink.line);

    // ---- column headers
    rect('columnHeader', left, 0, viewport.width - left, top, ink.paper);
    if (frame.columnCaptionHeight && bodyRight - left > 40) {
        const caption = columns.captions.join(' / ');
        text('columnHeader', (left + bodyRight) / 2, 15, fitText(caption, bodyRight - left - 8, 10), { align: 'center', fontSize: 10, fill: ink.muted, tooltip: caption });
    }
    let headerY = frame.columnCaptionHeight;
    columns.levels.forEach((spans, level) => {
        const height = frame.columnHeaderHeights[level];
        const rotated = frame.rotateColumnLabels && level === columns.levels.length - 1;
        if (frame.bottomHeaderHeight && level === columns.levels.length - 1) return bottomHeaders(spans, height, rotated);
        for (const span of spansIn(spans, visibleColumns.headerStart, visibleColumns.headerEnd)) {
            const { first, member, start, end } = headerBounds(columns, span, level);
            const x0 = sx(start), x1 = sx(end);
            const label = memberLabel(spec.instances[span.part.instanceId], span.part.value);
            const tooltip = `${spec.instances[span.part.instanceId].label}: ${label}`;
            if (!member && x0 >= left && start > 0) rect('columnHeader', x0, headerY, 1, top - headerY, ink.line);
            const v0 = Math.max(x0, left), v1 = Math.min(x1, bodyRight);
            if (member && span.start % stride(first.size, rotated ? 12 : 1)) continue;
            if (rotated) {
                const center = (x0 + x1) / 2;
                if (center >= left && center <= bodyRight) text('columnHeader', center + 4, headerY + height - 5, fitMemberText(label, height - 8, isStructured(span.part.value)), { angle: 270, tooltip });
            } else if (v1 - v0 > 14) {
                text('columnHeader', (v0 + v1) / 2, headerY + 16, fitMemberText(label, v1 - v0 - 8, isStructured(span.part.value)), { align: 'center', tooltip });
            }
        }
        headerY += height;
    });
    rect('columnHeader', left, top - 1, viewport.width - left, 1, ink.line);

    // ---- strip under the body: member names of the innermost column field, or the value axis
    function bottomHeaders(spans: typeof columns.levels[number], height: number, rotated: boolean) {
        for (const span of spansIn(spans, c0, c1)) {
            const leaf = columns.leaves[span.start];
            if (span.start % stride(leaf.size, rotated ? 12 : 1)) continue;
            const center = sx(leaf.offset + leaf.size / 2);
            if (center < left || center > bodyRight) continue;
            const label = memberLabel(spec.instances[span.part.instanceId], span.part.value);
            const tooltip = `${spec.instances[span.part.instanceId].label}: ${label}`;
            // Vertical names hang from the axis line and read upwards.
            if (rotated) text('xAxis', center + 4, axisY + 6, fitMemberText(label, height - 8, isStructured(span.part.value)), { angle: 270, align: 'right', tooltip });
            else text('xAxis', center, axisY + 16, fitMemberText(label, leaf.size - 4, isStructured(span.part.value)), { align: 'center', tooltip });
        }
    }
    if (frame.bottom) {
        rect('xAxis', left, axisY, viewport.width - left, frame.bottom, ink.paper);
        rect('xAxis', left, axisY, bodyRight - left, 1, ink.line);
        // Group dividers run on through the strip.
        if (frame.bottomHeaderHeight) for (let g = visibleColumns.first; g < visibleColumns.last; g++) {
            const x = sx(columns.groups[g].offset);
            if (x >= left && columns.groups[g].offset > 0) rect('xAxis', x, axisY, 1, frame.bottom, ink.line);
        }
        for (let i = c0; i < c1; i++) {
            const leaf = columns.leaves[i];
            const local = !leaf.scale && leaf.kind === 'continuous' && lastRow ? paneAt(lastRow, columns.groups[leaf.group])?.xAxis : undefined;
            drawXAxis(local ?? leaf, 'xAxis', axisY);
        }
    }
    function drawXAxis(leaf: AxisLeaf, layer: Layer, edge: number) {
        // A repeated measure with no finite values has a title but no pane scale.
        if (!leaf.scale && !(spec.mark === 'boxplot' && leaf.kind === 'continuous')) return;
        const s0 = sx(leaf.offset), s1 = s0 + leaf.size;
        if (s0 >= left && leaf.offset > 0) rect(layer, s0, edge, 1, frame.bottom, ink.line);
        const v0 = Math.max(s0, left), v1 = Math.min(s1, bodyRight);
        const labels: { x: number; start: number; end: number; value: string; align: Primitive['align']; tooltip?: string }[] = [];
        leaf.scale?.ticks.forEach((tick, index) => {
            const x = Math.round(px(leaf, tick));
            if (x < left || x > bodyRight) return;
            rect(layer, x, edge, 1, 4, ink.line);
            const label = tickLabel(leaf, index);
            const value = fitText(label, v1 - v0 - 4, 10);
            if (!value) return;
            // The model spaces centred labels. At an edge a date may need
            // to move into the slot, taking space from its neighbour.
            const width = textWidth(value, 10);
            const align = x - width / 2 < v0 + 2 ? 'left' : x + width / 2 > v1 - 2 ? 'right' : 'center';
            const start = align === 'left' ? v0 + 2 : align === 'right' ? v1 - 2 - width : x - width / 2;
            labels.push({ x, start, end: start + width, align, value, tooltip: value === label ? undefined : label });
        });
        // Keep both ends when possible. Skip only the text that would touch
        // another label, leaving the tick and its grid line in place.
        labels.sort((a, b) => a.x - b.x);
        const first = labels[0], last = labels[labels.length - 1];
        const reserveLast = first && first.end + 6 <= last.start;
        let free = -Infinity;
        for (const label of labels) {
            if (label.start < free || (reserveLast && label !== last && label.end + 6 > last.start)) continue;
            const x = label.align === 'left' ? label.start : label.align === 'right' ? label.end : label.x;
            text(layer, x, edge + 15, label.value, { align: label.align, fontSize: 10, fill: ink.muted, tooltip: label.tooltip });
            free = label.end + 6;
        }
        const title = leaf.branch.position!.label;
        if (v1 - v0 > 40) text(layer, (v0 + v1) / 2, edge + 31, fitText(title, v1 - v0 - 8, 10, 600), { align: 'center', fontSize: 10, fontWeight: 600, tooltip: title });
    }

    // ---- corners
    rect('corner', 0, 0, left, top, ink.paper);
    let captionX = 0;
    rows.captions.forEach((caption, level) => {
        const width = frame.rowHeaderWidths[level];
        text('corner', captionX + pad, top - 8, fitText(caption, width - pad * 2, metrics.fontSize, 600), { fontWeight: 600, tooltip: caption });
        captionX += width;
    });
    rect('corner', 0, top - 1, left, 1, ink.line);
    rect('corner', left - 1, 0, 1, top, ink.line);
    if (frame.bottom) {
        rect('corner', 0, axisY, left, frame.bottom, ink.paper);
        rect('corner', 0, axisY, left, 1, ink.line);
    }

    // A short legend stays pinned. A tall one can scroll all the way through
    // the last entry, even after the body has reached its final row.
    const legendX = roomy ? bodyRight : left + columns.size - viewport.x;
    const visible = frame.right > 0 && legendX < viewport.width && legendX + frame.right > 0;
    if (visible) {
        const scroll = Math.min(viewport.y, Math.max(0, model.legendHeight - viewport.height));
        rect('legend', legendX, 0, Math.max(frame.right, viewport.width - legendX), viewport.height, ink.paper);
        rect('legend', legendX, 0, 1, Math.min(viewport.height, model.height), ink.line);
        // The viewport scrolls through one sorted column. Exports visit every
        // block, with vertical offsets restarting in each new column.
        const first = scroll ? lowerBound(model.legends.length, i => model.legends[i].offset + model.legends[i].height <= scroll) : 0;
        for (let b = first; b < model.legends.length; b++) {
            const block = model.legends[b];
            const x = legendX + (block.column?.left ?? 0), inner = (block.column?.width ?? frame.right) - 24;
            const pointLegend = block.mark ? block.mark === 'point' : spec.mark === 'point' || !!pointView;
            const y = block.offset - scroll;
            if (y >= viewport.height) break;
            const facetHeight = block.facets.length * legendFacetHeight;
            const header = legendTitleHeight + facetHeight;
            // Keep the current facet and title visible while scrolling a long list.
            const sticky = block.kind === 'list' && viewport.height >= header + block.step;
            const titleY = sticky ? Math.max(y, Math.min(0, y + (block.entries.length - 1) * block.step)) : y;
            text('legend', x + 12, titleY + 17, fitText(block.title, inner, metrics.fontSize, 600), { fontWeight: 600, tooltip: block.title });
            block.facets.forEach((line, i) => text('legend', x + 12, titleY + 17 + (i + 1) * legendFacetHeight, fitText(line, inner), { fill: ink.muted, tooltip: line }));
            if (block.kind === 'ramp' && block.colorScale) {
                const scale = block.colorScale;
                const [low, high] = scale.domain;
                // Time interpolators already place stops by elapsed time.
                // Sample those colors without remapping the marks a second time.
                const stops = scale.stops ?? (scale.field.scale === 'time' && low !== high
                    ? model.plan.colorMapping?.legendFractions?.map(t => low + (high - low) * t)
                    : undefined);
                // On an asymmetric ramp the middle color may occupy less
                // than a regular sample. Paint its exact value at its pixel,
                // keeping the number of rectangles bounded by the strip.
                const steps = stops?.length ? Math.min(256, Math.max(40, Math.floor(inner))) : 40;
                const samples = Array.from({ length: steps }, (_, i) => low + (high - low) * (i + .5) / steps);
                // As in paint order, the last stop in a shared sample wins.
                for (const stop of stops ?? []) {
                    const t = (stop - low) / (high - low);
                    if (t >= 0 && t <= 1) samples[Math.min(steps - 1, Math.floor(t * steps))] = stop;
                }
                samples.forEach((value, i) => rect('legend', x + 12 + i * inner / steps, y + header,
                    inner / steps + .5, 10, continuousColor(scale, value, ink, cells)));
                const [first, last] = block.entries;
                text('legend', x + 12, y + facetHeight + 52, fitText(first.label, inner, 10), { fontSize: 10, fill: ink.muted, tooltip: first.label });
                if (last) text('legend', x + 12 + inner, y + block.height - 12, fitText(last.label, inner, 10), { fontSize: 10, fill: ink.muted, align: 'right', tooltip: last.label });
                continue;
            }
            const palette = block.palette ?? ink.category;
            const gutter = block.channel === 'size' ? 24 : 16;
            const start = Math.max(0, sticky ? Math.ceil((titleY - y) / block.step) : Math.floor((-y - header) / block.step));
            for (let i = start; i < block.entries.length; i++) {
                const middle = y + header + i * block.step + block.step / 2 - 4;
                if (middle - block.step / 2 >= viewport.height) break;
                const entry = block.entries[i];
                if (block.channel === 'color') rect('legend', x + 12, middle - 5, 10, 10, palette[entry.level % palette.length]);
                else if (block.channel === 'size' && isTrail) {
                    const width = Math.min(block.step - 2, trailWidth(entry.level, block.sizeScale));
                    rect('legend', x + 12, middle - width / 2, 18, width, ink.muted);
                }
                else if (block.channel === 'size') {
                    const size = spec.mark === 'circle' || pointLegend
                        ? Math.min(256, areaAt(entry.level) * Math.min(1, 256 / Math.max(areaAt(0), areaAt(1))))
                        : (4 + 14 * Math.min(1, Math.max(0, entry.level))) ** 2 * Math.PI / 4;
                    items.push({ kind: 'symbol', layer: 'legend', x: x + 21, y: middle, size, fill: ink.muted });
                } else if (block.channel === 'opacity') rect('legend', x + 12, middle - 5, 10, 10, colorField ? ink.text : ink.mark, { opacity: opacityRange ? Math.min(1, Math.max(0, inRange(opacityRange, entry.level))) : opacityAt(entry.level) });
                else items.push({ kind: 'symbol', layer: 'legend', x: x + 17, y: middle, size: 60, symbol: shapes[entry.level % shapes.length], ...(pointLegend && !ink.pointFilled ? { fill: 'transparent', stroke: ink.text, strokeWidth: 1.5 } : { fill: ink.text }) });
                text('legend', x + 12 + gutter, middle + 4, fitMemberText(entry.label, inner - gutter, !!entry.structured), { tooltip: entry.label });
            }
        }
    }
    return { width: viewport.width, height: viewport.height, items, visiblePanes, background: ink.paper, legend: !model.legends.length ? 'none' : visible ? 'side' : 'omitted',
        body: { x0: left, y0: top, x1: bodyRight, y1: axisY } };
}
