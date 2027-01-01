import { pathKey, valueKey } from './keys';
import type { WorksheetModel, AxisBranch, AxisGroup, AxisLayout, AxisLeaf, AxisScale, AxisScaleOptions, FieldInstance, HeaderSpan, Pane, PathPart, Plan, Value, WorksheetSpec, WorksheetWarning } from './types';

/** The only place layout sizes are defined. CSS px. */
export const metrics = {
    bandWidth: 40,
    bandHeight: 24,
    /** Member width when the marks are numbers rather than shapes. */
    textCellWidth: 76,
    legendMinWidth: 96,
    legendMaxWidth: 190,
    slotWidth: 200,
    slotHeight: 160,
    /** The least a continuous axis slot gets, whatever a host asks for and however little room there is. */
    slotMinWidth: 80,
    slotMinHeight: 60,
    /** Side of the cell that holds one pie. */
    pieSize: 160,
    /** The least a pie gets when the sheet is stretched to its window. */
    pieMinSize: 96,
    headerHeight: 24,
    captionHeight: 22,
    xAxisHeight: 40,
    headerMinWidth: 56,
    headerMaxWidth: 180,
    headerPadding: 6,
    rotatedLabelMax: 96,
    /** Inset of a continuous scale inside its slot, at the domain start and end. */
    scalePadStart: 2,
    scalePadEnd: 12,
    fontSize: 11,
    /** Share of a member step covered by a bar. */
    barFill: 0.7,
    /** Space for a box and its gap. Even a box at the lowest size level must be wider than its whisker. */
    boxSlotMin: 3,
    sizedBoxSlotMin: 6,
    /** Width of a bar positioned by a second aggregate. */
    aggregateBarWidth: 5,
};

// Marks on both endpoints of a scale need clearance from the frozen headers.
// Redistribute the same padding so zoom continues to use the same inner span.
const normalInsets = { start: metrics.scalePadStart, end: metrics.scalePadEnd };
const half = (normalInsets.start + normalInsets.end) / 2;
const balancedInsets = { start: half, end: half };
export const scaleInsets = (leaf: AxisLeaf) =>
    leaf.scale?.balancedInsets || (leaf.scale?.type === 'log' && leaf.scale.domain[0] < 0) ? balancedInsets : normalInsets;

export interface LeafSizes { band: number; continuous: number }
export function leafSizes(spec: WorksheetSpec): { row: LeafSizes; column: LeafSizes } {
    // A pie fills a cell of its own, so every position is as large as an axis slot.
    if (spec.mark === 'arc') {
        // Give explicit pixel radii their natural room when no pane size or
        // viewport has been requested. Constrained panes fit all rings together.
        const [a = 0, b = 0] = (spec.radius && spec.scales?.radius?.range) || [];
        const side = Math.max(metrics.pieSize, 2 * Math.max(a, b) + 1);
        const height = Math.max(48, spec.pane?.height ?? side), width = Math.max(48, spec.pane?.width ?? side);
        return { row: { band: height, continuous: height }, column: { band: width, continuous: width } };
    }
    return {
        row: { band: Math.max(12, spec.band?.height ?? metrics.bandHeight), continuous: Math.max(metrics.slotMinHeight, spec.pane?.height ?? metrics.slotHeight) },
        column: { band: Math.max(12, spec.band?.width ?? (spec.mark === 'text' ? metrics.textCellWidth : metrics.bandWidth)), continuous: Math.max(metrics.slotMinWidth, spec.pane?.width ?? metrics.slotWidth) },
    };
}
/**
 * The least a stretched slot gets before the sheet scrolls instead. A pane size the host set is
 * that least size; without one a slot may get smaller than it is in a sheet that is not stretched.
 */
export function leafFloors(spec: WorksheetSpec): { row: number; column: number } {
    if (spec.mark === 'arc') {
        const side = Math.max(48, Math.min(spec.pane?.width ?? metrics.pieMinSize, spec.pane?.height ?? metrics.pieMinSize));
        return { row: side, column: side };
    }
    return { row: Math.max(metrics.slotMinHeight, spec.pane?.height ?? 0), column: Math.max(metrics.slotMinWidth, spec.pane?.width ?? 0) };
}

export type TextMeasure = (text: string, fontSize: number, fontWeight: number, font: string) => number;
export const defaultFont = 'system-ui, sans-serif';
let measure: TextMeasure | undefined;
let font = defaultFont;
/**
 * The font every width is measured in until the next call. Layout and scene building are
 * synchronous and each sets it on entry, so two sheets with different fonts do not mix.
 */
export function setFont(next?: string) { font = next || defaultFont; }
const measured = new Map<string, number>();
/**
 * Installs a real text measurer, for example a canvas context in the browser. Layout and
 * every backend read widths through textWidth, so they always agree. Without a measurer,
 * as in Node, widths are estimated from character counts.
 */
export function setTextMeasure(next?: TextMeasure) { measure = next; measured.clear(); }
export function textWidth(text: string, fontSize = metrics.fontSize, fontWeight = 400, family = font): number {
    if (measure) {
        const key = `${family}|${fontWeight}|${fontSize}|${text}`;
        let width = measured.get(key);
        if (width === undefined) {
            if (measured.size > 50_000) measured.clear();
            measured.set(key, width = measure(text, fontSize, fontWeight, family));
        }
        return width;
    }
    let width = 0;
    for (const char of text) width += char.codePointAt(0)! > 0x2e7f ? fontSize : fontSize * 0.58;
    return width;
}
export function fitText(text: string, width: number, fontSize = metrics.fontSize, fontWeight = 400): string {
    if (textWidth(text, fontSize, fontWeight) <= width) return text;
    let result = '';
    let used = textWidth('…', fontSize, fontWeight);
    for (const char of text) {
        used += textWidth(char, fontSize, fontWeight);
        if (used > width) break;
        result += char;
    }
    return result ? `${result}…` : '';
}

/** Deep IDs often differ at the end. Keep both ends of a structured label,
 * while the tooltip and selection retain the entire member. */
export function fitMemberText(label: string, width: number, structured: boolean, fontSize = metrics.fontSize): string {
    if (!structured) return fitText(label, width, fontSize);
    if (textWidth(label, fontSize) <= width) return label;
    const chars = Array.from(label);
    let start = chars.length, used = 0;
    while (start > 0) {
        const next = used + textWidth(chars[start - 1], fontSize);
        if (next > width / 2) break;
        used = next;
        start--;
    }
    return fitText(label, width - used, fontSize) + chars.slice(start).join('');
}

/**
 * Ticks at multiples of 1, 2 or 5 times a power of ten. The domain stays the data range,
 * so marks use the whole slot and the last tick may sit below the maximum.
 */
export function tickScale(min: number, max: number, pixels: number, gap: number, least = 2): AxisScale {
    if (min === max) { if (min > 0) min = 0; else if (min < 0) max = 0; else max = 1; }
    // At least `least` steps across the range, however little room there is.
    const raw = (max - min) / Math.max(least, Math.floor(pixels / gap));
    const power = 10 ** Math.floor(Math.log10(raw));
    const unit = raw / power;
    // Geometric midpoints between 1, 2, 5 and 10 pick the step nearest to the wanted spacing.
    const step = (unit < Math.SQRT2 ? 1 : unit < Math.sqrt(10) ? 2 : unit < Math.sqrt(50) ? 5 : 10) * power;
    const first = Math.ceil(min / step - 1e-9), last = Math.floor(max / step + 1e-9);
    // Two aggregates can be just one floating-point unit apart. At that scale i++ may never advance.
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return { domain: [min, max], ticks: [min, max] };
    const ticks: number[] = [];
    for (let i = first; i <= last; i++) ticks.push(Number((i * step).toPrecision(12)));
    return { domain: [min, max], ticks };
}

/** A saved range names screen coordinates, even on Y. Resolve an open end
 * after each resize, then work from the same origin as the natural axis. */
export function axisOutput(axis: 'x' | 'y', size: number, range?: AxisScaleOptions['range']): AxisScale['output'] {
    if (!range) return;
    const a = Number.isFinite(range[0]) ? range[0] : undefined;
    const b = Number.isFinite(range[1]) ? range[1] : undefined;
    if (a === undefined && b === undefined) return;
    const start = axis === 'x' ? a ?? 0 : size - (a ?? size);
    const end = axis === 'x' ? b ?? size : size - (b ?? 0);
    const span = end - start;
    if (Number.isFinite(span)) return { start, span };
}

export const scaleStart = (leaf: AxisLeaf) => leaf.scale?.output?.start ?? scaleInsets(leaf).start;
export const scaleSpan = (leaf: AxisLeaf) => leaf.scale?.output?.span ?? (leaf.size - metrics.scalePadStart - metrics.scalePadEnd);

export interface LeafDraft {
    id: string;
    groupId: string;
    branch: AxisBranch;
    path: PathPart[];
    kind: AxisLeaf['kind'];
}

interface BandDomain {
    field: FieldInstance;
    values: Value[];
    rank: Map<string, number>;
    parents: Set<string>;
    observed: number;
    sparse: boolean;
}

// Count empty slots before laying any out. A domain returned from the full data
// can otherwise multiply a sparse result by the number of parent headers.
function bandDomains(axis: 'row' | 'column', drafts: LeafDraft[], scales: Plan['axisScales'], warnings: WorksheetWarning[]) {
    const domains = new Map<string, BandDomain>();
    if (!scales || !Object.values(scales).some(scale => scale.members?.length)) return domains;
    for (const leaf of drafts) {
        const field = leaf.branch.position;
        if (!field || leaf.kind !== 'band') continue;
        const values = scales[field.id]?.members;
        if (!values?.length) continue;
        let domain = domains.get(field.id);
        if (!domain) {
            const rank = new Map<string, number>();
            values.forEach((value, i) => {
                const key = valueKey(value);
                if (!rank.has(key)) rank.set(key, i);
            });
            domains.set(field.id, domain = { field, values, rank, parents: new Set(), observed: 0, sparse: false });
        }
        domain.parents.add(leaf.groupId);
        if (domain.rank.has(valueKey(leaf.path[leaf.path.length - 1].value))) domain.observed++;
    }
    // Bound only the added headers on this axis. Real members are never
    // discarded, and a compacted field keeps its host order in every parent.
    let budget = 250_000;
    for (const domain of domains.values()) {
        const count = domain.parents.size * domain.rank.size - domain.observed;
        if (count <= budget) budget -= count;
        else {
            domain.sparse = true;
            const { field, label } = domain.field;
            warnings.push({ code: 'axis-slots-omitted', reason: 'domain-size', axis: axis === 'row' ? 'y' : 'x', field, label, count });
        }
    }
    return domains;
}

// Orders leaves as a tree walk. Children of a node are bucketed by field, buckets follow
// branch order, members inside a bucket follow value order. This is a total order for any
// mix of concatenated branches, and it keeps the leaves under one header contiguous.
/** `parent` is the header path above the two members, which a per-parent order needs. */
export type MemberCompare = (instanceId: string, a: Value, b: Value, parent: PathPart[]) => number;
function orderLeaves(drafts: LeafDraft[], compare: MemberCompare, domains: Map<string, BandDomain>): LeafDraft[] {
    const visit = (items: LeafDraft[], level: number): LeafDraft[] => {
        const buckets = new Map<string, { rank: number; terminal: boolean; items: LeafDraft[] }>();
        for (const item of items) {
            const part = item.path[level];
            // The member level of a band branch stays with its branch so that a pane's members are contiguous.
            const own = part && item.kind === 'band' && level === item.path.length - 1;
            const key = part ? `m:${part.instanceId}${own ? `:${item.branch.order}` : ''}` : `t:${item.branch.order}`;
            const bucket = buckets.get(key) ?? { rank: item.branch.order, terminal: !part, items: [] };
            bucket.rank = Math.min(bucket.rank, item.branch.order);
            bucket.items.push(item);
            buckets.set(key, bucket);
        }
        return [...buckets.values()].sort((a, b) => a.rank - b.rank || Number(a.terminal) - Number(b.terminal)).flatMap(bucket => {
            if (bucket.terminal) return bucket.items;
            const members = new Map<string, LeafDraft[]>();
            for (const item of bucket.items) {
                const key = valueKey(item.path[level].value);
                const list = members.get(key) ?? [];
                list.push(item);
                members.set(key, list);
            }
            const first = bucket.items[0], field = first.path[level].instanceId, parent = first.path.slice(0, level);
            const domain = first.kind === 'band' && level === first.path.length - 1 ? domains.get(field) : undefined;
            const fixed: LeafDraft[] = [];
            if (domain && !domain.sparse) {
                // Only terminal bands have one leaf per member. Reserve the same
                // slots under each real parent without creating cells or records.
                for (const [key, i] of domain.rank) {
                    fixed.push(members.get(key)?.[0] ?? {
                        ...first, id: first.groupId + ':' + key, path: [...parent, { instanceId: field, value: domain.values[i] }],
                    });
                    members.delete(key);
                }
            }
            const rest = [...members.values()].sort((a, b) => {
                const av = a[0].path[level].value, bv = b[0].path[level].value;
                if (domain?.sparse) {
                    const ra = domain.rank.get(valueKey(av)) ?? Infinity, rb = domain.rank.get(valueKey(bv)) ?? Infinity;
                    if (ra !== rb) return ra - rb;
                }
                return compare(field, av, bv, parent);
            }).flatMap(list => visit(list, level + 1));
            return fixed.length ? fixed.concat(rest) : rest;
        });
    };
    return visit(drafts, 0);
}

export function buildAxis(
    axis: 'row' | 'column', drafts: LeafDraft[], compare: MemberCompare, sizes: LeafSizes, plan: Plan, warnings: WorksheetWarning[],
): AxisLayout {
    const { instances } = plan.spec;
    const domains = bandDomains(axis, drafts, plan.axisScales, warnings);
    const leaves: AxisLeaf[] = [];
    const groups: AxisGroup[] = [];
    let offset = 0;
    for (const draft of orderLeaves(drafts, compare, domains)) {
        const size = draft.kind === 'continuous' ? sizes.continuous : sizes.band;
        let group = groups[groups.length - 1];
        if (!group || group.id !== draft.groupId) {
            group = { id: draft.groupId, index: groups.length, branch: draft.branch, path: draft.path.slice(0, draft.branch.facets.length), start: leaves.length, end: leaves.length, offset, size: 0 };
            const position = draft.branch.position;
            // Pie facets have no Cartesian position. An x/y output range from
            // a previous chart must neither resize the pies nor reassign slices.
            if (draft.kind === 'band' && position && plan.spec.mark !== 'arc') {
                const range = plan.axisScales?.[position.id]?.range ?? plan.spec.scales?.[axis === 'row' ? 'rows' : 'columns']?.range;
                if (range) group.bandRange = range;
            }
            groups.push(group);
            group.layoutStep = size;
        }
        leaves.push({ id: draft.id, index: leaves.length, branch: draft.branch, path: draft.path, kind: draft.kind, group: group.index, offset, size });
        group.end = leaves.length;
        group.size += size;
        offset += size;
    }
    return { axis, leaves, groups, ...axisHeaders(axis, leaves, instances), size: offset };
}

function axisHeaders(axis: 'row' | 'column', leaves: AxisLeaf[], instances: WorksheetSpec['instances']) {
    const depth = leaves.reduce((depth, leaf) => Math.max(depth, leaf.path.length), 0);
    const levels: HeaderSpan[][] = [];
    const captions: string[] = [];
    for (let level = 0; level < depth; level++) {
        const spans: HeaderSpan[] = [];
        const names = new Set<string>();
        for (const leaf of leaves) {
            const part = leaf.path[level];
            if (!part) continue;
            names.add(instances[part.instanceId].label);
            const key = pathKey(axis, leaf.path.slice(0, level + 1));
            const open = spans[spans.length - 1];
            if (open && open.end === leaf.index && open.key === key) open.end = leaf.index + 1;
            else spans.push({ key, part, start: leaf.index, end: leaf.index + 1 });
        }
        levels.push(spans);
        captions.push([...names].join(', '));
    }
    return { levels, captions };
}

function bandOutput(group: AxisGroup, fitted = false) {
    if (!group.bandRange) return;
    const [a = 0, b = group.size] = group.bandRange;
    // Translate a negative start and end together. Preserve both distances
    // and direction while keeping the first visible slot inside its pane.
    const start = Math.max(0, Math.min(a, b)), span = Math.abs(b - a);
    // Fitted charts keep their allocated pane. An auto sheet can also shrink
    // when a host fits many categories into a short range.
    const size = Math.max(fitted ? group.size : 1, start + span);
    return { start, step: span / (group.end - group.start), size, reversed: a > b };
}

// Label rotation, scrollbar reservation and the final placement must agree
// when a range exceeds the side limit. Final placement also checks image area.
function bandProjection(layout: AxisLayout, fitted = false, limit = imageLimits.side / imageLimits.minScale) {
    if (!layout.groups.some(g => g.bandRange)) return;
    let extra = 0;
    const outputs = layout.groups.map(group => {
        const output = bandOutput(group, fitted);
        if (output?.step) extra += output.size - group.size;
        return output;
    });
    const oversized = !Number.isFinite(extra) || extra > Math.max(0, limit - layout.size);
    return { outputs, oversized };
}

export function bandStep(layout: AxisLayout, leaf: AxisLeaf) {
    if (!layout.groups[leaf.group].bandRange) return leaf.size;
    const projection = bandProjection(layout);
    if (!projection || projection.oversized) return leaf.size;
    // Facets with extra, unlisted categories can have a smaller step.
    let step = Infinity;
    for (const output of projection.outputs) if (output?.step) step = Math.min(step, output.step);
    return Number.isFinite(step) ? step : leaf.size;
}

/** Converting between member order and screen order is its own inverse. */
export const bandIndex = (group: AxisGroup, index: number) => group.reversed ? group.start + group.end - 1 - index : index;

/** Apply the final pixel range once after fit/stretch. Keep leaf offsets in
 * screen order so headers, binary search, hit testing and exports agree. */
export function placeBands(
    layout: AxisLayout, plan: Plan, panes: Pane[], warnings: WorksheetWarning[], frame: number, opposite: number,
) {
    const horizontal = layout.axis === 'column';
    const limit = Math.min(imageLimits.side / imageLimits.minScale, Math.floor(imageLimits.vectorArea / Math.max(1, opposite))) - frame;
    const fit = plan.spec.fit;
    const fitted = fit === 'both' || fit === (horizontal ? 'width' : 'height');
    const projection = bandProjection(layout, fitted, limit);
    if (!projection) return;
    const { outputs, oversized } = projection;
    const skipped = new Map<FieldInstance, number>();
    let shift = 0, reverse = false;
    for (const group of layout.groups) {
        const output = outputs[group.index];
        group.offset += shift;
        if (!output || oversized || !output.step) {
            if (output) {
                const field = group.branch.position!;
                skipped.set(field, (skipped.get(field) ?? 0) + 1);
            }
            if (shift) for (let i = group.start; i < group.end; i++) layout.leaves[i].offset += shift;
            continue;
        }
        shift += output.size - group.size;
        group.size = output.size;
        if (output.reversed) {
            group.reversed = reverse = true;
            for (let i = group.start, j = group.end - 1; i < j; i++, j--) {
                [layout.leaves[i], layout.leaves[j]] = [layout.leaves[j], layout.leaves[i]];
            }
        }
        for (let i = group.start; i < group.end; i++) {
            const leaf = layout.leaves[i];
            leaf.index = i;
            leaf.offset = group.offset + output.start + (i - group.start) * output.step;
            leaf.size = output.step;
        }
    }
    layout.size += shift;
    if (reverse) Object.assign(layout, axisHeaders(layout.axis, layout.leaves, plan.spec.instances));
    if (!oversized) for (const pane of panes) {
        const group = horizontal ? pane.column : pane.row;
        const local = horizontal ? pane.xAxis : pane.yAxis;
        if (local) local.offset = group.offset;
        if (group.reversed) for (const mark of pane.marks) mark[layout.axis] = bandIndex(group, mark[layout.axis]);
    }
    for (const [{ field, label }, count] of skipped) warnings.push({
        code: 'axis-range-fallback', axis: horizontal ? 'x' : 'y', field, label, count, reason: oversized ? 'oversized' : 'collapsed',
    });
}

// Image and scroll bounds for explicit output ranges. A range must not turn
// an otherwise exportable sheet into a multi-gigapixel surface.
export const imageLimits = { side: 16_000, area: 64_000_000, vectorArea: 100_000_000, minScale: .25 };

/** Gives every leaf the size `sizeOf` returns and moves the leaves and groups after it along. */
export function resizeAxis(layout: AxisLayout, sizeOf: (leaf: AxisLeaf) => number) {
    let offset = 0;
    for (const group of layout.groups) {
        if (group.index) offset += layout.gap ?? 0;
        group.offset = offset;
        for (let i = group.start; i < group.end; i++) {
            const leaf = layout.leaves[i];
            leaf.offset = offset;
            leaf.size = sizeOf(leaf);
            offset += leaf.size;
        }
        group.size = offset - group.offset;
        group.layoutStep = layout.leaves[group.start].size;
    }
    layout.size = offset;
}
function gaps(layout: AxisLayout) {
    return Math.max(0, layout.groups.length - 1) * (layout.gap ?? 0);
}
// A binned branch can need more than its share. Reclaim only the spare
// room from other leaves, proportionally, before introducing a scrollbar.
function reserveSpace(layout: AxisLayout, size: (leaf: AxisLeaf) => number, minimum: (leaf: AxisLeaf) => number) {
    let needed = 0, spare = 0;
    for (const leaf of layout.leaves) {
        const difference = minimum(leaf) - size(leaf);
        if (difference > 0) needed += difference;
        else spare -= difference;
    }
    const take = spare > 0 ? Math.min(1, needed / spare) : 0;
    resizeAxis(layout, leaf => {
        const min = minimum(leaf), wanted = size(leaf);
        return min >= wanted ? min : wanted - (wanted - min) * take;
    });
}

/** Fit the leaves proportionally, keeping the room for local tick labels fixed. */
export function fitAxis(layout: AxisLayout, room: number, minimum?: readonly number[]) {
    const fixed = gaps(layout);
    const factor = Math.max(1, room - fixed) / (layout.size - fixed);
    // A row of independent axes can need more space for labels than the whole target.
    // Let the sheet scroll in that case, keeping the data interval positive.
    const squeezed = fixed > 0 && layout.leaves.some(leaf =>
        leaf.size * factor < (leaf.kind === 'continuous' ? metrics.scalePadStart + metrics.scalePadEnd + 1 : 1));
    const floor = layout.axis === 'column' ? metrics.slotMinWidth : metrics.slotMinHeight;
    const least = (leaf: AxisLeaf) => leaf.kind === 'continuous' ? floor : 12;
    const size = (leaf: AxisLeaf) => Math.max(squeezed ? least(leaf) : 0, leaf.size * factor);
    if (!minimum) resizeAxis(layout, size);
    else reserveSpace(layout, size, leaf => Math.max(minimum[leaf.index], Math.min(size(leaf), least(leaf))));
    // Summing fractional steps can fall just below the requested size and
    // cost the canvas a pixel on export. Preserve genuine overflow.
    if (Math.abs(layout.size - room) < 1e-9) layout.size = room;
}
/** What the axis measures with every continuous slot at `floor`: the least room it can be stretched into. */
export function leastSize(layout: AxisLayout, floor?: number, minimum?: readonly number[]): number {
    const projection = bandProjection(layout);
    return layout.groups.reduce((sum, group) => {
        const output = projection?.outputs[group.index];
        if (output?.step && !projection?.oversized) return sum + output.size;
        const leaf = layout.leaves[group.start];
        return sum + (leaf.kind === 'continuous' && floor !== undefined ? Math.max(floor, minimum?.[leaf.index] ?? 0) : group.size);
    }, gaps(layout));
}
/**
 * Shares `room` among the continuous slots, after the member steps have taken theirs. The steps
 * keep their size whatever the room is. No slot gets less than its minimum, so an axis that does
 * not fit comes out longer than the room.
 */
export function stretchAxis(layout: AxisLayout, room: number, floor: number, minimum?: readonly number[]) {
    const slots = layout.groups.reduce((count, group) => count + Number(layout.leaves[group.start].kind === 'continuous'), 0);
    if (!slots) return;
    const size = Math.max(floor, (room - leastSize(layout, 0)) / slots);
    const step = (leaf: AxisLeaf) => leaf.kind === 'continuous' ? size : leaf.size;
    if (!minimum) return resizeAxis(layout, step);
    reserveSpace(layout, step, leaf => leaf.kind === 'continuous' ? Math.max(floor, minimum[leaf.index]) : leaf.size);
}

// When the legend is taller than the chart, scrolling through its last
// entries leaves the bottom row of panes in view. Hit testing uses this too.
export function plotScrollTop(model: WorksheetModel, y: number, height: number) {
    const content = model.frame.top + model.rows.size + model.frame.bottom;
    return model.legendHeight > content ? Math.min(y, Math.max(0, content - height)) : y;
}

export function legendPinned(model: WorksheetModel, width: number) {
    return model.width <= width || width - model.frame.left - model.frame.right >= Math.max(120, width * .3);
}

export function lowerBound(length: number, before: (index: number) => boolean): number {
    let low = 0;
    let high = length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (before(middle)) low = middle + 1; else high = middle;
    }
    return low;
}
/** Half-open range of leaves that intersect the logical interval [from, to). */
export function leafRange(layout: AxisLayout, from: number, to: number): [number, number] {
    return slotRange(layout.leaves, from, to);
}
function slotRange(slots: AxisLeaf[] | AxisGroup[], from: number, to: number): [number, number] {
    const start = lowerBound(slots.length, i => slots[i].offset + slots[i].size <= from);
    const end = lowerBound(slots.length, i => slots[i].offset < to);
    return [start, Math.max(start, end)];
}

/** A category range can leave room on either side of the visible members.
 * Grids and parent headers still span that room. Axis gaps are outside it. */
export function visibleRange(layout: AxisLayout, from: number, to: number) {
    const [start, end] = leafRange(layout, from, to);
    const [first, last] = slotRange(layout.groups, from, to);
    const leading = first < last ? layout.groups[first] : undefined;
    const trailing = first < last ? layout.groups[last - 1] : undefined;
    // Include a boundary leaf for a visible parent, without visiting the rest
    // of that parent's offscreen members.
    const headerStart = leading ? Math.min(start, leading.end - 1) : start;
    const headerEnd = trailing ? Math.max(end, trailing.start + 1) : end;
    return { start, end, first, last, leading, trailing, headerStart, headerEnd };
}

export function headerBounds(layout: AxisLayout, span: HeaderSpan, level: number) {
    const first = layout.leaves[span.start], last = layout.leaves[span.end - 1];
    const member = first.kind === 'band' && level === first.path.length - 1;
    const a = member ? first : layout.groups[first.group], b = member ? last : layout.groups[last.group];
    return { first, member, start: a.offset, end: b.offset + b.size };
}

export function groupAt(layout: AxisLayout, pixel: number) {
    const { groups } = layout;
    const group = groups[lowerBound(groups.length, i => groups[i].offset + groups[i].size <= pixel)];
    return group && group.offset <= pixel ? group : undefined;
}
/** Spans that intersect the half-open leaf range. */
export function spansIn(spans: HeaderSpan[], start: number, end: number): HeaderSpan[] {
    const first = lowerBound(spans.length, i => spans[i].end <= start);
    const last = lowerBound(spans.length, i => spans[i].start < end);
    return spans.slice(first, last);
}
