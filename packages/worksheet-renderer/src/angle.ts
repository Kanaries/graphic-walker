import { compareValue, isBin, valueKey } from './keys';
import { fieldTime } from './time';
import type { FieldInstance, PaneMark, Row, TimeUnit, Value } from './types';

export type AnglePosition = (record: Row) => Pick<PaneMark, 'start' | 'end'>;
export const positionedAngle = (field?: FieldInstance) => field?.display === 'discrete' || field?.scale === 'time' || field?.scale === 'bin';

// Nominal angles follow lexical order (including numeric-looking strings).
export function compareAngle(a: Value, b: Value) {
    if (a == null || b == null) return Number(a != null) - Number(b != null);
    if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
    return compareValue(a, b);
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

/** Build the angle scale alongside the other channels. Records with the same
 * category or date overlap, so they must retain the query's drawing order. */
export function angleDomain(field: FieldInstance) {
    const bins = field.scale === 'bin';
    const members = !bins && field.scale !== 'time' ? new Map<string, Value>() : undefined;
    let low = Infinity, high = -Infinity;
    const position = (v: number) => high === low ? .5 : (v - low) / (high - low);
    return {
        add(record: Row) {
            const value = record[field.field];
            if (members) {
                members.set(valueKey(value), value);
                return;
            }
            // The domain of a binned angle is the extent of its lower bounds.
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
            return record => {
                const value = record[field.field];
                if (bins) {
                    if (!isBin(value)) return { start: NaN, end: NaN };
                    return low === high ? { start: 0, end: 1 } : { start: position(value[0]), end: position(value[1]) };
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
