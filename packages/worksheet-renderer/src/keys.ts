import type { PathPart, Plan, Value } from './types';

function isRecord(value: object): boolean {
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}
export function isStructured(value: unknown): boolean {
    return value !== null && typeof value === 'object' && (Array.isArray(value) ? !isRange(value) : isRecord(value));
}

export function looksStructured(value: unknown): value is string {
    return typeof value === 'string' && ((value.startsWith('[') && value.endsWith(']')) || (value.startsWith('{') && value.endsWith('}')));
}

/** Match the host's object property order. Quote strings, including keys, so that
 * a BigInt, date or nested member can never be confused with its spelling. */
function structuredText(value: unknown, parents = new Set<object>()): string {
    if (typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'bigint') return `${value}n`;
    if (value == null || typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (value instanceof Date) return `Date(${value.getTime()})`;
    if (typeof value !== 'object' || (!Array.isArray(value) && !isRecord(value))) {
        throw new Error('Worksheet dimension values must be scalars, arrays or plain objects.');
    }
    if (parents.has(value)) throw new Error('Worksheet dimension values cannot be cyclic.');
    parents.add(value);
    const text = Array.isArray(value)
        ? `[${Array.from(value, item => structuredText(item, parents)).join(',')}]`
        : `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}:${structuredText(item, parents)}`).join(',')}}`;
    parents.delete(value);
    return text;
}

/** Standalone worksheets can filter on the same typed members they draw. */
export function planQueryKey(plan: Plan): string {
    const queries = plan.tasks.map(t => [t.payload, t.fold]);
    return plan.spec.filters?.length ? structuredText(queries) : JSON.stringify(queries);
}

export function typed(value: Value): [string, string | number | boolean | null] {
    if (value === null) return ['null', null];
    if (value === undefined) return ['undefined', null];
    // A custom computation may return integer aggregates as BigInt. Keep
    // distinct polar groups distinct even beyond the safe integer range.
    if (typeof value === 'bigint') return ['bigint', String(value)];
    if (typeof value === 'number' && !Number.isFinite(value)) return ['number', String(value)];
    if (value instanceof Date) return ['time', value.getTime()];
    if (isRange(value)) return ['range', value.join('|')];
    if (typeof value === 'object') return [Array.isArray(value) ? 'array' : 'object', structuredText(value)];
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw new Error('Unsupported worksheet dimension value.');
    return [typeof value, value];
}
export const valueKey = (value: Value) => JSON.stringify(typed(value));
/** Host domains fix the first slots. Append unlisted observations once per
 * typed value, even for independently decoded bins and dates. */
export function orderedMembers(domain: Value[], observed: Map<string, Value>): Value[] {
    const result = new Map(domain.map(value => [valueKey(value), value]));
    for (const [key, value] of observed) if (!result.has(key)) result.set(key, value);
    return [...result.values()];
}
export const pathKey = (axis: 'row' | 'column', path: PathPart[]) => JSON.stringify([axis, path.map(p => [p.instanceId, typed(p.value)])]);
// Without a sheet's formats to go by, as in an error message.
const rangeNumber = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
/** A bin, as binned fields return it: the lower and upper bound of the member. */
export function isRange(value: unknown): value is readonly number[] {
    return Array.isArray(value) && value.length > 0 && value.every(v => typeof v === 'number');
}
/** Only a pair of ordered finite bounds defines an interval on a numeric axis. */
export function isBin(value: unknown): value is readonly [number, number] {
    return Array.isArray(value) && value.length === 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]) && value[0] <= value[1];
}
export function displayValue(value: unknown): string {
    if (value == null) return '(null)';
    if (isRange(value)) return value.map(v => rangeNumber.format(v)).join(' – ');
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? '(invalid date)' : value.toISOString().replace(/T00:00:00\.000Z$/, '');
    // A custom computation can supply its own text (e.g. Decimal). Only grouping keys require a supported structure.
    if (!isStructured(value)) return String(value);
    try { return structuredText(value); } catch { return String(value); }
}
export function compareValue(a: Value, b: Value): number {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (typeof a === 'bigint' && typeof b === 'bigint') return a < b ? -1 : a > b ? 1 : 0;
    if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
    if (isRange(a) && isRange(b)) return a[0] - b[0] || (a[1] ?? 0) - (b[1] ?? 0);
    return displayValue(a).localeCompare(displayValue(b), undefined, { numeric: true }) || valueKey(a).localeCompare(valueKey(b));
}

/** Vega compares nominal strings lexically, including embedded digits. */
export function compareCategory(a: Value, b: Value): number {
    if (a == null || b == null) return Number(a != null) - Number(b != null);
    if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
    return compareValue(a, b);
}
