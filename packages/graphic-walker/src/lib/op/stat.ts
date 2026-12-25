import { isNotEmpty } from '../../utils';

/**
 * Aggregators over the cells of one group. A nullish cell is a missing value: it is skipped, and a group without any
 * value has no result (null). Only `count` counts rows, and `distinctCount` sees "missing" as a value of its own.
 */
type Cells = readonly (number | null | undefined)[];

/** The numbers to calculate with. Always a copy, so that callers may sort it; digits held as text are added, not joined. */
const present = (cells: Cells): number[] => cells.filter(isNotEmpty).map((x) => (typeof x === 'string' ? Number(x) : x));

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

function pick(cells: Cells, better: (a: number, b: number) => boolean): number | null {
    let ans: number | null = null;
    for (const n of cells) {
        // NaN compares to nothing, so it would stay if it came first
        if (n === null || n === undefined || Number.isNaN(n)) continue;
        if (ans === null || better(n, ans)) ans = n;
    }
    return ans;
}

export function max(cells: Cells): number | null {
    return pick(cells, (a, b) => a > b);
}

export function min(cells: Cells): number | null {
    return pick(cells, (a, b) => a < b);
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
