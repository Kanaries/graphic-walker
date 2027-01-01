import { timeValue } from '@kanaries/worksheet-renderer';
import { COUNT_FIELD_ID, MEA_KEY_ID, MEA_VAL_ID } from '../constants';
import type { IChart, IComputationFunction, IRow, IViewField, IVisFilter } from '../interfaces';
import { getAllFields, getViewEncodingFields, type MarkSource } from '../store/storeStateLib';
import { _unstable_encodeRuleValue, getMeaAggKey, isNotEmpty } from '../utils';
import { projectedWorkflow, toWorkflow } from '../utils/workflow';
import { pathFields } from '../vis/spec/selection';

const virtual = new Set([MEA_KEY_ID, MEA_VAL_ID, COUNT_FIELD_ID]);
// Keep verification linear in the number of drawn keys, even on a wide, sparse path.
const maxExtraCountGroups = 256;
const maxExactCountChecks = 4;
const oneOf = (fid: string, value: unknown[]): IVisFilter => ({ fid, rule: { type: 'one of', value } });

// Both client engines group absent properties with explicit nulls. Recover
// every contributor to that group without changing raw member filters.
const groupMembers = (fid: string, values: unknown[]) => oneOf(fid,
    values.some(value => value == null) ? [...values.filter(value => value != null), null, undefined] : values
);

// Match bins by value, preserving distinct NaN, infinities, bigint and string
// coordinates. JSON alone collapses non-finite numbers to null and rejects bigint.
function memberKey(value: unknown) {
    const member = _unstable_encodeRuleValue(value ?? null);
    return JSON.stringify([typeof member, String(member)]);
}

function memberLabel(value: unknown) {
    return typeof value === 'bigint' || (typeof value === 'number' && !Number.isFinite(value)) ? String(value) : JSON.stringify(value);
}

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
    | { kind: 'groups'; path?: boolean; load: () => Promise<DetailGroup[]> };

// The classic renderer does not supply the drawing task or the aggregate coordinates.
// Only resolve a box if the shelves and selected dimensions identify its members.
function classicBox(chart: IChart, missing: string[]): MarkSource['box'] {
    const { rows, columns, color, size, opacity, details, text } = chart.encodings;
    const positions = (axis: IViewField[]) => {
        const measures = axis.filter(f => f.analyticType === 'measure');
        return measures.length ? measures : axis.slice(-1).filter(f =>
            f.semanticType === 'quantitative' || (f.semanticType === 'temporal' && (!f.computed || f.timeUnit))
        );
    };
    const x = positions(columns);
    const y = positions(rows);
    if (x.length > 1 || y.length > 1) return;
    const observation = x.length && y[0]?.semanticType === 'temporal' && x[0].semanticType !== 'temporal' ? x[0] : y[0] ?? x[0];
    if (!observation || observation.fid === MEA_VAL_ID) return;
    const coordinates = [...rows, ...columns].filter(f => f !== observation).concat(color, size, opacity);
    const members = new Set([...details, ...text, observation].map(f => f.fid));
    if (coordinates.some(f => f.analyticType === 'measure') || missing.some(fid => !members.has(fid))) return;
    const measure = observation.analyticType === 'measure';
    return {
        valueKey: measure ? getMeaAggKey(observation.fid, observation.aggName) : observation.fid,
        temporal: !measure && observation.semanticType === 'temporal',
        dimensions: coordinates.map(f => f.fid),
        aggregates: [],
    };
}

/** The chart and the computation use the same projected field names, including join paths. */
export function detailPlan(chart: IChart, mark: IRow, computation: IComputationFunction, source?: MarkSource | 'expired'): DetailPlan {
    if (source === 'expired') return { kind: 'missing' };
    const path = source?.path;
    const { config, encodings } = chart;
    const fields = detailFields(chart);
    // A worksheet tuple explicitly carries its group keys, including a
    // selected sparse outlier. Absent predicates still mean the whole box.
    const pane = source?.request.workflow.find(step => step.type === 'view');
    const drawn = pane?.type === 'view' ? pane.query[0] : undefined;
    const grouped = new Set(!source?.markType && drawn?.op === 'aggregate' ? drawn.groupBy : []);
    // Worksheet series predicates are raw keys, even when a projected property is absent.
    // A Vega path instead supplies complete pre-transform keys in its members.
    const worksheet = chart.layout.renderer !== 'vega-lite';
    const projected = worksheet && drawn?.op === 'raw' ? new Set(drawn.fields) : undefined;
    const selected = new Map(Object.entries(path && !worksheet ? {} : mark).filter(([fid, value]) =>
        !virtual.has(fid) && (value !== undefined || grouped.has(fid) || projected?.has(fid))));
    const foldName = mark[MEA_KEY_ID];
    const foldValue = mark[MEA_VAL_ID];
    const rawVega = chart.layout.renderer === 'vega-lite' && config.defaultAggregated === false;
    if (!path && rawVega && Object.prototype.hasOwnProperty.call(mark, MEA_VAL_ID)) {
        // fold2 writes the display name, even when it is another column's ID.
        // Match only active raw sources, using the same projected IDs as the chart.
        const active = new Set(config.folds);
        const matches = getAllFields(encodings).filter(f => active.has(f.fid) && f.aggName !== 'expr' && f.name === foldName);
        if (!isNotEmpty(foldName) || foldValue === undefined || matches.length !== 1 || virtual.has(matches[0].fid)) return { kind: 'missing' };
        const fid = matches[0].fid;
        if (selected.has(fid) && !Object.is(selected.get(fid), foldValue)) return { kind: 'missing' };
        selected.set(fid, foldValue);
    } else if (!path && isNotEmpty(foldName) && isNotEmpty(foldValue)) {
        selected.set(foldName, foldValue);
    }

    // Keep the chart's order: WHERE, row calculations, then calculated filters.
    // In particular, a mark's predicates must not change the bounds of its bins.
    const before = toWorkflow(
        encodings.filters.filter(f => !f.enableAgg), fields,
        fields.filter(f => f.analyticType === 'dimension'), fields.filter(f => f.analyticType === 'measure'),
        false, 'none', [], undefined, config.timezoneDisplayOffset
    ).filter(step => step.type !== 'view');
    const selection = Array.from(selected, ([fid, value]) => grouped.has(fid) ? groupMembers(fid, [value]) : oneOf(fid, [value]));
    function rowsFor(extra: IVisFilter[] = []): IComputationFunction {
        const filters = selection.concat(extra);
        const steps = filters.length ? [...before, { type: 'filter' as const, filters }] : before;
        return query => computation({ ...query, workflow: [...steps, ...query.workflow] });
    }

    // An aggregate coordinate can split paths after aggregation, and a limit
    // can remove observations. Neither can be applied as a source row filter.
    // An Auto tick or point is an individual observation, even with a limit.
    const aggregated = config.defaultAggregated !== false;
    const geom = config.geoms[0];
    const series = worksheet ? undefined : pathFields(source?.markType ?? geom, encodings, aggregated);
    const splitSeries = series && (config.limit > 0 || series.some(f =>
        (aggregated && f.analyticType === 'measure') || (!virtual.has(f.fid) && !selected.has(f.fid))
    ));
    const having = aggregated && encodings.filters.some(f => f.enableAgg && f.aggName && f.rule);
    // Replacing the chart invalidates the private pane request. Missing group keys
    // on a folded box can no longer be resolved from the public dimension filters.
    const expiredFold = config.geoms[0] === 'boxplot' && !source?.box && chart.layout.renderer !== 'vega-lite'
        && !!config.folds?.length && getViewEncodingFields(encodings, 'boxplot').some(f => f.fid === MEA_VAL_ID);
    const splitBox = aggregated && geom === 'boxplot' && (source?.box
        ? source.box.aggregates.length > 0 || !!source.box.folded || !!source.request.limit
        : expiredFold || [...encodings.color, ...encodings.size, ...encodings.opacity].some(f => f.analyticType === 'measure'));
    if (!path && !having && !splitBox && !splitSeries) return { kind: 'rows', computation: rowsFor() };

    // The worksheet may drop a channel, reinterpret an expression or rank by a parent.
    // Reuse the request that drew this pane, including the worksheet's own measure aliases.
    const request = source?.request ?? projectedWorkflow(chart);
    const view = request.workflow.find(step => step.type === 'view');
    const query = view?.type === 'view' ? view.query[0] : undefined;
    // A limited raw path omits its positions. A point still has every projected field.
    const raw = query?.op === 'raw';
    const groupBy = query?.op === 'aggregate' ? query.groupBy : raw && (path || splitSeries) ? query.fields.filter(fid => !virtual.has(fid)) : [];
    if (raw && (path || splitSeries) && !groupBy.length) return { kind: 'missing' };
    // Worksheet strokes carry their plotted members when limits or aggregate
    // filters can remove groups. Vertices retain their own predicates.
    if (path && (!path.length || (worksheet ? !request.limit && !having : !series) || (!raw && query?.op !== 'aggregate'))) return { kind: 'missing' };
    const missing = groupBy.filter(fid => !selected.has(fid));
    if (!missing.length) return { kind: 'rows', computation: rowsFor() };

    if (path) {
        // Only the rendered groups survived HAVING, the global sort and limit,
        // and the path split. No second chart query is needed to identify them.
        if (path.some(row => missing.some(fid => !Object.prototype.hasOwnProperty.call(row, fid)))) return { kind: 'missing' };
        return {
            kind: 'groups',
            path: true,
            load: () => {
                const tuples = new Map<string, unknown[]>();
                const counts = raw ? new Map<string, number>() : undefined;
                for (const row of path) {
                    const tuple = missing.map(fid => row[fid] ?? null);
                    const key = JSON.stringify(tuple.map(memberKey));
                    tuples.set(key, tuple);
                    if (counts) counts.set(key, (counts.get(key) ?? 0) + 1);
                }
                return tables(tuples, new Map(), [], counts);
            },
        };
    }

    if (config.geoms[0] !== 'boxplot' || expiredFold) return { kind: 'missing' };
    const box = source ? source.box : classicBox(chart, missing);
    if (!box || box.folded?.length === 0 || box.dimensions.some(fid => !selected.has(fid)) || box.aggregates.some(f => f.value === undefined)) {
        return { kind: 'missing' };
    }
    const { temporal, timeOffset, aggregates } = box;
    const sources = box.folded ?? [box];
    // Aggregate coordinates distinguish boxes in the grouped result only. They are
    // neither source fields nor part of the selection sent to external consumers.
    const dimensions = Array.from(selected).filter(([fid]) => groupBy.includes(fid));
    const coordinates = new Map(dimensions);
    for (const { key, value } of aggregates) coordinates.set(key, value);

    async function load(): Promise<DetailGroup[]> {
        // Replay only the grouped query, with the same HAVING, ordering and global limit.
        // Only restrict by grouping fields at the host. Comparing a computed
        // average or a null with IN on the server can discard a matching box.
        const keys = [...coordinates.keys()];
        const filters = keys.filter(fid => groupBy.includes(fid) && coordinates.get(fid) != null)
            .map(fid => oneOf(fid, [coordinates.get(fid)]));
        const result = await computation(request.limit || !filters.length ? request : {
            ...request, workflow: [...request.workflow, { type: 'filter', filters }],
        });
        const tuples = new Map<string, unknown[]>();
        let wholeBox = !!box?.folded && !having && !request.limit && sources.every(source => !source.aggregates.length);
        for (const row of result) {
            if (groupBy.some(fid => !Object.prototype.hasOwnProperty.call(row, fid))
                || sources.some(s => s.aggregates.some(({ key }) => row[key] === undefined))) {
                throw new Error('Missing key in grouped result');
            }
            if (dimensions.some(([fid, value]) => memberKey(row[fid]) !== memberKey(value))) continue;
            // Match all coordinates and the observation on the same source. A wide
            // row can contribute several folded values but identifies one group.
            if (!sources.some(({ valueKey, aggregates }) => {
                if (aggregates.some(({ key, value }) => memberKey(row[key]) !== memberKey(value))) return false;
                const value = row[valueKey];
                if (value === undefined && !groupBy.includes(valueKey)) throw new Error('Missing observation in grouped result');
                if (value == null) return false;
                if (!temporal) return Number.isFinite(Number(value));
                // Vega accepts dates normalized by the browser. Worksheet
                // checks the calendar and applies the observation's offset.
                // Either way the source filter keeps the original typed key.
                if (!source && typeof value === 'string') return Number.isFinite(Date.parse(value));
                return Number.isFinite(timeValue(value, timeOffset));
            })) {
                wholeBox = false;
                continue;
            }
            const tuple = missing.map(fid => row[fid] ?? null);
            tuples.set(JSON.stringify(tuple.map(memberKey)), tuple);
        }
        if (!tuples.size) return [];
        // If every group at these coordinates contributed to the folded
        // observation, the source rows already match the public predicates.
        // Avoid splitting one table into a picker for every sparse detail pair.
        if (wholeBox) return [{ label: '', computation: rowsFor() }];
        return tables(tuples, coordinates, aggregates);
    }
    async function tables(
        tuples: Map<string, unknown[]>, coordinates: Map<string, unknown>,
        aggregates: NonNullable<MarkSource['box']>['aggregates'], counts?: Map<string, number>
    ): Promise<DetailGroup[]> {
        const values = Array.from(tuples.values());
        const sets = missing.map((_, i) => new Map(values.map(tuple => [memberKey(tuple[i]), tuple[i]])));
        const filters = missing.map((fid, i) => groupMembers(fid, Array.from(sets[i].values())));
        const exactFilters = (tuple: unknown[]) => missing.map((fid, i) => groupMembers(fid, [tuple[i]]));
        // Independent IN predicates also admit cross-combinations. Saturate the product
        // above the plotted cardinality so it never becomes an unbounded host limit.
        const maxGroups = tuples.size + maxExtraCountGroups + 1;
        const product = sets.reduce((total, set) => Math.min(maxGroups, total * set.size), 1);
        if (counts) {
            // A limit can split identical raw projections. Verify multiplicities
            // with bounded counts before requesting any rows.
            let count = 'count';
            while (missing.includes(count)) count += '_';
            const check = (where: IVisFilter[], limit: number) => rowsFor(where)({
                workflow: [{ type: 'view', query: [{ op: 'aggregate', groupBy: missing, measures: [{ field: '*', agg: 'count', asFieldKey: count }] }] }],
                limit,
            });
            const keyOf = (row: IRow) => missing.every(fid => Object.prototype.hasOwnProperty.call(row, fid))
                ? JSON.stringify(missing.map(fid => memberKey(row[fid]))) : undefined;
            const totals = await check(filters, Math.min(product + 1, maxGroups));
            if (totals.length > product) return [];
            for (const row of totals) {
                const key = keyOf(row);
                if (!key) return [];
                if (!tuples.has(key)) continue;
                if (counts.get(key) !== Number(row[count])) return [];
                counts.delete(key);
            }
            // Only a capped scan can omit a plotted key. Check a few remaining keys
            // individually, never retrying a mismatched or duplicate count.
            if (counts.size && (totals.length !== maxGroups || counts.size > maxExactCountChecks)) return [];
            for (const [key, expected] of counts) {
                const exact = await check(exactFilters(tuples.get(key)!), 2);
                if (exact.length !== 1 || keyOf(exact[0]) !== key || Number(exact[0][count]) !== expected) return [];
            }
        }
        // Independent IN predicates are exact only if the entire Cartesian product passed.
        if (product === tuples.size) {
            return [{ label: '', computation: rowsFor(filters) }];
        }
        const labels = [...coordinates.keys(), ...missing].map(fid => {
            const aggregate = aggregates.find(f => f.key === fid);
            if (aggregate) return aggregate.label;
            const field = fields.find(f => f.fid === fid);
            return (field?.dataset ? field.dataset + '.' : '') + (field?.name ?? fid);
        });
        const fixed = Array.from(coordinates.values());
        return values.map(tuple => ({
            label: [...fixed, ...tuple].map((value, i) => labels[i] + ' = ' + memberLabel(value ?? null)).join(' · '),
            computation: rowsFor(exactFilters(tuple)),
        }));
    }
    return { kind: 'groups', load };
}
