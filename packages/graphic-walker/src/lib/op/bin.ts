import { IBinQuery, IRow } from '../../interfaces';

export function getBins(values: readonly (number | null | undefined)[], binSize: number): ([number, number] | null)[] {
    let min = Infinity;
    let max = -Infinity;
    for (const value of values) {
        if (value == null) continue;
        if (value < min) min = value;
        if (value > max) max = value;
    }
    const step = (max - min) / binSize;
    return values.map((value) => {
        if (value == null) return null;
        let index = Math.floor((value - min) / step);
        if (index === binSize) index = binSize - 1;
        if (Number.isNaN(index)) index = 0;
        return [Number(index * step + min), Number((index + 1) * step + min)];
    });
}

export function bin(dataSource: IRow[], query: IBinQuery): IRow[] {
    const { binBy, newBinCol, binSize } = query;
    const bins = getBins(dataSource.map((row) => row[binBy]), binSize);
    return dataSource.map((row, index) => ({ ...row, [newBinCol]: bins[index] }));
}
