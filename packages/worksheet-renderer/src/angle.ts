import { compareValue, isBin, valueKey } from './keys';
import { fieldTime } from './time';
import type { FieldInstance, PaneMark, Row, Value } from './types';

export type AnglePosition = (record: Row) => Pick<PaneMark, 'start' | 'end'>;
export const positionedAngle = (field?: FieldInstance) => field?.display === 'discrete' || field?.scale === 'time' || field?.scale === 'bin';

// Nominal angles follow lexical order (including numeric-looking strings).
export function compareAngle(a: Value, b: Value) {
    if (a == null || b == null) return Number(a != null) - Number(b != null);
    if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
    return compareValue(a, b);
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
                high = Math.max(high, at);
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
                if (bins) return isBin(value) ? { start: position(value[0]), end: position(value[1]) } : { start: NaN, end: NaN };
                const at = fieldTime(field, value);
                return Number.isFinite(at) ? { start: 0, end: position(at) } : { start: NaN, end: NaN };
            };
        },
    };
}
