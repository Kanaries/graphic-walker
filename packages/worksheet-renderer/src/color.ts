import { expressionFunction } from 'vega';
import { isRange, valueKey } from './keys';
import { fieldTime, numberValue } from './time';
import { resultKey, type ColorScale, type ColorSource, type FieldInstance, type Plan, type Row, type Value } from './types';
import { position } from './warp';

/**
 * Resolve the host's color scale against the returned rows, before panes sort or
 * repeat them. Ranking queries never draw marks and must not contribute values.
 */
export function withColorScale(plan: Plan, results: Map<string, Row[]>, source?: ColorSource): Plan {
    const { spec } = plan;
    if (!source || !spec.color) return plan;
    const field = spec.instances[spec.color];
    const mapping = typeof source === 'function'
        ? source([...new Set(plan.bindings.map(binding => binding.taskId))].flatMap(id => (results.get(id) ?? []).map(row => colorInput(field, row))))
        : source;
    return mapping ? { ...plan, colorMapping: mapping } : plan;
}

/**
 * Every color the sheet paints. The first six are the surface, text and rules; the rest
 * color the marks. A host passes its own to make the sheet follow its theme.
 */
export interface Theme {
    paper: string; text: string; muted: string; line: string; grid: string; zero: string;
    /** Color of marks when no field is on color. */
    mark: string;
    /** Colors of the members of a discrete color field, in legend order. Reused from the start when there are more members. */
    category: string[];
    /** Stops for a continuous color field whose range stays on one side of zero, from the value nearest zero to the furthest. */
    ramp: string[];
    /** Stops for a continuous color field whose range crosses zero, from the negative end through the middle to the positive end. */
    diverging: string[];
    /** Stops for the cells of a heat map, when they differ from `ramp`. */
    heatmap?: string[];
    /** Font family of every text. The system font when absent. */
    font?: string;
    /** Dash and gap of grid lines in px. Solid when absent. The zero line is always solid. */
    gridDash?: [number, number];
    /** Width of line marks in px, where no field is on size. */
    lineWidth?: number;
    /** Width of the outline of point marks in px. */
    pointStrokeWidth?: number;
    /** Draws point marks filled, like circle marks. */
    pointFilled?: boolean;
    /** Rounds the far end of bars by this many px. */
    barRadius?: number;
}
const marks = {
    mark: '#4263eb',
    category: ['#4263eb', '#e88739', '#169b8d', '#b46bd0', '#dc6275', '#809432', '#3689ab', '#8c6a52'],
    ramp: ['#cddef2', '#1c4a96'],
    diverging: ['#e27026', '#e0e0e0', '#2b6ab2'],
};
export const lightTheme: Theme = { paper: '#ffffff', text: '#344054', muted: '#667085', line: '#d9dfe9', grid: '#eef1f6', zero: '#c2c9d6', ...marks };
export const darkTheme: Theme = { paper: '#0b0c0e', text: '#e4e7ec', muted: '#98a2b3', line: '#30353f', grid: '#1b1e25', zero: '#4b5363', ...marks };
const missing = '#c8cdd6';

interface ParsedColor { channels: [number, number, number]; transparent: boolean }
const parsed = new Map<string, ParsedColor>();
// Use Vega's CSS color parser for the same named colors the drawing backend accepts.
const parseColor: (color: string) => { r: number; g: number; b: number; opacity: number } = expressionFunction('rgb');
function readColor(color: string): ParsedColor {
    let value = parsed.get(color);
    if (!value) {
        const { r, g, b, opacity } = parseColor(color);
        // Also accept space-separated rgb() and decimal channels used by
        // worksheet themes, which this version of Vega does not parse.
        const parts = Number.isFinite(r) ? undefined : /^rgba?\(([^)]+)\)$/i.exec(color.trim())?.[1].trim().split(/[\s,/]+/);
        const numbers = parts ? parts.slice(0, 3).map(Number) : [r, g, b];
        // Legacy comma-separated and modern slash alpha can be percentages.
        const alpha = parts?.[3] ?? /\/\s*([^\s)]+)\s*\)\s*$/.exec(color)?.[1];
        value = {
            channels: numbers.length === 3 && numbers.every(Number.isFinite) ? [numbers[0], numbers[1], numbers[2]] : [200, 205, 214],
            transparent: opacity <= 0 || (alpha !== undefined && Number(alpha.replace(/%$/, '')) <= 0),
        };
        if (parsed.size > 2000) parsed.clear();
        parsed.set(color, value);
    }
    return value;
}
export function isTransparent(fill: string): boolean {
    return readColor(fill).transparent;
}
export function rgb(color: string): [number, number, number] {
    return readColor(color).channels;
}

/** An unfilled mark exposes the worksheet surface, including when a host omits a member from its palette. */
export function labelInk(fill: string, theme: Theme): string {
    const { channels: [r, g, b], transparent } = readColor(fill);
    if (transparent) return theme.text;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.55 ? '#ffffff' : '#1f2937';
}

/** The color at share t of a list of evenly spaced stops. */
function along(stops: string[], t: number): string {
    if (stops.length === 1) return stops[0];
    const at = Math.min(1, Math.max(0, t)) * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(at));
    const a = rgb(stops[i]), b = rgb(stops[i + 1]);
    return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * (at - i))).join(',')})`;
}

// Each interval between explicit domain stops takes an equal share of
// the gradient. This also places a scheme's midpoint at the requested value.
function gradientPosition({ domain, type, stops }: ColorScale, value: number): number {
    if (!stops?.length) return position(domain, value, type);
    const [low, high] = domain;
    let index = 0;
    while (index < stops.length && (low < high ? value > stops[index] : value < stops[index])) index++;
    const start = index ? stops[index - 1] : low;
    const end = index < stops.length ? stops[index] : high;
    return (index + position([start, end], value, type)) / (stops.length + 1);
}

/**
 * Color of a value on a continuous scale. A range on one side of zero runs along the ramp,
 * further from zero meaning further along it. A range that crosses zero runs along the
 * diverging stops with zero in the middle and both sides scaled by the larger magnitude.
 * Dimensions, including dates before 1970, follow the value order from low to high.
 * `cells` picks the heat map stops where the theme has them.
 */
export function continuousColor(scale: ColorScale, value: number, theme: Theme = lightTheme, cells = false): string {
    if (!Number.isFinite(value)) return missing;
    const [low, high] = scale.domain;
    if (scale.interpolate) {
        const t = low === high ? .5 : gradientPosition(scale, value);
        return Number.isFinite(t) ? scale.interpolate(t) : missing;
    }
    if (scale.diverging) {
        const reach = Math.max(Math.abs(low), Math.abs(high));
        return along(theme.diverging, .5 + value / reach / 2);
    }
    const ordered = scale.ordered || scale.field.dimension || scale.field.scale === 'time';
    const t = high === low ? (ordered ? .5 : 1) : gradientPosition(scale, value);
    // A value with no place on the scale, such as zero on a log scale, has no color either.
    if (Number.isNaN(t)) return missing;
    const reverse = low <= high && high <= 0 && !ordered;
    return along(cells && theme.heatmap?.length ? theme.heatmap : theme.ramp, reverse ? 1 - t : t);
}

// A bin is grouped and selected by the original pair. Its color scale and
// the host callback read the start of the interval, as on a binned axis.
function colorInput(field: FieldInstance, record: Row): Value {
    const raw = record[resultKey(field)];
    return field.dimension && field.scale === 'linear' && isRange(raw) ? raw[0] : raw;
}

/** A raw boolean on color has two levels. It is still invalid as a numeric coordinate. */
export function colorValue(field: FieldInstance, record: Row): number {
    const raw = colorInput(field, record);
    if (field.scale === 'time') return fieldTime(field, raw);
    return typeof raw === 'boolean' ? Number(raw) : numberValue(raw);
}

/** Fill of a record, for a categorical color field, a continuous one, or none. */
export function fillOf(field: FieldInstance | undefined, colors: Value[], scale: ColorScale | undefined, theme: Theme = lightTheme, cells = false): (record: Row) => string {
    if (!field) return () => theme.mark;
    if (scale) return record => continuousColor(scale, colorValue(field, record), theme, cells);
    const map = new Map(colors.map((c, i) => [valueKey(c), theme.category[i % theme.category.length]]));
    // An explicit domain can omit a member. It has no assigned color.
    return record => map.get(valueKey(record[field.field])) ?? (field.display === 'discrete' ? 'transparent' : missing);
}
