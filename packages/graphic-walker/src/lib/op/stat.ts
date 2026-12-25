import { isNotEmpty } from '../../utils';

/**
 * Aggregators over the cells of one group. A nullish cell is a missing value: it is skipped, and a group without any
 * value has no result (null). Only `count` counts rows, and `distinctCount` sees "missing" as a value of its own.
 */
type Cells = readonly (number | null | undefined)[];

/** Digits held as text are added, not joined. */
export const toOperand = (cell: any) => (typeof cell === 'string' ? Number(cell) : cell);

/** The numbers to calculate with. Always a copy, so that callers may sort it. */
const present = (cells: Cells): number[] => cells.filter(isNotEmpty).map(toOperand);

export function sum(cells: Cells): number | null {
    const nums = present(cells);
    return nums.length === 0 ? null : nums.reduce((a, b) => a + b, 0);
}

export function mean(cells: Cells): number | null {
    const nums = present(cells);
    return nums.length === 0 ? null : nums.reduce((a, b) => a + b, 0) / nums.length;
}

export function median(cells: Cells): number | null {
    const sorted = present(cells).sort((a, b) => a - b);
    if (sorted.length === 0) return null;
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[mid] + sorted[mid - 1]) / 2 : sorted[mid];
}

export function variance(cells: Cells): number | null {
    const nums = present(cells);
    const m = mean(nums);
    return m === null ? null : mean(nums.map((x) => (x - m) ** 2));
}

export function stdev(cells: Cells): number | null {
    const v = variance(cells);
    return v === null ? null : Math.sqrt(v);
}

/**
 * The extreme of the cells that are numbers, or that can be read as one. Text such as "N/A" next to numbers is no extreme;
 * a column of nothing but text, like days written as 2024-01-31, is compared as text.
 */
export interface IExtreme {
    /** The best number so far, and the cell it came from. */
    number: number | null;
    cell: unknown;
    text: string | null;
}

export const newExtreme = (): IExtreme => ({ number: null, cell: null, text: null });

export const extremeOf = ({ number, cell, text }: IExtreme) => (number === null ? text : cell) as number | null;

/** Takes in one more cell. Cells have to be fed in the order of the rows. */
export function extendExtreme(extreme: IExtreme, cell: unknown, isMax: boolean) {
    if (cell === null || cell === undefined) return;
    const isBetter = (a: number | string, b: number | string) => (isMax ? a > b : a < b);
    const number = typeof cell === 'number' ? cell : cell === '' ? NaN : Number(cell);
    if (!Number.isNaN(number)) {
        if (extreme.number === null || isBetter(number, extreme.number)) {
            extreme.number = number;
            extreme.cell = typeof cell === 'string' ? number : cell;
        }
    } else if (typeof cell === 'string' && (extreme.text === null || isBetter(cell, extreme.text))) {
        extreme.text = cell;
    }
}

function pick(cells: Cells, isMax: boolean): number | null {
    const extreme = newExtreme();
    for (const cell of cells) extendExtreme(extreme, cell, isMax);
    return extremeOf(extreme);
}

export function max(cells: Cells): number | null {
    return pick(cells, true);
}

export function min(cells: Cells): number | null {
    return pick(cells, false);
}

export function count(nums: any[]): number {
    return nums.length;
}

export function countTruly(nums: any[]): number {
    return nums.filter(isNotEmpty).length;
}

export function distinctCount(datas: any[]) {
    return new Set(datas).size;
}
