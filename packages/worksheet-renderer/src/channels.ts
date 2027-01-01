import { isBin, valueKey } from './keys';
import { positionValue } from './time';
import { resultKey, type ColorScale, type AxisBranch, type FieldInstance, type Pane, type Plan, type Row, type ScaleResolver, type Value, type WorksheetSpec } from './types';
import { position, type ScaleType } from './warp';

/** Resolve only against the plotted tasks. Ranking queries can have a
 * different grain, and several bindings may reuse a single raw projection. */
export function withChannelScales(plan: Plan, results: ReadonlyMap<string, Row[]>, resolve?: ScaleResolver): Plan {
    if (!resolve) return plan;
    const positions = (branches: AxisBranch[]) => branches.flatMap(b => b.position ? [b.position] : []);
    const axes = { rows: positions(plan.rows), columns: positions(plan.columns) };
    const fields = new Set([...axes.rows, ...axes.columns]);
    const values = (field: FieldInstance) => {
        const ids = new Set(plan.bindings
            .filter(b => !fields.has(field) || b.row.position === field || b.column.position === field)
            .map(b => b.taskId));
        const key = resultKey(field);
        return [...ids].flatMap(id => (results.get(id) ?? []).map(row => row[key]));
    };
    const { axisScales, ...settings } = resolve(plan.spec, axes, values);
    // The saved measure sort still selects which records pass the query
    // limit. An explicit host order replaces only their display ranking.
    const rankings = settings.order ? plan.rankings.filter(({ instanceId }) => {
        const order = settings.order?.[instanceId];
        return typeof order !== 'string' && !Array.isArray(order);
    }) : plan.rankings;
    return { ...plan, rankings, axisScales, spec: { ...plan.spec, ...settings } };
}

/**
 * Shape has members. For size and opacity, a discrete field has members, ranked in value order; a
 * continuous field has a range. Both come from the complete result, like an axis range.
 */
export interface ChannelScale {
    field: FieldInstance;
    members?: Value[];
    domain?: [number, number];
    type?: ScaleType;
    /** An end of the range was set by hand; a size then no longer measures from zero on its own. */
    fixed?: boolean;
    /** Bars and ticks may shrink below an explicit range, but must still fit their slot. */
    extrapolate?: 'both' | 'smaller';
    /** What the lowest and the highest level turn into, in place of the built-in steps. */
    range?: [number, number];
}
/** One block of the legend strip: a title and what explains one channel. */
export interface LegendBlock {
    channel: 'color' | 'size' | 'opacity' | 'shape';
    title: string;
    /** Independent size and shape symbols follow the mark in their own view. */
    mark?: WorksheetSpec['mark'];
    /** The facet headers that identify the scope of an independent channel. */
    facets: string[];
    /** Exported multi-column lists place the block relative to its own column. */
    column?: { left: number; width: number };
    /** Top of this block in its column of the unscrolled legend. */
    offset: number;
    /** The exact ramp used for this block's marks. */
    colorScale?: ColorScale;
    /** Discrete trail widths depend on the local number of size members. */
    sizeScale?: ChannelScale;
    /** One color per member when a scheme is sampled independently. */
    palette?: string[];
    /** 'ramp' is a continuous color band from the first entry to the last; 'list' has one row per entry. */
    kind: 'list' | 'ramp';
    /** `level` is where the entry sits on its channel. A fixed bin scale can extrapolate. */
    entries: { label: string; level: number; structured?: boolean }[];
    /** Height of one row of a list. */
    step: number;
    height: number;
}
export const legendTitleHeight = 28;
export const legendFacetHeight = 16;

/** Both the legend and the marks use the same local scale. */
export function paneChannel(channel: 'size' | 'opacity' | 'shape', scale?: ChannelScale, pane?: Pane, view?: WorksheetSpec): ChannelScale | undefined {
    // Shared bins have the same domain, but an automatic view can interpret
    // the output as a point area, a bounded tick length or a line width.
    if (view && channel === 'size' && scale?.field.scale === 'bin' && scale.fixed) {
        const { mark } = view;
        const extrapolate = mark === 'point' || mark === 'circle' ? 'both' : mark === 'bar' || mark === 'tick' ? 'smaller' : undefined;
        scale = { ...scale, range: view.scales?.size?.range ?? scale.range, extrapolate };
    }
    const members = pane?.members?.[channel];
    const domain = channel !== 'shape' && pane?.domains?.[channel];
    return !scale ? undefined : members ? { ...scale, members } : domain ? { ...scale, domain } : scale;
}
export function paneColor(scale?: ColorScale, pane?: Pane): ColorScale | undefined {
    const domain = pane?.domains?.color;
    return scale && domain ? { ...scale, domain, diverging: scale.diverging && domain[0] < 0 && domain[1] > 0 } : scale;
}

/** A bin supplies its lower edge to a visual scale. Its midpoint is only a position. */
export function channelValue(field: FieldInstance, record: Row): number {
    if (field.scale !== 'bin') return positionValue(field, record);
    const bin = record[resultKey(field)];
    return isBin(bin) ? bin[0] : NaN;
}

/**
 * Where a record sits on a channel. NaN when it has no value there.
 * A member's default level is its rank, so the first member is already above zero. A continuous
 * value is placed in its range; `fromZero` measures it from zero instead when the whole
 * range is on one side of zero, which is what makes a size read as a quantity.
 */
export function level(scale: ChannelScale, record: Row, fromZero = false): number {
    if (scale.members) {
        const index = memberIndex(scale, record[resultKey(scale.field)]);
        return index < 0 ? NaN : memberLevel(scale, index);
    }
    return levelOf(scale, channelValue(scale.field, record), fromZero);
}
/** An explicit output range includes both endpoints, or its midpoint for a single category. */
export function memberLevel(scale: ChannelScale, index: number) {
    const count = scale.members!.length;
    return scale.range ? count === 1 ? 0.5 : index / (count - 1) : (index + 1) / count;
}
export function levelOf(scale: ChannelScale, value: number, fromZero = false): number {
    if (!Number.isFinite(value) || !scale.domain) return NaN;
    let [low, high] = scale.domain;
    // Dates run from the first instant, and a log scale has no zero to measure from.
    if (fromZero && scale.field.scale !== 'time' && !scale.fixed && scale.type !== 'log') {
        if (low >= 0) low = 0;
        else if (high <= 0) {
            // A dimension increases in value order. A measure shows magnitude.
            if (scale.field.dimension) high = 0;
            else [low, high] = [0, low];
        }
    }
    // A constant dimension lies at the midpoint. A single measure keeps its full size.
    if (high === low) return scale.field.dimension || scale.field.scale === 'time' ? .5 : 1;
    const t = position([low, high], value, scale.type);
    // Fixed bin bounds are interpolation anchors. A bin beyond them can
    // still have a distinct area or opacity, within the mark's limits.
    if (scale.extrapolate && scale.range) {
        const output = inRange(scale.range, t);
        if (Math.abs(output) <= Number.MAX_SAFE_INTEGER && (scale.extrapolate === 'both' || output < Math.min(...scale.range))) return t;
    }
    return Math.min(1, Math.max(0, t));
}
// A pane keeps its members across scrolls, even when it takes a local copy of the scale.
const indices = new WeakMap<Value[], Map<string, number>>();
export function memberIndex(scale: ChannelScale, value: Value): number {
    const members = scale.members!;
    let index = indices.get(members);
    if (!index) indices.set(members, index = new Map(members.map((member, i) => [valueKey(member), i])));
    return index.get(valueKey(value)) ?? -1;
}

/** Symbol outlines in the order members take them. They start over when the members outnumber them. */
export const shapes = ['circle', 'square', 'triangle-up', 'cross', 'diamond', 'triangle-right', 'triangle-down', 'triangle-left'] as const;
/** Area of a point mark at a size level, in square px. */
export const pointArea = (t: number) => 12 + t * 244;
/** A lone line is drawn as a dot. Its explicit size is a diameter, not an area. */
export function symbolArea(t: number, range?: [number, number], line = false) {
    if (!Number.isFinite(t)) return 44;
    if (!range) return pointArea(t);
    const size = Math.max(1, inRange(range, t));
    return line ? Math.min(size, Math.sqrt(Number.MAX_VALUE)) ** 2 : size;
}
/** Share of the default thickness a bar or the default length a tick takes at a size level. */
export const thicknessShare = (t: number) => 0.25 + 0.75 * t;
/** A tick has a length in pixels or takes a share of the available step. */
export function tickLength(step: number, t: number, range?: [number, number]) {
    return !Number.isFinite(t) ? step : range ? Math.max(1, inRange(range, t)) : step * thicknessShare(t);
}
/** Opacity at an opacity level. The faintest mark stays readable. */
export const opacityAt = (t: number) => 0.25 + 0.75 * t;
/** The value at a level of a range set by hand. */
export const inRange = (range: [number, number], t: number) => range[0] + (range[1] - range[0]) * t;
