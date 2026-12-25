import { IBinQuery, IRow } from '../../interfaces';

export interface IBinRange {
    min: number;
    max: number;
}

export const newBinRange = (): IBinRange => ({ min: Infinity, max: -Infinity });

/** The number to bin, or NaN for a missing value and for text that is no number. */
const toNumber = (cell: any): number => (typeof cell === 'number' ? cell : cell === null || cell === undefined || cell === '' ? NaN : Number(cell));

/** Widens a range to hold more values. Missing values leave it as it is. Values can be fed in parts. */
export function extendBinRange(range: IBinRange, cells: ArrayLike<any>): IBinRange {
    let { min, max } = range;
    for (let i = 0; i < cells.length; i++) {
        const value = toNumber(cells[i]);
        if (value > max) max = value;
        if (value < min) min = value;
    }
    range.min = min;
    range.max = max;
    return range;
}

const stepOf = ({ min, max }: IBinRange, binSize: number) => (max - min) / binSize;

/** The number of the bin a value falls in, or null for a missing value, which is in no bin. Values with the same number share an interval. */
export function binIndex(cell: any, range: IBinRange, binSize: number): number | null {
    const value = toNumber(cell);
    if (Number.isNaN(value)) return null;
    const index = Math.floor((value - range.min) / stepOf(range, binSize));
    if (index === binSize) return binSize - 1;
    // All values are equal: the step is 0.
    return Number.isNaN(index) ? 0 : index;
}

/** Bounds `[lower, upper]` of a bin. */
export function binInterval(index: number, range: IBinRange, binSize: number): [number, number] {
    const step = stepOf(range, binSize);
    return [index * step + range.min, (index + 1) * step + range.min];
}

/** Equal-width bins over the values that are present. */
export function binValues(cells: readonly any[], binSize: number): ([number, number] | null)[] {
    const range = extendBinRange(newBinRange(), cells);
    return cells.map((cell) => {
        const index = binIndex(cell, range, binSize);
        return index === null ? null : binInterval(index, range, binSize);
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
