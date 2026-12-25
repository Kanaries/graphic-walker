import { isNotEmpty } from '../../utils';
import { median } from '../../lib/op/stat';
import { chunkLength, IS_NULL, valueAt } from './column';
import { KeyIndex } from './queryGroup';
import { grown, numbersOf, ownValues, type IVector } from './queryVector';

/**
 * Running state of an aggregate, one slot per group. Values must be fed in row order: every result is meant to be the very number,
 * down to the last bit, that the array functions in `lib/op/stat` compute from all values of a group.
 */
export interface IState {
    /** `groups` has the group of each row of `values`; all are below `groupCount`. */
    add(groups: Uint32Array, values: IVector, groupCount: number): void;
    get(group: number): any;
}

/** Text and other odd values are added with the plain operator, which may turn a sum into text. */
export class SumState implements IState {
    private sums = new Float64Array(0);
    private boxed: any[] | null = null;

    add(groups: Uint32Array, values: IVector, groupCount: number) {
        const numbers = this.boxed ? null : numbersOf(values);
        if (numbers) {
            const sums = (this.sums = grown(this.sums, groupCount));
            for (let i = 0; i < groups.length; i++) sums[groups[i]] += numbers.values[i];
            return;
        }
        const sums = (this.boxed ??= Array.from(this.sums));
        while (sums.length < groupCount) sums.push(0);
        for (let i = 0; i < groups.length; i++) sums[groups[i]] += valueAt(values, i);
    }

    get(group: number): any {
        return this.boxed ? this.boxed[group] : this.sums[group];
    }
}

/** Largest or smallest value. An extreme that is `null` counts as 0 in comparisons but stays `null` in the result. */
export class ExtremeState implements IState {
    private best = new Float64Array(0);
    private isNull = new Uint8Array(0);
    private size = 0;
    private boxed: any[] | null = null;

    constructor(private readonly isMax: boolean) {}

    add(groups: Uint32Array, values: IVector, groupCount: number) {
        const numbers = this.boxed ? null : numbersOf(values);
        if (numbers) this.addNumbers(groups, numbers.values, numbers.nulls, groupCount);
        else this.addAny(groups, values, groupCount);
    }

    private get start() {
        return this.isMax ? -Infinity : Infinity;
    }

    private addNumbers(groups: Uint32Array, values: Float64Array, nulls: Uint8Array | undefined, groupCount: number) {
        this.best = grown(this.best, groupCount);
        this.isNull = grown(this.isNull, groupCount);
        this.best.fill(this.start, this.size, groupCount);
        this.size = groupCount;
        const { best, isNull, isMax } = this;
        for (let i = 0; i < groups.length; i++) {
            const group = groups[i];
            const value = values[i];
            if (isMax ? value > best[group] : value < best[group]) {
                best[group] = value;
                isNull[group] = nulls ? nulls[i] : 0;
            }
        }
    }

    private addAny(groups: Uint32Array, values: IVector, groupCount: number) {
        const best = (this.boxed ??= Array.from({ length: this.size }, (_, group) => this.get(group)));
        while (best.length < groupCount) best.push(this.start);
        for (let i = 0; i < groups.length; i++) {
            const value = valueAt(values, i);
            if (this.isMax ? value > best[groups[i]] : value < best[groups[i]]) best[groups[i]] = value;
        }
    }

    get(group: number): any {
        if (this.boxed) return this.boxed[group];
        return this.isNull[group] ? null : this.best[group];
    }
}

/** Counts what is neither `null` nor `undefined`. */
export class FilledState implements IState {
    private counts = new Float64Array(0);

    add(groups: Uint32Array, values: IVector, groupCount: number) {
        const counts = (this.counts = grown(this.counts, groupCount));
        for (let i = 0; i < groups.length; i++) {
            if (isNotEmpty(valueAt(values, i))) counts[groups[i]]++;
        }
    }

    get(group: number): number {
        return this.counts[group];
    }
}

/** Distinct pairs of a group and a number other than NaN, in one hash table for all groups. */
class PairSet {
    private values = new Float64Array(64);
    /** Group + 1, or 0 where the table has room. */
    private groups = new Uint32Array(64);
    private size = 0;
    private readonly bits = new Uint32Array(2);
    private readonly number = new Float64Array(this.bits.buffer);

    add(group: number, value: number): boolean {
        const slot = this.find(group + 1, value);
        if (this.groups[slot] !== 0) return false;
        this.groups[slot] = group + 1;
        this.values[slot] = value;
        if (++this.size > this.groups.length * 0.7) this.enlarge();
        return true;
    }

    private find(group: number, value: number): number {
        const { groups, values } = this;
        const mask = groups.length - 1;
        // Adding 0 turns -0 into 0, which are one value here.
        this.number[0] = value + 0;
        let hash = Math.imul(this.bits[0] ^ Math.imul(this.bits[1], 0x9e3779b1) ^ Math.imul(group, 0x85ebca6b), 0xc2b2ae35);
        hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
        let slot = (hash ^ (hash >>> 13)) & mask;
        while (groups[slot] !== 0 && (groups[slot] !== group || values[slot] !== value)) slot = (slot + 1) & mask;
        return slot;
    }

    private enlarge() {
        const { groups, values } = this;
        this.groups = new Uint32Array(groups.length * 2);
        this.values = new Float64Array(values.length * 2);
        for (let i = 0; i < groups.length; i++) {
            if (groups[i] === 0) continue;
            const slot = this.find(groups[i], values[i]);
            this.groups[slot] = groups[i];
            this.values[slot] = values[i];
        }
    }
}

const SEEN_NULL = 1;
const SEEN_UNDEFINED = 2;
const SEEN_NAN = 4;

/** Distinct values as a Set tells them apart. Objects differ unless they are the same object. */
export class DistinctState implements IState {
    private counts = new Float64Array(0);
    private seen = new Uint8Array(0);
    private readonly numbers = new PairSet();
    private readonly others = new PairSet();
    private readonly otherIds = new KeyIndex<any>();

    add(groups: Uint32Array, values: IVector, groupCount: number) {
        this.counts = grown(this.counts, groupCount);
        this.seen = grown(this.seen, groupCount);
        if (values.kind === 'dict') this.addDict(groups, values.dict, values.codes, values.fresh);
        else for (let i = 0; i < groups.length; i++) this.addValue(groups[i], valueAt(values, i), values.fresh);
    }

    private addDict(groups: Uint32Array, dict: any[], codes: Uint8Array | Uint16Array, fresh?: boolean) {
        const groupCount = this.counts.length;
        const done = !fresh && groupCount * dict.length <= 2 ** 18 ? new Uint8Array(groupCount * dict.length) : null;
        for (let i = 0; i < groups.length; i++) {
            const pair = groups[i] * dict.length + codes[i];
            if (done?.[pair]) continue;
            if (done) done[pair] = 1;
            this.addValue(groups[i], dict[codes[i]], fresh);
        }
    }

    private addValue(group: number, value: any, fresh?: boolean) {
        if (typeof value === 'number') {
            if (Number.isNaN(value)) this.addMark(group, SEEN_NAN);
            else if (this.numbers.add(group, value)) this.counts[group]++;
        } else if (value === null || value === undefined) {
            this.addMark(group, value === null ? SEEN_NULL : SEEN_UNDEFINED);
        } else if (fresh && typeof value === 'object') {
            this.counts[group]++;
        } else if (this.others.add(group, this.otherIds.get(value) ?? this.otherIds.add(value))) {
            this.counts[group]++;
        }
    }

    private addMark(group: number, mark: number) {
        if (this.seen[group] & mark) return;
        this.seen[group] |= mark;
        this.counts[group]++;
    }

    get(group: number): number {
        return this.counts[group];
    }
}

/** Sum of squared distances from the mean of the group. Needs the means, so it takes a second pass. */
export class SquaresState implements IState {
    private sums = new Float64Array(0);
    private means: Float64Array | null = null;

    constructor(private readonly meanOf: (group: number) => number) {}

    add(groups: Uint32Array, values: IVector, groupCount: number) {
        this.sums = grown(this.sums, groupCount);
        this.means ??= Float64Array.from({ length: groupCount }, (_, group) => this.meanOf(group));
        const numbers = numbersOf(values)?.values ?? Float64Array.from(ownValues(values), (value) => +value);
        const { sums, means } = this;
        for (let i = 0; i < groups.length; i++) sums[groups[i]] += (numbers[i] - means[groups[i]]) ** 2;
    }

    get(group: number): number {
        return this.sums[group];
    }
}

/** Lays the values out group by group. Needs the size of each group, so it takes a second pass. */
export class MedianState implements IState {
    private values: Float64Array | null = null;
    private nulls: Uint8Array | null = null;
    private boxed: any[] | null = null;
    /** Groups with a value for which sorting numbers and sorting any values may differ: NaN, `undefined`, -0. */
    private odd = new Uint8Array(0);
    private starts = new Float64Array(0);
    private next = new Float64Array(0);

    constructor(private readonly rowsOf: (group: number) => number) {}

    private layOut(groupCount: number): number {
        this.odd = new Uint8Array(groupCount);
        this.starts = new Float64Array(groupCount + 1);
        for (let group = 0; group < groupCount; group++) this.starts[group + 1] = this.starts[group] + this.rowsOf(group);
        this.next = this.starts.slice();
        return this.starts[groupCount];
    }

    add(groups: Uint32Array, vector: IVector, groupCount: number) {
        this.values ??= new Float64Array(this.layOut(groupCount));
        const numbers = this.boxed ? null : numbersOf(vector);
        if (numbers) this.addNumbers(groups, this.values, numbers.values, numbers.nulls);
        else this.addAny(groups, this.values, vector);
    }

    private addNumbers(groups: Uint32Array, to: Float64Array, values: Float64Array, nulls?: Uint8Array) {
        const { next, odd } = this;
        const marks = nulls && (this.nulls ??= new Uint8Array(to.length));
        for (let i = 0; i < groups.length; i++) {
            const group = groups[i];
            const at = next[group]++;
            const value = values[i];
            to[at] = value;
            if (value !== value || (value === 0 && 1 / value < 0)) odd[group] = 1;
            if (marks) marks[at] = nulls[i];
        }
    }

    private addAny(groups: Uint32Array, values: Float64Array, vector: IVector) {
        this.boxed ??= Array.from(values, (value, i) => this.unmark(value, this.nulls?.[i]));
        for (let i = 0; i < groups.length; i++) this.boxed[this.next[groups[i]]++] = valueAt(vector, i);
    }

    private unmark(value: number, mark?: number): number | null | undefined {
        return !mark ? value : mark === IS_NULL ? null : undefined;
    }

    get(group: number): any {
        const from = this.starts[group];
        const to = this.starts[group + 1];
        if (this.boxed) return median(this.boxed.slice(from, to));
        const plain = this.odd[group] ? undefined : this.plainMedian(from, to);
        if (plain !== undefined) return plain;
        return median(Array.from(this.values!.subarray(from, to), (value, i) => this.unmark(value, this.nulls?.[from + i])) as number[]);
    }

    /** Undefined if the middle is a zero that may stand for `null`. */
    private plainMedian(from: number, to: number): number | undefined {
        const sorted = this.values!.slice(from, to).sort();
        const middle = sorted.length >> 1;
        if (sorted.length % 2 === 0) return (sorted[middle] + sorted[middle - 1]) / 2;
        return this.nulls && sorted[middle] === 0 ? undefined : sorted[middle];
    }
}
