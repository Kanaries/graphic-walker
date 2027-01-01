import { colorValue } from './color';
import { compareCategory, compareValue, pathKey, typed, valueKey } from './keys';
import { resolveFormats, type Format, type Formats } from './formats';
import { buildAxis, leafFloors, leafSizes, leastSize, metrics, resizeAxis, fitAxis, setFont, stretchAxis, tickScale, textWidth, type LeafDraft, type MemberCompare } from './layout';
import { acceptsRange, logTicks, position } from './warp';
import { memberLabel, positionValue, timeScale } from './time';
import { branchFields, isRawNumericBar, lineOrderAxis, valueAxis } from './compiler';
import { legendFacetHeight, legendTitleHeight, levelOf, paneChannel, paneColor, type ChannelScale, type LegendBlock } from './channels';
import { groupsMarks, resultKey, type AxisBranch, type AxisLayout, type AxisLeaf, type ColorScale, type FieldInstance, type Frame, type Pane, type PaneMark, type Plan, type Row, type ScaleOptions, type Value, type WorksheetModel, type WorksheetSpec, type WorksheetWarning } from './types';

function draft(axis: 'row' | 'column', branch: AxisBranch, record: Row): LeafDraft {
    const facets = branch.facets.map(f => ({ instanceId: f.id, value: record[f.field] as Value }));
    const groupId = JSON.stringify([branch.id, pathKey(axis, facets)]);
    if (branch.position?.display !== 'discrete') return { id: groupId, groupId, branch, path: facets, kind: branch.position ? 'continuous' : 'single' };
    const path = [...facets, { instanceId: branch.position.id, value: record[branch.position.field] as Value }];
    return { id: JSON.stringify([branch.id, pathKey(axis, path)]), groupId, branch, path, kind: 'band' };
}

/** How marks that share a position pile up. Only bars and areas do. */
export function stackMode(plan: Plan): false | 'stack' | 'normalize' | 'center' {
    const { mark, stack } = plan.spec;
    if ((mark !== 'bar' && mark !== 'area') || stack === false) return false;
    return stack === 'normalize' || stack === 'center' ? stack : 'stack';
}

interface CellItem { record: Row; row: string; column: string }
/** Value at share p of an ascending list, interpolated between neighbours. */
const quantile = (sorted: number[], p: number) => {
    const at = (sorted.length - 1) * p, i = Math.floor(at);
    return sorted[i] + (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]) * (at - i);
};

// Orders the records of one pane by series and gives each its interval on the measure axis.
// Stacking accumulates per member, positive and negative values apart.
// slots places the members of the color field side by side inside a member step; box plots use it.
function paneMarks(items: CellItem[], rowBranch: AxisBranch, columnBranch: AxisBranch, plan: Plan, rowIndex: Map<string, number>, columnIndex: Map<string, number>, slots?: Map<string, number>): PaneMark[] {
    const x = columnBranch.position;
    const y = rowBranch.position;
    const axis = valueAxis(plan.spec.mark, x, y);
    const measure = axis === 'x' ? x : axis === 'y' ? y : undefined;
    // Bars placed along a continuous field stack per position, not per pane.
    const other = axis === 'x' ? y : x;
    const along = other?.display === 'continuous' ? other : undefined;
    // Only dimensions split a pane into series. A measure on color tints the marks without dividing them.
    const series = [plan.spec.color, ...(plan.spec.detail ?? []), plan.spec.size, plan.spec.opacity, plan.spec.shape, plan.spec.text]
        .filter((id): id is string => Boolean(id)).map(id => plan.spec.instances[id]).filter(groupsMarks);
    const sorted = [...items].sort((a, b) => {
        for (const f of series) {
            const cmp = compareValue(a.record[f.field], b.record[f.field]);
            if (cmp) return cmp;
        }
        return 0;
    });
    // The tooltip reports the sum of the original values even when the stack is normalized or centered.
    const mode = stackMode(plan);
    const rawBar = isRawNumericBar(plan.spec.mark, x, y);
    const sumsByX = mode && rawBar ? new Map<number, number>() : undefined;
    if (sumsByX) {
        for (const { record } of items) {
            const at = positionValue(x!, record), value = positionValue(y!, record);
            if (Number.isFinite(at) && Number.isFinite(value)) sumsByX.set(at, (sumsByX.get(at) ?? 0) + value);
        }
    }
    const place = (item: CellItem) => ({
        record: item.record, row: rowIndex.get(item.row)!, column: columnIndex.get(item.column)!,
        ...(sumsByX ? { stackTotal: sumsByX.get(positionValue(x!, item.record)) } : {}),
    });
    if (plan.spec.mark === 'arc') {
        // One pie per cell. A slice is its share of the cell's total; a record without a positive value gets none.
        const angle = plan.spec.angle ? plan.spec.instances[plan.spec.angle] : undefined;
        const share = (record: Row) => { const value = angle ? positionValue(angle, record) : 1; return value > 0 ? value : NaN; };
        const cell = (item: CellItem) => `${item.row}\n${item.column}`;
        const sums = new Map<string, number>();
        for (const item of sorted) { const value = share(item.record); if (value > 0) sums.set(cell(item), (sums.get(cell(item)) ?? 0) + value); }
        const turned = new Map<string, number>();
        return sorted.map(item => {
            const value = share(item.record), key = cell(item);
            if (!(value > 0)) return { ...place(item), start: NaN, end: NaN };
            const start = turned.get(key) ?? 0, end = start + value / sums.get(key)!;
            turned.set(key, end);
            return { ...place(item), start, end };
        });
    }
    if (plan.spec.mark === 'boxplot') {
        // One box per member and color. Detail fields only decide what one record is.
        const color = series.find(f => f.id === plan.spec.color);
        const kept = [...branchFields(rowBranch), ...branchFields(columnBranch), ...(color ? [color] : [])].filter(groupsMarks);
        const boxes = new Map<string, CellItem[]>();
        for (const item of sorted) {
            const key = JSON.stringify([item.row, item.column, color ? valueKey(item.record[color.field]) : '']);
            const box = boxes.get(key) ?? [];
            box.push(item);
            boxes.set(key, box);
        }
        const marks: PaneMark[] = [];
        for (const box of boxes.values()) {
            const values = box.map(item => positionValue(measure!, item.record));
            const finite = [...values].sort((a, b) => a - b);
            const q1 = quantile(finite, .25), median = quantile(finite, .5), q3 = quantile(finite, .75), reach = 1.5 * (q3 - q1);
            const low = finite.find(v => v >= q1 - reach)!, high = finite.filter(v => v <= q3 + reach).pop()!;
            const slot: [number, number] | undefined = color && slots ? [slots.get(valueKey(box[0].record[color.field])) ?? 0, slots.size] : undefined;
            const record = { ...Object.fromEntries(kept.map(f => [f.field, box[0].record[f.field]])), [resultKey(measure!)]: median };
            marks.push({ ...place(box[0]), record, start: low, end: high, box: { low, q1, median, q3, high, count: finite.length }, slot });
            box.forEach((item, index) => {
                if (values[index] < low || values[index] > high) marks.push({ ...place(item), start: values[index], end: values[index], outlier: true, slot });
            });
        }
        return marks;
    }
    // Marks pile up where they share a member, or a position along a continuous field.
    const pile = (item: CellItem) => (axis === 'x' ? item.row : item.column) + (along ? `|${positionValue(along, item.record)}` : '');
    const valueOf = (item: CellItem) => {
        if (along && !Number.isFinite(positionValue(along, item.record))) return NaN;
        return measure ? positionValue(measure, item.record) : 0;
    };
    if (mode === 'normalize' || mode === 'center') {
        // Both pile magnitudes in one direction, so a negative value takes room like a positive one.
        const sums = new Map<string, number>();
        for (const item of sorted) { const value = valueOf(item); if (Number.isFinite(value)) sums.set(pile(item), (sums.get(pile(item)) ?? 0) + Math.abs(value)); }
        const reached = new Map<string, number>();
        return sorted.map(item => {
            const value = valueOf(item), key = pile(item), sum = sums.get(key) ?? 0;
            // A pile that adds up to nothing has no shares to show.
            if (!Number.isFinite(value) || (mode === 'normalize' && !(sum > 0))) return { ...place(item), start: NaN, end: NaN };
            const size = mode === 'normalize' ? Math.abs(value) / sum : Math.abs(value);
            const start = reached.get(key) ?? (mode === 'center' ? -sum / 2 : 0);
            reached.set(key, start + size);
            return { ...place(item), start, end: start + size, ...(mode === 'normalize' ? { share: size } : {}) };
        });
    }
    const totals = new Map<string, [number, number]>();
    const stack = Boolean(mode);
    const marks = sorted.map(item => {
        const leaves = place(item);
        const value = valueOf(item);
        if (!Number.isFinite(value)) return { ...leaves, start: NaN, end: NaN };
        if (!stack) return { ...leaves, start: 0, end: value };
        const key = pile(item);
        const total = totals.get(key) ?? [0, 0];
        const sign = value >= 0 ? 0 : 1;
        const start = total[sign];
        total[sign] += value;
        totals.set(key, total);
        return { ...leaves, start, end: total[sign] };
    });
    // Bars that overlap are painted longest first, so a short one is not hidden behind a long one.
    if (!stack && plan.spec.mark === 'bar') marks.sort((a, b) => (Math.abs(b.end) || 0) - (Math.abs(a.end) || 0));
    return marks;
}

// Tally a field once across its facets. Box plots discard bad observations
// before computing a summary, so their counts start before the marks exist.
interface AxisCounts {
    field: string;
    label: string;
    time: boolean;
    hasValue: boolean;
    missing: number;
    invalid: number;
    example?: unknown;
}
function countsFor(omissions: Map<string, AxisCounts>, f: FieldInstance): AxisCounts {
    let counts = omissions.get(f.id);
    if (!counts) {
        counts = { field: f.field, label: f.label, time: f.scale === 'time', hasValue: false, missing: 0, invalid: 0 };
        omissions.set(f.id, counts);
    }
    return counts;
}
function omit(counts: AxisCounts, raw: unknown) {
    if (raw == null || (typeof raw === 'string' && !raw.trim()) || (typeof raw === 'number' && !Number.isFinite(raw))) counts.missing++;
    else {
        counts.invalid++;
        counts.example ??= raw;
    }
}

// Compute ranges from all records, never from the visible window. A pane-local
// range uses the full facet intersection as its identity, including for zoom.
// The ranges are read from the records once. What comes back places the ticks for the sizes the
// slots have at that moment, and is called again whenever the slots are resized.
function assignScales(layout: AxisLayout, axis: 'x' | 'y', panes: Pane[], plan: Plan, format: Format, warnings: WorksheetWarning[], omissions: Map<string, AxisCounts>, zoom?: Zoom): () => void {
    const set = plan.spec.scaleScope;
    const scope = (typeof set === 'object' ? set[axis === 'x' ? 'columns' : 'rows'] : set) ?? 'shared';
    const keyOf = (leaf: AxisLeaf) => {
        const id = leaf.branch.position!.id;
        return scope === 'independent' ? leaf.id : scope === 'prefix' ? JSON.stringify([id, pathKey(layout.axis, leaf.path.slice(0, 1))]) : id;
    };
    const local = scope === 'pane';
    const slot = axis === 'x' ? 'xAxis' : 'yAxis';
    const targets: { leaf: AxisLeaf; key: string; pane?: Pane }[] = [];
    if (!local) for (const leaf of layout.leaves) {
        if (leaf.kind === 'continuous') targets.push({ leaf, key: keyOf(leaf) });
    }
    const extents = new Map<string, [number, number]>();
    // A log axis can show one sign. Keep the negative extent separately until every
    // pane sharing this scale has contributed, so the choice is independent of row order.
    const logs = new Map<string, { field: string; label: string; extent: [number, number]; zero: number; negative: number; positive: number }>();
    const positions = new Map<string, Set<number>>();
    // Bars and areas run from where their pile has reached to where they end, boxes from whisker to
    // whisker. Their axis covers those intervals, not the values of single records.
    const spans = plan.spec.mark === 'bar' || plan.spec.mark === 'area' || plan.spec.mark === 'boxplot';
    const bars = plan.spec.mark === 'bar';
    const shares = stackMode(plan) === 'normalize';
    const shared = new Set<string>();
    // The axis settings of this shelf. They do not apply to time axes.
    const options = plan.spec.scales?.[axis === 'x' ? 'columns' : 'rows'];
    for (const pane of panes) {
        const group = axis === 'x' ? pane.column : pane.row;
        const f = group.branch.position;
        if (!f || f.display !== 'continuous') continue;
        const leaf = layout.leaves[group.start];
        const key = local ? pane.id : keyOf(leaf);
        if (local) targets.push({ leaf, key, pane });
        const time = f.scale === 'time';
        const counts = countsFor(omissions, f);
        const log = !time && options?.type === 'log' ? logs.get(key) ?? {
            field: f.field, label: f.label, extent: [Infinity, -Infinity] as [number, number], zero: 0, negative: 0, positive: 0,
        } : undefined;
        // A value axis starts from zero. A date axis has no zero worth showing, and a log axis has no zero at all.
        const extent = extents.get(key) ?? (time || log || f.zero === false ? [Infinity, -Infinity] : [0, 0]);
        const x = pane.column.branch.position, y = pane.row.branch.position;
        const carriesValue = valueAxis(plan.spec.mark, x, y) === axis;
        // A known position preserves a line gap or a bar's spacing even without a length.
        const keepPosition = plan.spec.mark === 'line' ? lineOrderAxis(x, y) === axis : (bars || plan.spec.mark === 'area') && !carriesValue;
        const distinct = bars && !carriesValue ? positions.get(key) ?? new Set<number>() : undefined;
        for (const mark of pane.marks) {
            const value = positionValue(f, mark.record);
            if (!Number.isFinite(value)) {
                omit(counts, mark.record[resultKey(f)]);
                continue;
            }
            counts.hasValue = true;
            if (!Number.isFinite(mark.end) && !keepPosition) continue;
            distinct?.add(value);
            // Count real values only. The zero where a bar starts is not an omitted record.
            if (log) log[value === 0 ? 'zero' : value < 0 ? 'negative' : 'positive']++;
            for (const v of spans && carriesValue ? [mark.start, mark.end] : [value]) {
                if (!Number.isFinite(v) || (log && v === 0)) continue;
                const range = log && v < 0 ? log.extent : extent;
                range[0] = Math.min(range[0], v);
                range[1] = Math.max(range[1], v);
            }
        }
        if (log) logs.set(key, log);
        extents.set(key, extent);
        if (shares && carriesValue) shared.add(key);
        if (distinct) positions.set(key, distinct);
    }
    const hasValue = [...omissions.values()].some(counts => counts.hasValue);
    for (const { field, label, time, missing, invalid, example } of omissions.values()) {
        // Keep the explicit field error when this shelf has no usable values at all.
        if (!hasValue && invalid) {
            throw new Error(time ? `Time field ${label} returned a value that is not a date: ${String(example)}`
                : `Continuous field ${label} returned a value that is not a number: ${String(example)}`);
        }
        if (missing) warnings.push({ code: 'axis-value-omitted', axis, field, label, reason: 'missing', count: missing });
        if (invalid) warnings.push({ code: 'axis-value-omitted', axis, field, label, reason: time ? 'invalid-date' : 'invalid-number', count: invalid });
    }
    for (const [key, log] of logs) {
        // A maximum at or below zero excludes positives. A negative minimum alone
        // does not: mixed data and other measures sharing the shelf still prefer positives.
        const noPositive = extents.get(key)![1] === -Infinity;
        const negative = (options?.max !== undefined && options.max <= 0)
            || (noPositive && log.extent[1] !== -Infinity && (options?.min === undefined || options.min < 0));
        if (negative) extents.set(key, log.extent[1] === -Infinity ? [-1, 0] : log.extent);
        for (const reason of ['zero', negative ? 'positive' : 'negative'] as const) {
            if (log[reason]) warnings.push({ code: 'log-axis-omitted', axis, field: log.field, label: log.label, reason, count: log[reason] });
        }
    }
    return () => { for (const { leaf, key, pane } of targets) {
        const time = leaf.branch.position!.scale === 'time';
        let [min, max] = extents.get(key) ?? [0, 1];
        const empty = (time && min > max) || omissions.get(leaf.branch.position!.id)?.hasValue === false;
        if (min > max) [min, max] = time ? [0, 86_400_000] : [0, 1];
        const type = time ? undefined : options?.type;
        const negative = type === 'log' && min < 0;
        const nearest = negative ? -max : min;
        // Bars along this axis need half a step of room at both ends, or the outer ones are cut in half.
        const sorted = [...positions.get(key) ?? []].filter(v => type !== 'log' || (negative ? v < 0 : v > 0)).sort((a, b) => a - b);
        const step = sorted.length > 1 ? Math.min(...sorted.slice(1).map((v, i) => v - sorted[i])) : undefined;
        if (step) { min -= step / 2; max += step / 2; }
        // Ends of the range set by hand win over the data.
        const fixed = !time && (options?.min !== undefined || options?.max !== undefined);
        if (!time && options?.min !== undefined) min = options.min;
        if (!time && options?.max !== undefined) max = options.max;
        if (type === 'log') {
            // Apply the same padding to both signs, working in increasing magnitudes.
            if (negative) [min, max] = [-max, -min];
            if (min > 0 && min >= max && (negative ? options?.max : options?.min) !== undefined) max = min * 10;
            if (!(max > 0)) max = 1;
            // When a bound crosses zero, leave room for at least three decades
            // without clipping a real value even closer to zero.
            if (!(min > 0)) min = nearest > 0 ? Math.min(nearest, max / 1000) : max / 1000;
            else if (min >= max) min = min === max ? max / 10 : max / 1000;
            if (negative) [min, max] = [-max, -min];
        } else if (!time && min >= max && fixed) max = min + 1;
        const pixels = leaf.size - metrics.scalePadStart - metrics.scalePadEnd;
        // Every axis carries its labels: dates from the time scale, shares in percent, other numbers as ticks.
        const make = (gap: number, least = 2) => {
            // Keep usable panes and their scales, but do not label a fallback range as real data.
            if (empty) return { domain: [min, min === max ? min + 1 : max] as [number, number], ticks: [], labels: [] };
            const scale = time ? timeScale(min, max, pixels, gap, format) : tickScale(min, max, pixels, gap, least);
            if (type === 'log') scale.ticks = logTicks(min, max, Math.max(2, Math.floor(pixels / gap))) ?? scale.ticks;
            if (!time) scale.labels = shared.has(key) ? scale.ticks.map(format.share) : format.ticks(scale.ticks);
            return scale;
        };
        const at = (scale: { domain: [number, number] }, tick: number) => position(scale.domain, tick, type) * pixels;
        let gap = axis === 'x' ? (time ? 62 : 46) : 30;
        // The range the data asks for, and in its place the one the viewer zoomed or panned to.
        const id = `${axis}|${key}`;
        const full = make(gap).domain;
        const zoomed = zoom?.[id];
        if (zoomed && acceptsRange(zoomed, full, type)) [min, max] = zoomed;
        let scale = make(gap);
        // Labels along a horizontal axis must not run into each other. A format that writes long labels gets fewer ticks.
        for (let round = 0; axis === 'x' && round < 3 && scale.ticks.length > 1; round++) {
            const widest = Math.max(...scale.labels!.map(label => textWidth(label, 10)));
            // The two closest ticks decide; on an axis that is not linear they are not the first two.
            const spacing = Math.min(...scale.ticks.slice(1).map((tick, i) => at(scale, tick) - at(scale, scale.ticks[i])));
            if (widest + 10 <= spacing) break;
            // Where even two steps are too many, one step keeps a label at each end of the range.
            scale = make(gap = Math.max(gap * 1.5, widest + 14), 1);
        }
        // In a slot too narrow even for that, a label that would run into the one before it is left blank. Its tick stays.
        // The same goes for a vertical axis whose ticks crowd together, as near the start of a square root axis.
        if (scale.labels && (axis === 'x' || type)) {
            let free = -Infinity;
            scale.labels = scale.labels.map((label, i) => {
                const center = at(scale, scale.ticks[i]), half = axis === 'x' ? textWidth(label, 10) / 2 : 5;
                if (center - half < free) return '';
                free = center + half + (axis === 'x' ? 6 : 2);
                return label;
            });
        }
        const target = pane ? (pane[slot] = { ...leaf }) : leaf;
        target.scale = { ...scale, step, key: id, full, ...(type && type !== 'linear' ? { type } : {}), ...(fixed ? { fixed } : {}) };
    } };
}

// The range of a continuous channel: the extent of the data, with the ends set by hand in their place.
function continuousRange(field: FieldInstance, extent: [number, number], options?: ScaleOptions): { domain?: [number, number]; type?: ScaleOptions['type']; fixed?: boolean } {
    const fixed = options?.min !== undefined || options?.max !== undefined;
    let [low, high] = extent[0] <= extent[1] ? extent : [NaN, NaN];
    if (options?.min !== undefined) low = options.min;
    if (options?.max !== undefined) high = options.max;
    const type = field.scale !== 'time' && options?.type && options.type !== 'linear' ? options.type : undefined;
    // A log range needs a positive start.
    if (type === 'log' && !(low > 0) && high > 0) low = high / 1000;
    return { domain: Number.isFinite(low) && Number.isFinite(high) && low <= high ? [low, high] : undefined, ...(type ? { type } : {}), ...(fixed ? { fixed } : {}) };
}

// One shared legend per channel, or one labelled block per populated facet.
// Pane order follows the drawn rows and columns, not the query's return order.
function buildLegends(plan: Plan, panes: Pane[], colors: Value[], colorScale: ColorScale | undefined, channels: WorksheetModel['channels'], format: Format) {
    const { spec } = plan;
    const blocks: LegendBlock[] = [];
    let height = 0;
    const facets = (pane: Pane) => [pane.row, pane.column].flatMap((group, i) => {
        const labels = group.path.map(({ instanceId, value }) => {
            const field = spec.instances[instanceId];
            return `${field.label} = ${memberLabel(field, value, format)}`;
        });
        const branches = i === 0 ? plan.rows : plan.columns;
        if (branches.length > 1 && group.branch.position) labels.push(group.branch.position.label);
        return labels;
    });
    const add = (pane: Pane | undefined, block: Omit<LegendBlock, 'facets' | 'offset'>) => {
        const lines = pane ? facets(pane) : [];
        block.height += legendFacetHeight * lines.length;
        blocks.push({ ...block, offset: height, facets: lines });
        height += block.height;
    };
    const labels = (field: FieldInstance, values: number[]) => field.scale === 'time' ? values.map(format.time) : format.ticks(values);
    let ordered: Pane[] | undefined;
    let sharedColors: LegendBlock['entries'] | undefined;
    for (const channel of ['color', 'size', 'opacity', 'shape'] as const) {
        const id = spec[channel];
        if (!id) continue;
        const field = spec.instances[id], title = field.label;
        const scopes = spec.scales?.[channel]?.independent
            ? ordered ??= [...panes].sort((a, b) => a.row.index - b.row.index || a.column.index - b.column.index)
            : [undefined];
        for (const pane of scopes) {
            const list = (entries: LegendBlock['entries']) => {
                const step = channel === 'size' ? 22 : 18;
                if (entries.length) add(pane, { channel, title, kind: 'list', entries, step, height: legendTitleHeight + entries.length * step + 6,
                    ...(channel === 'color' && pane?.palette ? { palette: pane.palette } : {}) });
            };
            if (channel === 'color') {
                if (field.display === 'discrete') {
                    const entries = (values: Value[]) => values.map((value, level) => ({ label: memberLabel(field, value, format), level }));
                    // Fixed domains apply even to absent members. Share their labels
                    // across facets, including when the whole image exceeds export limits.
                    list(pane?.members?.color ? entries(pane.members.color) : sharedColors ??= entries(colors));
                } else {
                    const scale = paneColor(colorScale, pane);
                    if (!scale || (pane && !pane.domains?.color)) continue;
                    const [low, high] = scale.domain;
                    const entries = labels(field, low === high ? [low] : [low, high]).map((label, level) => ({ label, level }));
                    // Dates with times may need a second line under the gradient.
                    const height = entries.length > 1 && rampWidth(entries) > metrics.legendMaxWidth - 24 ? 78 : 64;
                    add(pane, { channel, title, kind: 'ramp', step: 0, height, entries, colorScale: scale });
                }
                continue;
            }
            const scale = paneChannel(channel, channels[channel], pane);
            if (scale?.members) {
                const count = scale.members.length;
                list(scale.members.map((value, i) => ({ label: memberLabel(field, value, format), level: channel === 'shape' ? i : (i + 1) / count })));
            } else if (scale?.domain && channel !== 'shape' && (!pane || pane.domains?.[channel])) {
                const [low, high] = scale.domain;
                const samples = low === high ? [low] : [low, (low + high) / 2, high];
                list(labels(field, samples).map((label, i) => ({ label, level: levelOf(scale, samples[i], channel === 'size') })));
            }
        }
    }
    return { legends: blocks, legendHeight: height };
}
function rampWidth(entries: LegendBlock['entries']): number {
    return Math.max(110, entries.reduce((sum, entry) => sum + textWidth(entry.label, 10), 10));
}
function legendWidth(blocks: LegendBlock[]): number {
    if (!blocks.length) return 0;
    let widest = metrics.legendMinWidth - 24;
    let previous: LegendBlock['entries'] | undefined;
    for (const block of blocks) {
        widest = Math.max(widest, textWidth(block.title, metrics.fontSize, 600));
        for (const label of block.facets) widest = Math.max(widest, textWidth(label));
        if (block.entries === previous) continue;
        previous = block.entries;
        if (block.kind === 'ramp') {
            widest = Math.max(widest, Math.min(metrics.legendMaxWidth - 24, rampWidth(block.entries)));
            for (const entry of block.entries) widest = Math.max(widest, textWidth(entry.label, 10));
        } else {
            const gutter = block.channel === 'size' ? 26 : 18;
            for (const entry of block.entries) widest = Math.max(widest, textWidth(entry.label) + gutter);
        }
    }
    return Math.ceil(widest + 24);
}

function buildFrame(rows: AxisLayout, columns: AxisLayout, panes: Pane[], spec: WorksheetSpec, right: number, format: Format, headerBudget?: number): Frame {
    const pad = metrics.headerPadding * 2;
    const widest = (layout: AxisLayout, level: number) => Math.max(0, ...layout.levels[level].map(span => textWidth(memberLabel(spec.instances[span.part.instanceId], span.part.value, format))));
    const rowHeaderWidths = rows.levels.map((_, level) => Math.min(metrics.headerMaxWidth,
        Math.max(metrics.headerMinWidth, Math.ceil(Math.max(widest(rows, level), textWidth(rows.captions[level], metrics.fontSize, 600)) + pad))));
    // Deep row headers must not push the marks out of a narrow window. Over budget, every level
    // gives up width in proportion and its labels are cut with an ellipsis; no level is dropped.
    const headerTotal = rowHeaderWidths.reduce((a, b) => a + b, 0);
    if (headerBudget && headerTotal > headerBudget) {
        const floor = metrics.headerMinWidth / 2;
        const scale = Math.max(headerBudget, floor * rowHeaderWidths.length) / headerTotal;
        rowHeaderWidths.forEach((width, level) => { rowHeaderWidths[level] = Math.max(floor, Math.floor(width * scale)); });
    }
    let tickWidth = 0;
    const measureTicks = ({ scale }: AxisLeaf) => scale?.ticks.forEach((t, i) => {
        tickWidth = Math.max(tickWidth, textWidth(scale.labels?.[i] ?? format.tick(t), 10));
    });
    rows.leaves.forEach(measureTicks);
    for (const pane of panes) if (pane.yAxis) measureTicks(pane.yAxis);
    const yAxisWidth = rows.leaves.some(leaf => leaf.kind === 'continuous') ? Math.ceil(tickWidth) + 30 : 0;
    const inner = columns.levels.length - 1;
    const innerWidth = inner >= 0 ? widest(columns, inner) : 0;
    const member = columns.leaves.find(leaf => leaf.kind === 'band' && leaf.path.length === inner + 1);
    const rotateColumnLabels = Boolean(member) && innerWidth + 8 > member!.size;
    const columnHeaderHeights = columns.levels.map((_, level) => rotateColumnLabels && level === inner ? Math.ceil(Math.min(innerWidth, metrics.rotatedLabelMax)) + 10 : metrics.headerHeight);
    const columnCaptionHeight = columns.levels.length ? metrics.captionHeight : 0;
    // With a value axis on the rows, the member names of the innermost column field read better under the marks.
    const valueAxisOnRows = rows.leaves.some(leaf => leaf.kind === 'continuous');
    const membersOnly = columns.leaves.length > 0 && columns.leaves.every(leaf => leaf.kind === 'band' && leaf.path.length === inner + 1);
    const atBottom = membersOnly && (spec.innerColumnHeader ? spec.innerColumnHeader === 'bottom' : valueAxisOnRows);
    const bottomHeaderHeight = atBottom ? columnHeaderHeights[inner] : 0;
    const top = Math.max(rows.levels.length ? metrics.captionHeight : 0, columnCaptionHeight + columnHeaderHeights.reduce((a, b) => a + b, 0) - bottomHeaderHeight);
    return {
        left: rowHeaderWidths.reduce((a, b) => a + b, 0) + yAxisWidth,
        top,
        bottom: columns.leaves.some(leaf => leaf.kind === 'continuous') ? metrics.xAxisHeight : bottomHeaderHeight,
        right, bottomHeaderHeight,
        rowHeaderWidths, columnHeaderHeights, rotateColumnLabels, columnCaptionHeight, yAxisWidth,
    };
}

/**
 * Builds the axis layouts and sparse panes. The members under a header are the union of
 * what occurs anywhere along the other axis, so a pane without a record for some member
 * still leaves that member's slot empty. Absent intersections allocate no pane.
 * With spec.fit and a target size, leaf steps are scaled so the sheet fills the target.
 * With spec.stretch, the target is the window the sheet scrolls in: continuous slots share what the
 * member steps leave of it, and target.scrollbar is the thickness of a scroll bar, which takes
 * its room from the other direction when the sheet does not fit.
 * target.headerWidth caps the total width of the row headers. target.font is the font texts are measured in.
 * formats says how numbers, dates and the sheet's own words are written; the labels built here already follow it.
 * zoom replaces the range of the axes it names; marks outside a zoomed range are cut off at the edge of their pane.
 */
/** Ranges that replace what the data asks for, by the key of the axis scale. */
export type Zoom = Readonly<Record<string, readonly [number, number]>>;

export function buildModel(plan: Plan, results: Map<string, Row[]>, target?: { width: number; height: number; headerWidth?: number; font?: string; scrollbar?: number }, formats?: Formats, zoom?: Zoom): WorksheetModel {
    const { spec } = plan;
    setFont(target?.font);
    const format = resolveFormats(formats);
    const rowDrafts = new Map<string, LeafDraft>();
    const columnDrafts = new Map<string, LeafDraft>();
    const cells = new Map<string, { row: string; column: string; items: CellItem[] }>();
    const omissions = { x: new Map<string, AxisCounts>(), y: new Map<string, AxisCounts>() };
    for (const binding of plan.bindings) {
        const x = binding.column.position, y = binding.row.position;
        const observation = spec.mark === 'boxplot' ? (valueAxis(spec.mark, x, y) === 'x' ? x : y) : undefined;
        for (const record of results.get(binding.taskId) ?? []) {
            if (observation && !Number.isFinite(positionValue(observation, record))) {
                omit(countsFor(observation === x ? omissions.x : omissions.y, observation), record[resultKey(observation)]);
                continue;
            }
            const row = draft('row', binding.row, record);
            const column = draft('column', binding.column, record);
            if (!rowDrafts.has(row.id)) rowDrafts.set(row.id, row);
            if (!columnDrafts.has(column.id)) columnDrafts.set(column.id, column);
            const id = JSON.stringify([row.groupId, column.groupId]);
            let cell = cells.get(id);
            if (!cell) cells.set(id, cell = { row: row.groupId, column: column.groupId, items: [] });
            cell.items.push({ record, row: row.id, column: column.id });
        }
    }
    const direction = spec.sort === 'descending' ? -1 : 1;
    const ranks = new Map(Object.entries(spec.order ?? {}).filter(([, order]) => Array.isArray(order))
        .map(([id, order]) => [id, new Map((order as Value[]).map((value, index) => [valueKey(value), index]))]));
    // Values that order members by a measure, per field and per parent path.
    const parentKey = (id: string, parent: { instanceId: string; value: Value }[]) => JSON.stringify([id, parent.map(p => [p.instanceId, typed(p.value)])]);
    const measured = new Map<string, Map<string, number>>();
    for (const ranking of plan.rankings) for (const record of results.get(ranking.taskId) ?? []) {
        const key = parentKey(ranking.instanceId, ranking.parents.map(p => ({ instanceId: p.id, value: record[p.field] as Value })));
        const raw = record[resultKey(ranking.by)];
        let values = measured.get(key);
        if (!values) measured.set(key, values = new Map());
        if (typeof raw === 'number' && Number.isFinite(raw)) values.set(valueKey(record[spec.instances[ranking.instanceId].field]), raw);
    }
    const byMeasure = new Map(plan.rankings.map(r => [r.instanceId, r.direction === 'descending' ? -1 : 1]));
    const compare: MemberCompare = (id, a, b, parent) => {
        const sign = byMeasure.get(id);
        if (sign) {
            const values = measured.get(parentKey(id, parent));
            const va = values?.get(valueKey(a)), vb = values?.get(valueKey(b));
            // A member without a value comes last whichever way the rest runs. Equal values fall back to value order.
            if (va === undefined || vb === undefined) return va !== undefined ? -1 : vb !== undefined ? 1 : compareValue(a, b);
            return (va - vb) * sign || compareValue(a, b);
        }
        const order = spec.order?.[id];
        const rank = ranks.get(id);
        if (!rank) return compareValue(a, b) * (order ? (order === 'descending' ? -1 : 1) : direction);
        // Listed members come first in list order, the rest follow by value.
        const ra = rank.get(valueKey(a)), rb = rank.get(valueKey(b));
        return ra !== undefined && rb !== undefined ? ra - rb : ra !== undefined ? -1 : rb !== undefined ? 1 : compareValue(a, b);
    };
    const sizes = leafSizes(spec);
    const rows = buildAxis('row', rowDrafts.values(), compare, sizes.row, spec.instances);
    const columns = buildAxis('column', columnDrafts.values(), compare, sizes.column, spec.instances);
    const rowIndex = new Map(rows.leaves.map(leaf => [leaf.id, leaf.index]));
    const columnIndex = new Map(columns.leaves.map(leaf => [leaf.id, leaf.index]));
    const rowGroups = new Map(rows.groups.map(group => [group.id, group]));
    const columnGroups = new Map(columns.groups.map(group => [group.id, group]));

    const panes: Pane[] = [];
    const paneIndex = new Map<string, Pane>();
    const colors = new Map<string, Value>();
    const color = spec.color ? spec.instances[spec.color] : undefined;
    const extent: [number, number] = [Infinity, -Infinity];
    // Size, opacity and shape span the complete result too, so a mark keeps its look when the window moves.
    const channels: WorksheetModel['channels'] = {};
    const spans = (['size', 'opacity', 'shape'] as const).flatMap(channel => {
        const field = spec[channel] ? spec.instances[spec[channel]!] : undefined;
        return field ? [{ channel, field, members: new Map<string, Value>(), domain: [Infinity, -Infinity] as [number, number] }] : [];
    });
    for (const cell of cells.values()) for (const { record } of cell.items) {
        for (const span of spans) {
            if (span.field.display === 'discrete') span.members.set(valueKey(record[span.field.field]), record[span.field.field]);
            else {
                const value = positionValue(span.field, record);
                if (Number.isFinite(value)) { span.domain[0] = Math.min(span.domain[0], value); span.domain[1] = Math.max(span.domain[1], value); }
            }
        }
        if (color && (color.display === 'discrete' || spec.mark === 'boxplot')) colors.set(valueKey(record[color.field]), record[color.field]);
        if (color?.display === 'continuous') {
            const value = colorValue(color, record);
            if (Number.isFinite(value)) { extent[0] = Math.min(extent[0], value); extent[1] = Math.max(extent[1], value); }
        }
    }
    const categoryOrder = spec.categoryOrder === 'lexical' ? compareCategory : compareValue;
    const members = [...colors.values()].sort(categoryOrder);
    const mapping = plan.colorMapping;
    const palette = color?.display === 'discrete' ? mapping?.domain ?? members : [];
    for (const span of spans) {
        const options = span.channel === 'shape' ? undefined : spec.scales?.[span.channel];
        const scale: ChannelScale = span.field.display === 'discrete' ? { field: span.field, members: [...span.members.values()].sort(categoryOrder) }
            : { field: span.field, ...continuousRange(span.field, span.domain, options) };
        if (options?.range) scale.range = options.range;
        if (scale.members?.length || scale.domain) channels[span.channel] = scale;
    }
    // Boxes of different colors stand side by side in a member step, in legend order and in the same
    // place in every pane. A color field that already heads the members has one box per step anyway.
    const onAxis = color && [...plan.rows, ...plan.columns].some(branch => branchFields(branch).some(f => f.field === color.field));
    const slots = spec.mark === 'boxplot' && color && !onAxis ? new Map(members.map((value, index) => [valueKey(value), index])) : undefined;
    for (const [id, cell] of cells) {
        const row = rowGroups.get(cell.row)!;
        const column = columnGroups.get(cell.column)!;
        const marks = paneMarks(cell.items, row.branch, column.branch, plan, rowIndex, columnIndex, slots);
        const pane: Pane = { id, row, column, records: marks.map(mark => mark.record), marks, xDomain: [0, 1], yDomain: [0, 1] };
        panes.push(pane);
        paneIndex.set(id, pane);
    }
    const warnings: WorksheetWarning[] = [];
    const scaleColumns = assignScales(columns, 'x', panes, plan, format, warnings, omissions.x, zoom);
    const scaleRows = assignScales(rows, 'y', panes, plan, format, warnings, omissions.y, zoom);
    const scales = () => { scaleColumns(); scaleRows(); };
    scales();
    // A color range comes from the complete result, like an axis range.
    const colorOptions = mapping ? { min: mapping.min, max: mapping.max, ...spec.scales?.color } : spec.scales?.color;
    const colorRange = (field: FieldInstance, values: [number, number]) => {
        // Explicit descending domains run the ramp in the opposite direction.
        if (mapping && colorOptions?.min !== undefined && colorOptions.max !== undefined && colorOptions.min > colorOptions.max) {
            const range = continuousRange(field, values, { ...colorOptions, min: colorOptions.max, max: colorOptions.min });
            range.domain?.reverse();
            return range;
        }
        return continuousRange(field, values, colorOptions);
    };
    const global = color?.display === 'continuous' ? colorRange(color, extent) : undefined;
    // Keep interior color stops only for a monotonic domain, including
    // after a chart setting replaces one of the host's endpoints.
    const orderedStops = (domain: [number, number]) => {
        if (!mapping?.stops?.length) return;
        const [first, last] = domain;
        const before = (a: number, b: number) => first < last ? a < b : a > b;
        return mapping.stops.every((x, i, all) => before(i ? all[i - 1] : first, x) && before(x, last)) ? mapping.stops : undefined;
    };
    // A dimension always runs from low to high. Only a measure diverges around zero.
    const colorScale: ColorScale | undefined = color && global?.domain
        ? { field: color, domain: global.domain, type: global.type, stops: orderedStops(global.domain),
            ordered: mapping?.min !== undefined || mapping?.max !== undefined,
            ...(mapping?.interpolate ? { interpolate: mapping.interpolate } : {}),
            diverging: !mapping?.interpolate && !color.dimension && color.scale !== 'time' && !global.fixed && !global.type && extent[0] < 0 && extent[1] > 0 } : undefined;
    // Use the same returned rows for independent scales and their legends.
    // A saved paint map or an explicit host domain retains its assigned colors.
    for (const channel of ['color', 'size', 'opacity', 'shape'] as const) {
        const field = spec[channel] ? spec.instances[spec[channel]!] : undefined;
        if (!spec.scales?.[channel]?.independent || !field) continue;
        for (const pane of panes) {
            if (field.display === 'discrete') {
                if (channel === 'color' && mapping?.domain) continue;
                const members = new Map<string, Value>();
                const key = resultKey(field);
                for (const record of pane.records) members.set(valueKey(record[key]), record[key]);
                (pane.members ??= {})[channel] = [...members.values()].sort(categoryOrder);
                if (channel === 'color' && mapping?.sample) pane.palette = mapping.sample(members.size);
            } else if (channel !== 'shape') {
                const own: [number, number] = [Infinity, -Infinity];
                for (const record of pane.records) {
                    const value = channel === 'color' ? colorValue(field, record) : positionValue(field, record);
                    if (Number.isFinite(value)) { own[0] = Math.min(own[0], value); own[1] = Math.max(own[1], value); }
                }
                const range = (channel === 'color' ? colorRange(field, own) : continuousRange(field, own, spec.scales[channel])).domain;
                if (range) (pane.domains ??= {})[channel] = range;
            }
        }
    }
    const { legends, legendHeight } = buildLegends(plan, panes, palette, colorScale, channels, format);
    const right = legendWidth(legends);
    // Reserve space between facets for their own tick labels. The first Y and last X
    // axes use the fixed strips on the edges, so these gaps never duplicate the frame.
    const localY = panes.some(pane => pane.yAxis) && columns.groups.length > 1;
    const localX = panes.some(pane => pane.xAxis) && rows.groups.length > 1;
    const measure = () => {
        const next = buildFrame(rows, columns, panes, spec, right, format, target?.headerWidth);
        if ((localY && columns.gap !== next.yAxisWidth) || (localX && rows.gap !== next.bottom)) {
            if (localY) {
                columns.gap = next.yAxisWidth;
                resizeAxis(columns, leaf => leaf.size);
            }
            if (localX) {
                rows.gap = next.bottom;
                resizeAxis(rows, leaf => leaf.size);
            }
            // Only offsets changed. Keep the ticks computed for the same slot sizes.
            for (const pane of panes) {
                if (pane.xAxis) pane.xAxis.offset = pane.column.offset;
                if (pane.yAxis) pane.yAxis.offset = pane.row.offset;
            }
        }
        return next;
    };
    let frame = measure();
    // Keep room for the marks when long labels need a horizontally scrolling legend.
    const plotWidth = (width: number) => width - frame.left - (width - frame.left - frame.right < metrics.slotMinWidth ? 0 : frame.right);
    const fitWidth = target && (spec.fit === 'width' || spec.fit === 'both') && columns.size > 0;
    const fitHeight = target && (spec.fit === 'height' || spec.fit === 'both') && rows.size > 0;
    // Header and axis sizes depend on the steps and the steps on what the headers leave over.
    // Two rounds settle it; the frame of the first round is kept so the second fits it exactly.
    if (fitWidth || fitHeight) for (let round = 0; round < 2; round++) {
        if (fitWidth) fitAxis(columns, plotWidth(target!.width));
        if (fitHeight) fitAxis(rows, target!.height - frame.top - frame.bottom);
        scales();
        if (round === 0) frame = measure();
    }
    const stretch = target && !spec.fit ? spec.stretch : undefined;
    if (target && stretch && columns.leaves.length && rows.leaves.length) {
        const { width: windowWidth, height: windowHeight } = target;
        const pie = spec.mark === 'arc', wide = stretch !== 'height', tall = stretch !== 'width';
        const floors = leafFloors(spec);
        // Pies are squares, so they only grow when both directions may.
        const grows = pie ? stretch === 'both' : true;
        // A sheet that does not fit one way gets a scroll bar, which takes room from the other way.
        // Whether it fits is decided on the least size, and a bar that came never goes, so this settles.
        const bar = target.scrollbar ?? 0;
        let across = false, down = false;
        const bars = () => {
            // Tick widths and therefore all gaps between facets can change after a resize.
            const least = {
                width: pie ? (grows ? columns.leaves.length * floors.column : columns.size) : wide ? leastSize(columns, floors.column) : columns.size,
                height: pie ? (grows ? rows.leaves.length * floors.row : rows.size) : tall ? leastSize(rows, floors.row) : rows.size,
            };
            let changed = false;
            for (let pass = 0; pass < 2; pass++) {
                if (!across && frame.left + least.width + frame.right > windowWidth - (down ? bar : 0) + .5) across = changed = true;
                if (!down && windowHeight > 0 && Math.max(frame.top + least.height + frame.bottom, legendHeight) > windowHeight - (across ? bar : 0) + .5) down = changed = true;
            }
            return changed;
        };
        const place = () => {
            const roomX = plotWidth(windowWidth - (down ? bar : 0)), roomY = windowHeight - (across ? bar : 0) - frame.top - frame.bottom;
            if (pie) {
                if (!grows) return;
                const side = Math.max(floors.column, Math.min(roomX / columns.leaves.length, roomY / rows.leaves.length));
                resizeAxis(columns, () => side);
                resizeAxis(rows, () => side);
            } else {
                if (wide) stretchAxis(columns, roomX, floors.column);
                if (tall) stretchAxis(rows, roomY, floors.row);
            }
            scales();
        };
        // The axis labels depend on the slot sizes and the slot sizes on the room the labels leave.
        let settled = false;
        for (let round = 0; round < 3 && !settled; round++) {
            bars();
            place();
            const next = measure();
            settled = next.left === frame.left && next.right === frame.right && next.top === frame.top && next.bottom === frame.bottom;
            frame = next;
            if (settled) settled = !bars();
        }
        // The last frame is kept and the slots are fitted to it exactly.
        if (!settled) place();
    }
    for (const pane of panes) {
        pane.xDomain = (pane.xAxis ?? columns.leaves[pane.column.start]).scale?.domain ?? [0, 1];
        pane.yDomain = (pane.yAxis ?? rows.leaves[pane.row.start]).scale?.domain ?? [0, 1];
    }
    return { plan, rows, columns, panes, paneIndex, frame, width: frame.left + columns.size + frame.right,
        height: Math.max(frame.top + rows.size + frame.bottom, legendHeight), colors: palette, colorScale, channels, legends, legendHeight, format, ...(warnings.length ? { warnings } : {}) };
}
