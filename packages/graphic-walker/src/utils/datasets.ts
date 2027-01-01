import { COUNT_FIELD_ID, DEFAULT_DATASET, MEA_KEY_ID, MEA_VAL_ID, PAINT_FIELD_ID } from '../constants';
import type { DraggableFieldState, IChart, IComputationFunction, IDataQueryPayload, IDatasetForeign, IDatasetQuery, IExpression, IJoinPath, IViewField } from '../interfaces';
import { replaceFid } from '../lib/sql';
import { shelfFields, viewEncodingKeys } from '../models/visSpec';
import { getFieldIdentifier } from '.';

const virtual = new Set([COUNT_FIELD_ID, MEA_KEY_ID, MEA_VAL_ID, PAINT_FIELD_ID]);
const reverse = ({ fid, from, tid, to }: IJoinPath): IJoinPath => ({ fid: tid, from: to, tid: fid, to: from });

// Paths in saved charts point from the field's table towards the logical base.
// Re-rooting a query can put an edge next to its inverse. Cancel both.
export function mergePaths(paths: IJoinPath[]) {
    const result: IJoinPath[] = [];
    if (paths.length === 0) return [];
    paths.forEach((route) => {
        if (result.length) {
            const lastRoute = result[result.length - 1];
            if (route.from === lastRoute.to && route.fid === lastRoute.tid && route.to === lastRoute.from && route.tid === lastRoute.fid) {
                result.pop();
                return;
            }
        }
        result.push(route);
    });
    return result;
}
// Keep the wire aliases used by the original multi-dataset branch (#509).
const cyrb53 = (str: string, seed = 0) => {
    let h1 = 0xdeadbeef ^ seed,
        h2 = 0x41c6ce57 ^ seed;
    for (let i = 0, ch; i < str.length; i++) {
        ch = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);

    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
};

export function encodePath(path: IJoinPath[]) {
    return cyrb53(path.map((p) => `${p.from}_${p.fid}_${p.to}_${p.tid}`).join('_')).toString(36);
}



const metadata = (e: DraggableFieldState) => [...(e.dimensions ?? []), ...(e.measures ?? [])];

export function fieldPath(chart: IChart, field: IViewField): IJoinPath[] | undefined {
    if (field.joinPath || !field.dataset) return field.joinPath;
    const fields = metadata(chart.encodings);
    const base = chart.config.baseDataset ?? fields.find((f) => f.dataset)?.dataset;
    if (!base || base === field.dataset) return [];
    const edges: IJoinPath[] = [];
    for (const { dataset, fid, foreign } of fields) {
        if (dataset && foreign) {
            const edge = { from: dataset, fid, to: foreign.dataset, tid: foreign.fid };
            edges.push(edge, reverse(edge));
        }
    }
    const visited = new Set([field.dataset]);
    const queue = [{ from: field.dataset, path: [] as IJoinPath[] }];
    for (const { from, path } of queue) {
        for (const edge of edges) {
            if (edge.from !== from || visited.has(edge.to)) continue;
            const next = [...path, edge];
            if (edge.to === base) return next;
            visited.add(edge.to);
            queue.push({ from: edge.to, path: next });
        }
    }
}

function qualifyExpression(exp: IExpression, fields: IViewField[], qualify: (fid: string) => string): IExpression {
    return {
        ...exp,
        as: qualify(exp.as),
        params: exp.params.map((p) => {
            if (p.type === 'field') return { ...p, value: qualify(p.value) };
            if (p.type === 'expression') return { ...p, value: qualifyExpression(p.value, fields, qualify) };
            if (p.type === 'sql') return { ...p, value: replaceFid(p.value, fields.map((f) => ({ ...f, fid: qualify(f.fid) }))) };
            return p;
        }),
    };
}

export interface DatasetPlan {
    chart: IChart;
    datasets: string[];
    join?: IDatasetForeign[];
    error?: string;
}

/** Project only the query/render copy. Undo, export and editing retain the original field ids. */
export function planDatasets(chart: IChart): DatasetPlan {
    const { encodings: e, config } = chart;
    const fields = metadata(e);
    const geom = config.geoms?.[0] ?? 'auto';
    const keys = viewEncodingKeys(geom, chart.layout);
    const view = keys.flatMap((k) => shelfFields(geom, k, e[k]));
    const active = [...view.filter((f) => f.analyticType === 'dimension'), ...view.filter((f) => f.analyticType === 'measure'), ...(e.filters ?? [])];
    const folds = config.folds?.map((id) => fields.find((f) => getFieldIdentifier(f) === id) ?? fields.find((f) => f.fid === id));
    if (active.some((f) => f.fid === MEA_VAL_ID)) active.push(...(folds ?? []).filter((f): f is IViewField => !!f));
    const sources = active.filter((f) => !virtual.has(f.fid));
    const fallback = config.baseDataset ?? fields.find((f) => f.dataset)?.dataset;
    const datasetOf = (f: IViewField) => f.dataset ?? fallback;
    if (!fallback && !sources.some((f) => f.dataset)) return { chart, datasets: [] };

    const endpoints = sources.map((f) => ({ dataset: datasetOf(f) ?? DEFAULT_DATASET, path: fieldPath(chart, f) ?? [] }));
    if (!endpoints.length) return { chart, datasets: [fallback ?? DEFAULT_DATASET] };
    // The legacy protocol chooses its anchor deterministically, independent of shelf order.
    const key = (x: typeof endpoints[number]) => JSON.stringify([x.dataset, x.path]);
    const anchor = endpoints.reduce((a, b) => key(a) < key(b) ? a : b);
    const back = anchor.path.slice().reverse().map(reverse);
    const route = (path: IJoinPath[]) => mergePaths(path.concat(back));
    const datasets = new Set([anchor.dataset]);
    const joins = new Map<string, IDatasetForeign>();
    const paths = new Map<string, Map<string, IJoinPath[]>>();
    for (const { dataset, path } of endpoints) {
        const actual = route(path);
        let current: string | undefined = dataset;
        for (let i = 0; i < actual.length; i++) {
            const node = actual[i];
            if (node.from !== current) {
                current = undefined;
                break;
            }
            current = node.to;
            const as = encodePath(actual.slice(i));
            datasets.add(node.from);
            datasets.add(node.to);
            joins.set(as, {
                type: 'inner',
                keys: [
                    { dataset: node.from, field: node.fid, as },
                    { dataset: node.to, field: node.tid, as: encodePath(actual.slice(i + 1)) },
                ],
            });
        }
        if (current !== anchor.dataset) {
            return { chart, datasets: [], error: `No join path from ${dataset} to ${anchor.dataset}. Link the datasets before querying.` };
        }
        const variants = paths.get(dataset) ?? new Map<string, IJoinPath[]>();
        variants.set(encodePath(actual), actual);
        paths.set(dataset, variants);
    }
    const project = <T extends IViewField>(f: T, path = route(fieldPath(chart, f) ?? [])): T => {
        if (virtual.has(f.fid) || !joins.size) return f;
        const qualify = (fid: string) => `${encodePath(path)}.${fid}`;
        const originalFid = f.originalFid ?? f.fid;
        const expression = f.expression && qualifyExpression(f.expression, fields.filter((x) => datasetOf(x) === datasetOf(f)), qualify);
        return { ...f, originalFid, fid: qualify(originalFid), ...(expression && { expression }) };
    };
    const projectedFolds = folds?.map((f, i) => f ? project(f).fid : config.folds![i]);
    const changedFolds = projectedFolds?.some((fid, i) => fid !== config.folds![i]);
    const nextConfig = changedFolds ? { ...config, folds: projectedFolds } : config;
    if (!joins.size && paths.size === 1 && !fields.some((f) => f.dataset && f.dataset !== anchor.dataset)) {
        return { chart: changedFolds ? { ...chart, config: nextConfig } : chart, datasets: [...datasets] };
    }
    const projectMeta = (field: IViewField) => virtual.has(field.fid) ? [field] :
        Array.from(paths.get(datasetOf(field) ?? DEFAULT_DATASET)?.values() ?? [], (path) => project(field, path));
    const encodings = { ...e, dimensions: (e.dimensions ?? []).flatMap(projectMeta), measures: (e.measures ?? []).flatMap(projectMeta),
        filters: (e.filters ?? []).map((f) => project(f)) };
    for (const k of keys) encodings[k] = (e[k] ?? []).map((f) => project(f));

    // A join must extend the relation produced by the previous step.
    const seen = new Set<string>();
    const join: IDatasetForeign[] = [];
    while (joins.size) {
        const edge = [...joins.values()].find((j) => !seen.size || j.keys.some((k) => seen.has(k.as)));
        if (!edge) throw new Error('Invalid dataset join path');
        joins.delete(edge.keys[0].as);
        join.push(seen.has(edge.keys[1].as) ? { ...edge, keys: edge.keys.slice().reverse() } : edge);
        edge.keys.forEach((k) => seen.add(k.as));
    }
    return { chart: { ...chart, config: nextConfig, encodings }, datasets: [...datasets], join };
}

export function datasetQuery(plan: DatasetPlan, payload: IDataQueryPayload): IDatasetQuery {
    if (plan.error) throw new Error(plan.error);
    return {
        ...payload,
        datasets: plan.datasets.length ? plan.datasets : [DEFAULT_DATASET],
        workflow: plan.join?.length ? [{ type: 'join', foreigns: plan.join }, ...payload.workflow] : payload.workflow,
    };
}

export function datasetComputation(plan: DatasetPlan, computation: IComputationFunction): IComputationFunction {
    if (!plan.datasets.length && !plan.error) return computation;
    return async (payload) => computation(datasetQuery(plan, payload));
}
