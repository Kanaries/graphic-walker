import { IRow } from '../../interfaces';
import { getMeaAggKey } from '../../utils';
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
    if (typeof value === 'object') return `o${JSON.stringify(value, (_, x) => (typeof x === 'bigint' ? `${x}n` : x))}`;
    return `v${value}`;
}

/** The lengths keep the keys apart, whatever they contain. */
function groupKeyOfRow(row: IRow, groupBy: string[]): string {
    let key = '';
    for (const field of groupBy) {
        const part = groupKeyOf(row[field]);
        key += `${part.length}:${part}`;
    }
    return key;
}

export function aggregate(data: IRow[], query: IAggQuery): IRow[] {
    const { groupBy, measures } = query;
    const ans: Map<string, IRow> = new Map();
    const groups: Map<string, IRow[]> = new Map();
    const [onlyKey] = groupBy;
    const keyOf = groupBy.length === 1 ? (row: IRow) => groupKeyOf(row[onlyKey]) : (row: IRow) => groupKeyOfRow(row, groupBy);
    for (let row of data) {
        const gk = keyOf(row);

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
                const newDate = newOffsetDate(mea.offset);
                const values: (number | null)[] = subGroup
                    .map((r) => r[mea.field])
                    .map((x) => {
                        if (mea.format !== undefined) {
                            // a missing or unreadable date has no time
                            const time = newDate(x as string | null)?.getTime();
                            return time === undefined || Number.isNaN(time) ? null : time;
                        }
                        return x;
                    });
                const aggregator = aggregatorMap[mea.agg] ?? sum;
                aggRow[aggMeaKey] = aggregator(values);
            }
        }
        ans.set(gk, aggRow);
    }
    return Array.from(ans.values());
}

