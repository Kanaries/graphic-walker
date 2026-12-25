import { IBinQuery, IRow } from '../../interfaces';

export interface IBinRange {
    min: number;
    max: number;
}

export const newBinRange = (): IBinRange => ({ min: Infinity, max: -Infinity });

/** Widens a range to hold more values. Values can be fed in parts, as long as they keep the order of the rows. */
export function extendBinRange(range: IBinRange, values: ArrayLike<number>): IBinRange {
    let { min, max } = range;
    for (let i = 0; i < values.length; i++) {
        const value = values[i];
        if (value > max) max = value;
        if (value < min) min = value;
    }
    range.min = min;
    range.max = max;
    return range;
}

const stepOf = ({ min, max }: IBinRange, binSize: number) => (max - min) / binSize;

/** The number of the bin a value falls in. Values with the same number share an interval. */
export function viewBinIndex(value: number, range: IBinRange, binSize: number): number {
    const index = Math.floor((value - range.min) / stepOf(range, binSize));
    return index === binSize ? binSize - 1 : index;
}

export function viewBinInterval(index: number, range: IBinRange, binSize: number): [number, number] {
    const step = stepOf(range, binSize);
    return [index * step + range.min, (index + 1) * step + range.min];
}

/** Unlike the bin of a view query, the bin of a transform puts what it cannot place, such as NaN or a constant column, in the first bin. */
export function transformBinIndex(value: number, range: IBinRange, binSize: number): number {
    const index = viewBinIndex(value, range, binSize);
    return Number.isNaN(index) ? 0 : index;
}

export function transformBinInterval(index: number, range: IBinRange, binSize: number): [number, number] {
    const [from, to] = viewBinInterval(index, range, binSize);
    return [Number(from), Number(to)];
}

export function bin(dataSource: IRow[], query: IBinQuery): IRow[] {
    const { binBy, newBinCol, binSize } = query;
    const range = extendBinRange(
        newBinRange(),
        dataSource.map((r) => r[binBy])
    );
    return dataSource.map((r) => ({
        ...r,
        [newBinCol]: viewBinInterval(viewBinIndex(r[binBy], range, binSize), range, binSize),
    }));
}
