import { COUNT_FIELD_ID, MEA_KEY_ID, MEA_VAL_ID } from '../constants';
import type { IChart, IComputationFunction, IRow, IViewField, IVisFilter } from '../interfaces';
import { getAllFields } from '../store/storeStateLib';
import { getMeaAggKey, isNotEmpty } from '../utils';
import { projectedWorkflow, toWorkflow } from '../utils/workflow';
import { pathFields } from '../vis/spec/selection';

const virtual = new Set([MEA_KEY_ID, MEA_VAL_ID, COUNT_FIELD_ID]);
const oneOf = (fid: string, value: unknown[]): IVisFilter => ({ fid, rule: { type: 'one of', value } });

export function detailFields(chart: IChart) {
    return getAllFields(chart.encodings).filter(f => f.aggName !== 'expr' && !virtual.has(f.fid));
}

export interface DetailGroup {
    label: string;
    computation: IComputationFunction;
}

export type DetailPlan =
    | { kind: 'rows'; computation: IComputationFunction }
    | { kind: 'missing' }
    | { kind: 'groups'; load: () => Promise<DetailGroup[]> };

// A box summarises its continuous position. For two continuous axes the worksheet
// summarises Y, except when only Y is a date. Multiple branches need a pane id.
function boxObservation(rows: IViewField[], columns: IViewField[]) {
    const positions = (axis: IViewField[]) => {
        const measures = axis.filter(f => f.analyticType === 'measure');
        return measures.length ? measures : axis.slice(-1).filter(f =>
            f.semanticType === 'quantitative' || (f.semanticType === 'temporal' && (!f.computed || f.timeUnit))
        );
    };
    const x = positions(columns);
    const y = positions(rows);
    if (x.length > 1 || y.length > 1) return;
    if (x.length && y[0]?.semanticType === 'temporal' && x[0].semanticType !== 'temporal') return x[0];
    return y[0] ?? x[0];
}

/** The chart and the computation use the same projected field names, including join paths. */
export function detailPlan(chart: IChart, mark: IRow, computation: IComputationFunction): DetailPlan {
    const { config, encodings } = chart;
    const fields = detailFields(chart);
    const selected = new Map(Object.entries(mark).filter(([fid, value]) => !virtual.has(fid) && value !== undefined));
    if (isNotEmpty(mark[MEA_KEY_ID]) && isNotEmpty(mark[MEA_VAL_ID])) {
        selected.set(mark[MEA_KEY_ID], mark[MEA_VAL_ID]);
    }

    // Keep the chart's order: WHERE, row calculations, then calculated filters.
    // In particular, a mark's predicates must not change the bounds of its bins.
    const before = toWorkflow(
        encodings.filters.filter(f => !f.enableAgg), fields,
        fields.filter(f => f.analyticType === 'dimension'), fields.filter(f => f.analyticType === 'measure'),
        false, 'none', [], undefined, config.timezoneDisplayOffset
    ).filter(step => step.type !== 'view');
    const selection = Array.from(selected, ([fid, value]) => oneOf(fid, [value]));
    function rowsFor(extra: IVisFilter[] = []): IComputationFunction {
        const filters = selection.concat(extra);
        const steps = filters.length ? [...before, { type: 'filter' as const, filters }] : before;
        return query => computation({ ...query, workflow: [...steps, ...query.workflow] });
    }

    // An aggregate coordinate can split paths after aggregation, and a limit
    // can remove observations. Neither can be applied as a source row filter.
    // Auto can draw a line. Its individual points still supply a complete key.
    const aggregated = config.defaultAggregated !== false;
    const geom = config.geoms[0];
    const series = chart.layout.renderer === 'vega-lite' ? pathFields(geom === 'auto' ? 'line' : geom, encodings, aggregated) : undefined;
    const splitSeries = series && (config.limit > 0 || series.some(f =>
        (aggregated && f.analyticType === 'measure') || (!virtual.has(f.fid) && !selected.has(f.fid))
    ));
    const having = aggregated && encodings.filters.some(f => f.enableAgg && f.aggName && f.rule);
    if (!having && !splitSeries) return { kind: 'rows', computation: rowsFor() };

    // A complete group key already identifies the contributors, including the
    // single, ungrouped aggregate. Never apply HAVING to its source rows.
    const request = projectedWorkflow(chart);
    const view = request.workflow.find(step => step.type === 'view');
    const query = view?.type === 'view' ? view.query[0] : undefined;
    // A limited raw path omits its positions. A point still has every projected field.
    const groupBy = query?.op === 'aggregate' ? query.groupBy : query?.op === 'raw' && splitSeries ? query.fields : [];
    const missing = groupBy.filter(fid => !selected.has(fid));
    if (!missing.length) return { kind: 'rows', computation: rowsFor() };

    // Only Detail, Text and the summarised value may be absent. Other missing
    // coordinates (including an aggregate channel that separates boxes) are ambiguous.
    if (config.geoms[0] !== 'boxplot') return { kind: 'missing' };
    const { rows, columns, color, size, opacity, details, text } = encodings;
    const observation = boxObservation(rows, columns);
    if (!observation || observation.fid === MEA_VAL_ID) return { kind: 'missing' };
    const coordinates = [...rows, ...columns].filter(f => f !== observation).concat(color, size, opacity);
    const members = new Set([...details, ...text, observation].map(f => f.fid));
    if (coordinates.some(f => f.analyticType === 'measure' || missing.includes(f.fid)) || missing.some(fid => !members.has(fid))) {
        return { kind: 'missing' };
    }
    const measure = observation.analyticType === 'measure';
    const valueKey = measure ? getMeaAggKey(observation.fid, observation.aggName) : observation.fid;
    const temporal = !measure && observation.semanticType === 'temporal';

    async function load(): Promise<DetailGroup[]> {
        // Replay only the grouped query, with the same HAVING, ordering and global limit.
        // Without a limit the host can narrow the grouped result to this box directly.
        const keys = selection.filter(f => groupBy.includes(f.fid));
        const result = await computation(request.limit || !keys.length ? request : {
            ...request, workflow: [...request.workflow, { type: 'filter', filters: keys }],
        });
        const tuples = new Map<string, unknown[]>();
        for (const row of result) {
            if (groupBy.some(fid => row[fid] === undefined)) throw new Error('Missing key in grouped result');
            if (keys.some(({ fid }) => JSON.stringify(row[fid]) !== JSON.stringify(selected.get(fid)))) continue;
            // A hidden measure can pass HAVING even when the observation cannot enter the box.
            const value = row[valueKey];
            if (value === undefined) throw new Error('Missing observation in grouped result');
            if (value === null || !Number.isFinite(temporal ? new Date(value).getTime() : Number(value))) continue;
            const tuple = missing.map(fid => row[fid]);
            tuples.set(JSON.stringify(tuple), tuple);
        }
        if (!tuples.size) return [];
        const values = Array.from(tuples.values());
        const sets = missing.map((_, i) => new Map(values.map(tuple => [JSON.stringify(tuple[i]), tuple[i]])));
        // Independent IN predicates are exact only if the entire Cartesian product passed.
        if (sets.reduce((count, set) => count * set.size, 1) === tuples.size) {
            return [{ label: '', computation: rowsFor(missing.map((fid, i) => oneOf(fid, Array.from(sets[i].values())))) }];
        }
        const labels = [...keys.map(f => f.fid), ...missing].map(fid => {
            const field = fields.find(f => f.fid === fid);
            return (field?.dataset ? field.dataset + '.' : '') + (field?.name ?? fid);
        });
        const fixed = keys.map(({ fid }) => selected.get(fid));
        return values.map(tuple => ({
            label: [...fixed, ...tuple].map((value, i) => labels[i] + ' = ' + JSON.stringify(value)).join(' · '),
            computation: rowsFor(missing.map((fid, i) => oneOf(fid, [tuple[i]]))),
        }));
    }
    return { kind: 'groups', load };
}
