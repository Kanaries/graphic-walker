import { valueKey } from './keys';
import { positionValue } from './time';
import { resultKey, type FieldInstance, type Row, type Value } from './types';
import { position, type ScaleType } from './warp';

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
    /** What the lowest and the highest level turn into, in place of the built-in steps. */
    range?: [number, number];
}
/** One block of the legend strip: a title and what explains one channel. */
export interface LegendBlock {
    channel: 'color' | 'size' | 'opacity' | 'shape';
    title: string;
    /** 'ramp' is a continuous color band from the first entry to the last; 'list' has one row per entry. */
    kind: 'list' | 'ramp';
    /** `level` is where the entry sits on its channel, from 0 to 1. */
    entries: { label: string; level: number }[];
    /** Height of one row of a list. */
    step: number;
    height: number;
}
export const legendTitleHeight = 28;

/**
 * Where a record sits on a channel, from 0 to 1. NaN when it has no value there.
 * A member's default level is its rank, so the first member is already above zero. A continuous
 * value is placed in its range; `fromZero` measures it from zero instead when the whole
 * range is on one side of zero, which is what makes a size read as a quantity.
 */
export function level(scale: ChannelScale, record: Row, fromZero = false): number {
    if (scale.members) {
        const index = memberIndex(scale, record[resultKey(scale.field)]);
        return index < 0 ? NaN : memberLevel(scale, index);
    }
    return levelOf(scale, positionValue(scale.field, record), fromZero);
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
    return Math.min(1, Math.max(0, position([low, high], value, scale.type)));
}
const indices = new WeakMap<ChannelScale, Map<string, number>>();
export function memberIndex(scale: ChannelScale, value: Value): number {
    let index = indices.get(scale);
    if (!index) indices.set(scale, index = new Map(scale.members!.map((member, i) => [valueKey(member), i])));
    return index.get(valueKey(value)) ?? -1;
}

/** Symbol outlines in the order members take them. They start over when the members outnumber them. */
export const shapes = ['circle', 'square', 'triangle-up', 'cross', 'diamond', 'triangle-right', 'triangle-down', 'triangle-left'] as const;
/** Area of a point mark at a size level, in square px. */
export const pointArea = (t: number) => 12 + t * 244;
/** Share of the default thickness a bar or the default length a tick takes at a size level. */
export const thicknessShare = (t: number) => 0.25 + 0.75 * t;
/** Opacity at an opacity level. The faintest mark stays readable. */
export const opacityAt = (t: number) => 0.25 + 0.75 * t;
/** The value at a level of a range set by hand. */
export const inRange = (range: [number, number], t: number) => range[0] + (range[1] - range[0]) * t;
