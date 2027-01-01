import { inRange, level, paneChannel, type ChannelScale } from './channels';
import type { Format } from './formats';
import { isBin } from './keys';
import { imageLimits, metrics, textWidth } from './layout';
import { memberLabel, numberValue, positionValue } from './time';
import { resultKey, type AxisLayout, type AxisScale, type FieldInstance, type Pane, type Row, type Value, type WorksheetSpec } from './types';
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

// Project before measuring the gaps. Missing bins and non-linear scales both
// change how much room a pair of neighbouring labels needs in the full slot.
function spanForText(lines: Lines, scale: AxisScale, horizontal: boolean) {
    const pad = metrics.scalePadStart + metrics.scalePadEnd;
    let span = 1;
    for (const line of lines.values()) {
        const positions: number[] = [];
        let extent = 0, required = 0;
        for (const [value, size] of line) {
            const t = position(scale.full ?? scale.domain, value, scale.type);
            if (!(t >= 0 && t <= 1)) continue;
            positions.push(t);
            extent = Math.max(extent, size);
            // A lone value can be part-way across a shared scale. Leave room
            // for its best alignment without changing the anchor.
            const available = horizontal ? Math.max(t, 1 - t, 2 * Math.min(t, 1 - t)) : 1;
            required = Math.max(required, size / available + 4);
        }
        positions.sort((a, b) => a - b);
        for (let i = 1; i < positions.length; i++) {
            // An end label aligned into its pane needs all its width on one side.
            const edges = Number(i === 1) + Number(i === positions.length - 1);
            const extra = horizontal ? extent / 2 : Math.max(0, (extent - pad) / 2);
            const gap = positions[i] - positions[i - 1];
            if (gap > 0) required = Math.max(required, (extent + extra * edges + 3) / gap);
        }
        // Bound the effect of nearly coincident bins. The scene additionally
        // checks the actual gaps in the current zoom or fixed pixel range.
        span = Math.max(span, Math.min(required, 4 * positions.length * (extent + 4)));
    }
    return Math.ceil(span + pad);
}

/** Least usable slot sizes for a text table with continuous bin positions. */
export function binTextMinimum(
    spec: WorksheetSpec, panes: Pane[], columns: AxisLayout, rows: AxisLayout, format: Format, size: ChannelScale | undefined,
    frame: { x: number; y: number; legendHeight: number; target?: { width: number; height: number } },
) {
    let column = 0, row = 0;
    for (const pane of panes) {
        const x = pane.column.branch.position, y = pane.row.branch.position;
        const binX = x?.scale === 'bin' && x.display === 'continuous', binY = y?.scale === 'bin' && y.display === 'continuous';
        if (!binX && !binY) continue;
        const cell = (!x || x.display === 'discrete' || binX) && (!y || y.display === 'discrete' || binY);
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
        if (binX) column = Math.max(column, spanForText(xs, (pane.xAxis ?? columns.leaves[pane.column.start]).scale!, true));
        else column = Math.max(column, Math.ceil(width) + (cell ? 6 : 16));
        if (binY) row = Math.max(row, spanForText(ys, (pane.yAxis ?? rows.leaves[pane.row.start]).scale!, false));
        else row = Math.max(row, Math.ceil(height) + (cell ? 3 : 16));
    }
    // Grow only as far as the export limits allow. Include existing slots,
    // gaps, headings and the other axis, even if it does not contain bins.
    const side = imageLimits.side / imageLimits.minScale;
    const area = Math.min(imageLimits.vectorArea, imageLimits.area / imageLimits.minScale ** 2);
    const cap = (axis: AxisLayout, wanted: number, frameSize: number, other: number) => {
        if (!axis.leaves.length) return 0;
        const smallest = axis.leaves.reduce((min, leaf) => Math.min(min, leaf.size), Infinity);
        const spare = Math.min(side, area / other) - frameSize - axis.size;
        return Math.min(wanted, Math.floor(smallest + Math.max(0, spare) / axis.leaves.length));
    };
    const h = Math.max(rows.size + frame.y, frame.legendHeight, frame.target?.height ?? 0);
    column = cap(columns, column, frame.x, h);
    const width = columns.leaves.reduce((n, leaf) => n + Math.max(0, column - leaf.size), columns.size);
    row = cap(rows, row, frame.y, Math.max(frame.x + width, frame.target?.width ?? 0));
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
            // A centered label occupies half its extent on each side. Aligned
            // labels at the two edges can put all of it on their inner side.
            const first = i === 1, last = i === positions.length - 1;
            const margin = horizontal ? 0 : (first ? a - low : 0) + (last ? high - b : 0);
            const limit = Math.max(0, Math.min(gap, (gap + margin) / (1 + (Number(first) + Number(last)) / 2)));
            room.set(a, Math.min(room.get(a)!, limit));
            room.set(b, Math.min(room.get(b)!, limit));
        }
    }
    return lines;
}
