import { resultKey, type MeasureFold, type QueryTask, type Row } from './types';

/**
 * The worksheet groups and exports by the virtual name and value. The host
 * groups by the original dimensions and returns one column per source measure.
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
    const reserved = new Set([...dimensions, ...measures.map(m => m.asFieldKey)]);
    const sources = fold.fields.map(({ field, label, aggregate }, index) => {
        const agg = aggregate ?? values[0]?.aggregate;
        if (!agg || query.op === 'raw') {
            if (!dimensions.includes(field)) dimensions.push(field);
            return { label, key: field };
        }
        let key = '__ws_fold_' + index;
        while (reserved.has(key)) key += '_';
        reserved.add(key);
        measures.push({ field, agg, asFieldKey: key });
        return { label, key };
    });
    if (query.op === 'raw') query.fields = dimensions;
    else { query.groupBy = dimensions; query.measures = measures; }
    for (const step of task.payload.workflow) if (step.type === 'sort') {
        step.by = step.by.flatMap(key => outputs.includes(key) ? sources.map(s => s.key) : [key]);
    }
    task.fold = { key: fold.key, values: outputs, sources, rankTotal: ranking && !hasName };
}

export function applyFold(task: QueryTask, rows: Row[]): Row[] {
    const { sources, values, key, rankTotal } = task.fold!;
    const keep = [...task.groupBy, ...task.measures.map(resultKey)].filter(k => k !== key && !values.includes(k));
    const result: Row[] = [];
    for (const row of rows) {
        const base = Object.fromEntries(keep.map(k => [k, row[k]]));
        if (rankTotal) {
            // A member on another shelf ranks by the sum of all of its series.
            const total = sources.reduce((sum, s) => sum + (Number(row[s.key]) || 0), 0);
            result.push({ ...base, ...Object.fromEntries(values.map(k => [k, total])) });
            continue;
        }
        for (const source of sources) {
            const record = { ...base, [key]: source.label };
            for (const k of values) record[k] = row[source.key];
            result.push(record);
        }
    }
    return result;
}
