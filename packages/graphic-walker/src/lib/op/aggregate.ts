import { IRow } from '../../interfaces';
import { getMeaAggKey, stringifyMember } from '../../utils';
import { IAggQuery } from '../../interfaces';
import { sum, mean, median, stdev, variance, max, min, count, distinctCount } from './stat';
import { expr } from '../sql';
import { newOffsetDate } from './offset';

const aggregatorMap = {
    sum,
    mean,
    median,
    stdev,
    variance,
    max,
    min,
    count,
    distinctCount,
};

/** Rows belong to one group when this is equal: missing values are alike, but differ from an empty text. */
function groupKeyOf(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'bigint') return `b${value}`;
    if (typeof value === 'object') return `o${stringifyMember(value)}`;
    return `v${value}`;
}

/** Rows whose group-by values give the same key belong to one group. The lengths keep the keys apart, whatever they contain. */
export function getGroupKey(values: readonly any[]): string {
    if (values.length === 1) return groupKeyOf(values[0]);
    let key = '';
    for (const value of values) {
        const part = groupKeyOf(value);
        key += `${part.length}:${part}`;
    }
    return key;
}

/** Dates as numbers. A missing or unreadable date has no time. */
export function toTimes(values: readonly any[], offset?: number): (number | null)[] {
    const toDate = newOffsetDate(offset);
    return values.map((value) => {
        const time = toDate(value as string | null)?.getTime();
        return time === undefined || Number.isNaN(time) ? null : time;
    });
}

export function aggregate(data: IRow[], query: IAggQuery): IRow[] {
    const { groupBy, measures } = query;
    const ans: Map<string, IRow> = new Map();
    const groups: Map<string, IRow[]> = new Map();
    for (let row of data) {
        const gk = getGroupKey(groupBy.map((k) => row[k]));

        if (!groups.has(gk)) {
            groups.set(gk, []);
        }
        groups.get(gk)?.push(row);
    }
    for (let [gk, subGroup] of groups) {
        if (subGroup.length === 0) {
            continue;
        }
        let aggRow: IRow = {};
        for (let k of groupBy) {
            aggRow[k] = subGroup[0][k];
        }
        for (let mea of measures) {
            const aggMeaKey = mea.asFieldKey || getMeaAggKey(mea.field, mea.agg);
            if (aggRow[aggMeaKey] === undefined) {
                aggRow[aggMeaKey] = 0;
            }
            if (mea.agg === 'expr') {
                const result = expr(mea.field, subGroup);
                if (result instanceof Array) {
                    throw new Error(`except aggergated result, but got array; calc ${mea.field}`)
                }
                aggRow[aggMeaKey] = result;
            } else {
                const cells = subGroup.map((r) => r[mea.field]);
                const values: (number | null)[] = mea.format === undefined ? cells : toTimes(cells, mea.offset);
                const aggregator = aggregatorMap[mea.agg] ?? sum;
                aggRow[aggMeaKey] = aggregator(values);
            }
        }
        ans.set(gk, aggRow);
    }
    return Array.from(ans.values());
}

