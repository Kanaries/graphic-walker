import { rankingValue } from './time';
import { resultKey, type Aggregate, type MeasureFold, type QueryTask, type Row } from './types';

/**
 * The worksheet groups and exports by the virtual name and value. The host
 * groups by the original dimensions and returns columns for the source measures.
 * Run filters, sorting and the limit on that wide table before expanding it.
 */
export function planFold(task: QueryTask, fold: MeasureFold, ranking: boolean) {
    const view = task.payload.workflow.find(step => step.type === 'view');
    const query = view?.type === 'view' ? view.query[0] : undefined;
    if (!query) return;
    const values = task.measures.filter(m => m.field === fold.value);
    const rawValue = task.groupBy.includes(fold.value);
    const hasName = task.groupBy.includes(fold.key);
    if (!hasName && !rawValue && !values.length) return;
    if (!fold.fields.length) throw new Error('Choose at least one measure to fold.');
    const dimensions = task.groupBy.filter(field => field !== fold.key && field !== fold.value);
    const outputs = [...values.map(resultKey), ...(rawValue ? [fold.value] : [])];
    const measures = query.op === 'aggregate' ? query.measures.filter(m => m.field !== fold.value) : [];
    const reserved = new Set([...dimensions, ...measures.map(m => m.asFieldKey), ...fold.fields.map(f => f.field)]);
    let ordinal = 0;
    const sources = fold.fields.map(({ field, label, aggregate }) => {
        const aliases = new Map<Aggregate, string>();
        // Two uses of Measure Values can have independent aggregations. Reuse
        // a column only when the source field and aggregate both match.
        const keys = outputs.map((_, i) => {
            const agg = aggregate ?? values[i]?.aggregate;
            if (!agg || query.op === 'raw') {
                if (!dimensions.includes(field)) dimensions.push(field);
                return field;
            }
            const alias = aliases.get(agg);
            if (alias) return alias;
            let key = '__ws_fold_' + ordinal++;
            while (reserved.has(key)) key += '_';
            reserved.add(key);
            aliases.set(agg, key);
            measures.push({ field, agg, asFieldKey: key });
            return key;
        });
        return { label, keys };
    });
    if (query.op === 'raw') query.fields = dimensions;
    else { query.groupBy = dimensions; query.measures = measures; }
    for (const step of task.payload.workflow) if (step.type === 'sort') {
        step.by = step.by.flatMap(key => {
            const i = outputs.indexOf(key);
            return i < 0 ? [key] : sources.map(s => s.keys[i]);
        });
    }
    task.fold = { key: fold.key, values: outputs, sources, rankTotal: ranking && !hasName };
}

// Preserve exact integer totals across the safe-integer boundary. A fractional
// series still needs floating-point addition, even alongside a bigint.
function addRank(a: number | bigint, b: number | bigint): number | bigint {
    const sum = Number(a) + Number(b);
    if (typeof a === 'number' && typeof b === 'number' && Number.isSafeInteger(sum)) return sum;
    const integer = (n: number | bigint) => typeof n === 'bigint' || Number.isSafeInteger(n);
    return integer(a) && integer(b) ? BigInt(a) + BigInt(b) : sum;
}

export function applyFold(task: QueryTask, rows: Row[]): Row[] {
    const { sources, values, key, rankTotal } = task.fold!;
    const keep = [...task.groupBy, ...task.measures.map(resultKey)].filter(k => k !== key && !values.includes(k));
    const result: Row[] = [];
    for (const row of rows) {
        const base = Object.fromEntries(keep.map(k => [k, row[k]]));
        if (rankTotal) {
            // A member on another shelf ranks by the sum of its non-missing series.
            for (const [i, output] of values.entries()) {
                let total: number | bigint | null = null;
                for (const source of sources) {
                    const value = rankingValue(row[source.keys[i]]);
                    if (value === undefined) continue;
                    total = total === null ? value : addRank(total, value);
                }
                base[output] = total;
            }
            result.push(base);
            continue;
        }
        for (const source of sources) {
            const record = { ...base, [key]: source.label };
            for (const [i, output] of values.entries()) record[output] = row[source.keys[i]];
            result.push(record);
        }
    }
    return result;
}
