import type { IDatasetForeign, IRow } from '../interfaces';

function qualify(row: IRow, alias: string): IRow {
    return Object.fromEntries(Object.entries(row).map(([key, value]) => [`${alias}.${key}`, value]));
}

/** Execute the ordered inner joins emitted by planDatasets, preserving duplicate matches. */
export function join(datasets: Record<string, IRow[]>, foreigns: IDatasetForeign[]): IRow[] {
    const rows = (id: string) => {
        if (!Object.prototype.hasOwnProperty.call(datasets, id)) throw new Error(`Unknown dataset: ${id}`);
        return datasets[id];
    };
    let result: IRow[] | undefined;
    for (const { type, keys } of foreigns) {
        if (type !== 'inner' || keys.length !== 2) throw new Error('Expected a pair of inner join keys');
        const [left, right] = keys;
        result ??= rows(left.dataset).map((row) => qualify(row, left.as));
        const index = new Map<unknown, IRow[]>();
        for (const row of rows(right.dataset)) {
            const value = row[right.field];
            if (value == null) continue;
            const matches = index.get(value) ?? [];
            matches.push(qualify(row, right.as));
            index.set(value, matches);
        }
        const key = `${left.as}.${left.field}`;
        result = result.flatMap((row) => (index.get(row[key]) ?? []).map((match) => ({ ...row, ...match })));
    }
    if (!result) throw new Error('Missing join keys');
    return result;
}
