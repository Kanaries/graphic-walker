import { IRow } from '../interfaces';
import { parseCmpFunction } from '../utils';

const cmp = parseCmpFunction('');

export type ISortDirection = 1 | -1;

/** `null`, `undefined` and NaN have no place among other values. */
export const isMissing = (value: any) => value === null || value === undefined || Number.isNaN(value);

/** Numbers by value, anything else by its text. Missing values are all equal and come last in both directions. */
export function compareValues(a: any, b: any, direction: ISortDirection): number {
    if (isMissing(a) || isMissing(b)) return Number(isMissing(a)) - Number(isMissing(b));
    if (typeof a === 'number' && typeof b === 'number') return a < b ? -direction : a > b ? direction : 0;
    return direction * cmp(a, b);
}

/** Compares the sort keys of two rows, first key first. */
export function compareMulti(a: readonly any[], b: readonly any[], direction: ISortDirection): number {
    for (let i = 0; i < a.length; i++) {
        const c = compareValues(a[i], b[i], direction);
        if (c !== 0) return c;
    }
    return 0;
}

export function sortBy(data: IRow[], viewMeasures: string[], sort: 'ascending' | 'descending') {
    const direction = sort === 'ascending' ? 1 : -1;
    return data
        .map((x) => ({
            data: x,
            value: viewMeasures.map((f) => x[f]),
        }))
        .sort((a, b) => compareMulti(a.value, b.value, direction))
        .map((x) => x.data);
}
