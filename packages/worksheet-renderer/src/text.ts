import { inRange, level, paneChannel, type ChannelScale } from './channels';
import type { Format } from './formats';
import { isBin } from './keys';
import { imageLimits, metrics, scaleInsets, textWidth } from './layout';
import { memberLabel, numberValue, positionValue } from './time';
import { resultKey, type AxisLayout, type AxisLeaf, type FieldInstance, type Pane, type Row, type Value, type WorksheetSpec } from './types';
import { position } from './warp';

/** Text tables keep full numbers. Text on a value axis follows its ticks. */
export function markText(field: FieldInstance | undefined, record: Row, format: Format, cell: boolean) {
    if (!field) return '•';
    const raw = record[resultKey(field)];
    if (raw == null) return '';
    if (field.display === 'continuous' && field.scale !== 'time') {
        const n = numberValue(raw);
        if (Number.isFinite(n)) return cell || (n !== 0 && Math.abs(n) < 1) ? format.number(n) : format.tick(n);
    }
    return memberLabel(field, raw as Value, format);
}
export function markFontSize(sizeLevel: number, range?: [number, number]) {
    return !Number.isFinite(sizeLevel) ? metrics.fontSize : range ? Math.max(6, Math.round(inRange(range, sizeLevel))) : Math.round(9 + 15 * sizeLevel);
}

// Only labels occupying the same row (or column) can collide on a binned
// axis. A continuous partner shares one leaf for the whole pane.
type Lines = Map<number, Map<number, number>>;
function add(lines: Lines, index: number, at: number, size: number) {
    let line = lines.get(index);
    if (!line) lines.set(index, line = new Map());
    line.set(at, Math.max(size, line.get(at) ?? 0));
}

const maxSide = imageLimits.side / imageLimits.minScale;

// Project before measuring the gaps. Missing bins and non-linear scales both
// change how much room a pair of neighbouring labels needs in the full slot.
function spanForText(lines: Lines, leaf: AxisLeaf, horizontal: boolean) {
    const scale = leaf.scale!;
    const { start, end } = scaleInsets(leaf);
    let span = 1;
    for (const line of lines.values()) {
        const positions: { at: number; size: number }[] = [];
        for (const [value, size] of line) {
            const t = position(scale.full ?? scale.domain, value, scale.type);
            if (!(t >= 0 && t <= 1)) continue;
            positions.push({ at: t, size });
            // A lone value can be part-way across a shared scale. Leave room
            // for its best alignment without changing the anchor.
            const available = horizontal ? Math.max(t, 1 - t, 2 * Math.min(t, 1 - t)) : 1;
            span = Math.max(span, size / available + 4);
        }
        positions.sort((a, b) => a.at - b.at);
        for (let i = 1; i < positions.length; i++) {
            const a = positions[i - 1], b = positions[i];
            const gap = b.at - a.at;
            // Even the largest export cannot separate these positions by one
            // pixel. Do not let a rounding error enlarge the entire sheet.
            if (gap * maxSide < 1) continue;
            const extent = Math.max(a.size, b.size);
            const centered = (extent + 3) / gap;
            // A sparse row can begin and end in the middle of a shared axis.
            // Only charge for alignment where the centered text hits the edge.
            const extra = (margin: number) => margin >= extent / 2 ? 0 : horizontal ? extent / 2 : extent / 2 - margin;
            const left = extra(start + a.at * centered);
            const right = extra(end + (1 - b.at) * centered);
            span = Math.max(span, (extent + left + right + 3) / gap);
        }
    }
    return Math.ceil(span + start + end);
}

/** Least usable slot sizes for a text table with continuous bin positions. */
export function binTextMinimum(
    spec: WorksheetSpec, panes: Pane[], columns: AxisLayout, rows: AxisLayout, format: Format, size: ChannelScale | undefined,
    frame: { x: number; y: number; legendHeight: number; target?: { width: number; height: number } },
) {
    // Facets of the same branch share a step. A concatenated branch has
    // its own layout and must not inherit a neighbouring bin's minimum.
    const widths = new Map<string, number>(), heights = new Map<string, number>();
    for (const pane of panes) {
        const x = pane.column.branch.position, y = pane.row.branch.position;
        const binX = x?.scale === 'bin' && x.display === 'continuous', binY = y?.scale === 'bin' && y.display === 'continuous';
        const cell = (!x || x.display === 'discrete' || binX) && (!y || y.display === 'discrete' || binY);
        const sibling = !binX && !binY;
        if (sibling && (!cell || !spec.fit)) continue;
        const field = spec.text ? spec.instances[spec.text] : x?.aggregate ? x : y?.aggregate ? y : undefined;
        const local = paneChannel('size', size, pane);
        const xs: Lines = new Map(), ys: Lines = new Map();
        let width = 0, height = 0;
        for (const mark of pane.marks) {
            const { record } = mark;
            const u = binX ? positionValue(x, record, 'text') : 0;
            const v = binY ? positionValue(y, record, 'text') : 0;
            if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
            const label = markText(field, record, format, cell);
            if (!label) continue;
            const font = markFontSize(local ? level(local, record, true) : NaN, spec.scales?.size?.range ?? local?.range);
            const w = Math.min(1024, textWidth(label, font));
            if (binX) add(xs, mark.row, u, w);
            else width = Math.max(width, w);
            if (binY) add(ys, mark.column, v, font * 1.2);
            else height = Math.max(height, font * 1.2);
        }
        const column = pane.xAxis ?? columns.leaves[pane.column.start], row = pane.yAxis ?? rows.leaves[pane.row.start];
        // A fitted discrete sibling can give up blank space, but must not
        // shrink past its own labels or grow beyond its original step.
        const w = binX ? spanForText(xs, column, true) : Math.min(sibling ? column.size : Infinity, Math.ceil(width) + (cell ? 6 : 16));
        const h = binY ? spanForText(ys, row, false) : Math.min(sibling ? row.size : Infinity, Math.ceil(height) + (cell ? 3 : 16));
        widths.set(pane.column.branch.id, Math.max(w, widths.get(pane.column.branch.id) ?? 0));
        heights.set(pane.row.branch.id, Math.max(h, heights.get(pane.row.branch.id) ?? 0));
    }
    // Share the remaining export budget only among leaves that need to grow.
    const area = Math.min(imageLimits.vectorArea, imageLimits.area / imageLimits.minScale ** 2);
    const cap = (axis: AxisLayout, wanted: Map<string, number>, frameSize: number, other: number) => {
        const minimum = axis.leaves.map(leaf => Math.min(maxSide, wanted.get(leaf.branch.id) ?? 0));
        const growth = axis.leaves.reduce((sum, leaf) => sum + Math.max(0, minimum[leaf.index] - leaf.size), 0);
        const spare = Math.max(0, Math.min(maxSide, area / other) - frameSize - axis.size);
        if (growth > spare) for (const leaf of axis.leaves) {
            const increase = minimum[leaf.index] - leaf.size;
            if (increase > 0) minimum[leaf.index] = leaf.size + Math.floor(increase * spare / growth);
        }
        return minimum;
    };
    const h = Math.max(rows.size + frame.y, frame.legendHeight, frame.target?.height ?? 0);
    const column = cap(columns, widths, frame.x, h);
    const width = columns.leaves.reduce((n, leaf) => n + Math.max(0, column[leaf.index] - leaf.size), columns.size);
    const row = cap(rows, heights, frame.y, Math.max(frame.x + width, frame.target?.width ?? 0));
    return { column, row };
}

/**
 * A zoomed-out axis or a fixed pixel range can pack neighbours more tightly
 * than the natural slot. Only shorten labels beside that particular gap.
 */
export function binTextRoom(
    pane: Pane, text: FieldInstance | undefined, project: (value: number) => number, low: number, high: number,
    horizontal: boolean, from: number, to: number,
) {
    const lines: Lines = new Map();
    const field = (horizontal ? pane.column : pane.row).branch.position!;
    const other = (horizontal ? pane.row : pane.column).branch.position;
    const [a, b] = horizontal ? pane.xDomain : pane.yDomain;
    const key = text && resultKey(text);
    for (const mark of pane.marks) {
        const index = horizontal ? mark.row : mark.column;
        if (index < from || index >= to) continue;
        if (key && (mark.record[key] == null || mark.record[key] === '')) continue;
        if (other?.scale === 'bin' && !isBin(mark.record[other.field])) continue;
        const value = positionValue(field, mark.record, 'text');
        if (!(value >= Math.min(a, b) && value <= Math.max(a, b))) continue;
        const pixel = project(value);
        if (pixel >= low - 1e-8 && pixel <= high + 1e-8) add(lines, index, pixel, Infinity);
    }
    for (const room of lines.values()) {
        const positions = [...room.keys()].sort((a, b) => a - b);
        for (let i = 1; i < positions.length; i++) {
            const a = positions[i - 1], b = positions[i];
            const gap = b - a - 2;
            // A horizontal label stays centered until half its width
            // reaches the edge. The pair may have zero, one or two inward
            // alignments, consuming one, 1.5 or two widths respectively.
            const near = Math.min(a - low, high - b), far = Math.max(a - low, high - b);
            const centered = Math.min(gap, 2 * near), oneAligned = Math.min(gap / 1.5, 2 * far);
            // Vertically, only the overflowing part moves into the gap.
            const limit = Math.max(0, horizontal
                ? Math.max(centered, oneAligned, gap / 2)
                : Math.min(gap, (gap + near) / 1.5, (gap + near + far) / 2));
            room.set(a, Math.min(room.get(a)!, limit));
            room.set(b, Math.min(room.get(b)!, limit));
        }
    }
    return lines;
}
