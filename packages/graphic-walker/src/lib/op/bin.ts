import { IRow } from '../../interfaces';
import { IBinQuery } from '../../interfaces';

/**
 * Equal-width bins `[lower, upper]` over the values that are present. A missing value is in no bin.
 */
export function binValues(cells: readonly any[], binSize: number): ([number, number] | null)[] {
    const nums = cells.map((cell) => {
        const n = cell === null || cell === undefined || cell === '' ? NaN : Number(cell);
        return Number.isNaN(n) ? null : n;
    });
    let min = Infinity;
    let max = -Infinity;
    for (const n of nums) {
        if (n === null) continue;
        if (n > max) max = n;
        if (n < min) min = n;
    }
    const step = (max - min) / binSize;
    return nums.map((n) => {
        if (n === null) return null;
        let index = Math.floor((n - min) / step);
        if (index === binSize) index = binSize - 1;
        // all values are equal: the step is 0
        if (Number.isNaN(index)) index = 0;
        return [index * step + min, (index + 1) * step + min];
    });
}

export function bin(dataSource: IRow[], query: IBinQuery): IRow[] {
    const { binBy, newBinCol, binSize } = query;
    const bins = binValues(
        dataSource.map((r) => r[binBy]),
        binSize
    );
    return dataSource.map((r, i) => ({ ...r, [newBinCol]: bins[i] }));
}
