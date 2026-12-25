import { IRow } from '../interfaces';
import { parseCmpFunction } from '../utils';

const cmp = parseCmpFunction('');

type Key = number | string | null | undefined;

/** Missing values come last in both directions, so that "top 5" never starts with groups that have no value. */
function compareMulti(a: Key[], b: Key[], direction: 1 | -1): number {
    for (let i = 0; i < a.length; i++) {
        const [x, y] = [a[i], b[i]];
        if (x === null || x === undefined || y === null || y === undefined) {
            const c = Number(x === null || x === undefined) - Number(y === null || y === undefined);
            if (c !== 0) return c;
            continue;
        }
        const c = cmp(x, y);
        if (c !== 0) return direction * c;
    }
    return 0;
}

export function sortBy(data: IRow[], viewMeasures: string[], sort: 'ascending' | 'descending') {
    const sortM = sort === 'ascending' ? 1 : -1;
    return data
        .map((x) => ({
            data: x,
            value: viewMeasures.map((f) => x[f]),
        }))
        .sort((a, b) => compareMulti(a.value, b.value, sortM))
        .map((x) => x.data);
}
