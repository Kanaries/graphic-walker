import { compareValue, isBin, valueKey } from './keys';
import { fieldTime } from './time';
import { position as scaled } from './warp';
import type { FieldInstance, PaneMark, PolarScaleOptions, Row, TimeUnit, Value } from './types';

export type AnglePosition = (record: Row) => Pick<PaneMark, 'start' | 'end'>;
export const positionedAngle = (field?: FieldInstance) => field?.display === 'discrete' || field?.scale === 'time' || field?.scale === 'bin';

// Nominal angles follow lexical order (including numeric-looking strings).
export function compareAngle(a: Value, b: Value) {
    if (a == null || b == null) return Number(a != null) - Number(b != null);
    if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
    return compareValue(a, b);
}

// Stacks and their color legend use the same order, including dates
// stored as strings and nominal values containing digits.
export function polarOrder(field: FieldInstance, a: Value, b: Value) {
    return field.scale === 'time' ? fieldTime(field, a) - fieldTime(field, b) || compareValue(a, b) : compareAngle(a, b);
}

// A drilled date is the start of a period in display time. Advance calendar
// months and years instead of assuming equally long months or ignoring leap days.
function periodEnd(start: number, unit: TimeUnit) {
    const date = new Date(start);
    switch (unit) {
        case 'year': case 'iso_year': return date.setUTCFullYear(date.getUTCFullYear() + 1);
        case 'quarter': case 'month': return date.setUTCMonth(date.getUTCMonth() + (unit === 'quarter' ? 3 : 1));
        case 'week': case 'iso_week': return start + 7 * 86_400_000;
        case 'day': return start + 86_400_000;
        case 'hour': return start + 3_600_000;
        case 'minute': return start + 60_000;
        case 'second': return start + 1000;
    }
}

// A log scale cannot reach zero. Keep one decade of the bin touching
// zero on the chosen side, including when a bin straddles the origin.
export function logBin(bin: readonly [number, number], options?: PolarScaleOptions): readonly [number, number] {
    const [a, b] = bin;
    if (a > 0 || b < 0) return bin;
    if (b === 0 || (a < 0 && options?.max !== undefined && options.max <= 0)) return [a, a / 10];
    return [b / 10, b];
}

/** A manual log bound must stay on the selected side of zero. */
export function polarBound(fixed: number | undefined, extent: number, options?: PolarScaleOptions) {
    if (fixed === undefined || (options?.type === 'log' && (fixed === 0 || (fixed < 0) !== (extent < 0)))) return extent;
    return fixed;
}

/** Angles and radii share the same categorical bands and calendar or bin intervals. */
export function angleDomain(field: FieldInstance, options?: PolarScaleOptions) {
    const bins = field.scale === 'bin';
    const log = bins && options?.type === 'log';
    const members = !bins && field.scale !== 'time' ? new Map<string, Value>() : undefined;
    let low = Infinity, high = -Infinity;
    let touchesZero = false, lastEnd = -Infinity;
    const position = (v: number) => high === low ? .5 : scaled([low, high], v, options?.type);
    return {
        add(record: Row) {
            const value = record[field.field];
            if (members) {
                members.set(valueKey(value), value);
                return;
            }
            // Bins follow Vega's lower-bound extent. A log scale reaching
            // zero needs a finite replacement and room for the edge bin.
            if (log && isBin(value)) {
                const [a, b] = logBin(value, options);
                low = Math.min(low, a);
                high = Math.max(high, a);
                lastEnd = Math.max(lastEnd, b);
                touchesZero ||= value[0] <= 0 && value[1] >= 0;
                return;
            }
            const at = bins ? (isBin(value) ? value[0] : NaN) : fieldTime(field, value);
            if (Number.isFinite(at)) {
                low = Math.min(low, at);
                const end = field.timeUnit ? periodEnd(at, field.timeUnit) : at;
                high = Math.max(high, Number.isFinite(end) ? end : at);
            }
        },
        resolve(): AnglePosition {
            if (members) {
                const slots = new Map([...members.values()].sort(compareAngle).map((value, i) => [valueKey(value), i]));
                return record => {
                    const i = slots.get(valueKey(record[field.field]))!;
                    return { start: i / slots.size, end: (i + 1) / slots.size };
                };
            }
            low = polarBound(options?.min, low, options);
            high = polarBound(options?.max, touchesZero ? lastEnd : high, options);
            return record => {
                const value = record[field.field];
                if (bins) {
                    if (!isBin(value)) return { start: NaN, end: NaN };
                    const [a, b] = log ? logBin(value, options) : value;
                    return low === high ? { start: 0, end: 1 } : { start: position(a), end: position(b) };
                }
                const at = fieldTime(field, value);
                if (field.timeUnit && Number.isFinite(at)) {
                    return { start: position(at), end: position(periodEnd(at, field.timeUnit)) };
                }
                return Number.isFinite(at) ? { start: 0, end: position(at) } : { start: NaN, end: NaN };
            };
        },
    };
}
