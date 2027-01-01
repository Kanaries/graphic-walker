import { applyFold, planFold } from './fold';
import { resultKey, type AxisBranch, type AxisExpr, type Binding, type Computation, type FieldInstance, type Plan, type QueryTask, type Ranking, type Row, type WorksheetSpec } from './types';

/** An unsupported chart configuration the host can explain in its own language.
 * Other errors (including computation failures) keep their original text. */
export class WorksheetValidationError extends Error {
    constructor(readonly code: string, message: string) { super(message); }
}

function expand(expr: AxisExpr): string[][] {
    if (expr.kind === 'empty') return [[]];
    if (expr.kind === 'field') return [[expr.instanceId]];
    if (!expr.items.length) throw new Error(`${expr.kind} must contain at least one expression.`);
    if (expr.kind === 'concat') {
        const branches = expr.items.flatMap(expand);
        if (branches.length > 256) throw new WorksheetValidationError('concat_limit', 'V0 supports at most 256 axis branches. Reduce concatenated alternatives.');
        return branches;
    }
    return expr.items.reduce<string[][]>((left, item) => {
        const right = expand(item);
        if (left.length * right.length > 256) throw new WorksheetValidationError('cross_limit', 'V0 supports at most 256 axis branches. Reduce crossed alternatives.');
        return left.flatMap(a => right.map(b => [...a, ...b]));
    }, [[]]);
}

export function compileAxis(expr: AxisExpr, instances: WorksheetSpec['instances'], axis: string): AxisBranch[] {
    return expand(expr).map((ids, order) => {
        if (new Set(ids).size !== ids.length) throw new Error('An axis branch cannot contain the same field instance twice.');
        const fields = ids.map(id => {
            const f = instances[id];
            if (!f || f.id !== id) throw new Error(`Unknown or inconsistent field instance: ${id}`);
            if (f.aggregate && f.display === 'discrete') throw new Error('Discrete aggregated fields are not supported in V0.');
            return f;
        });
        const position = fields[fields.length - 1];
        const facets = fields.slice(0, -1);
        if (facets.some(f => f.display !== 'discrete' || f.aggregate)) {
            throw new Error('Continuous fields must terminate an axis branch. Use concat for multiple measures.');
        }
        return { id: `${axis}:${JSON.stringify(ids)}:${order}`, facets, position, order };
    });
}

/** The original branch positions survive faceting, sorting and single-view image exports. */
export function viewSpec(spec: WorksheetSpec, row: AxisBranch, column: AxisBranch): WorksheetSpec {
    const view = spec.views?.[row.order]?.[column.order];
    if (!view) return spec;
    const scales = view.sizeRange ? { ...spec.scales, size: { ...spec.scales?.size, range: view.sizeRange } } : spec.scales;
    const { tooltipOnly } = view;
    const shape = spec.shape && tooltipOnly?.includes(spec.shape) ? undefined : spec.shape;
    const detail = tooltipOnly ? spec.detail?.filter(id => !tooltipOnly.includes(id)) : spec.detail;
    const tooltip = tooltipOnly ? [...(spec.tooltip ?? []), ...tooltipOnly] : spec.tooltip;
    return { ...spec, views: undefined, mark: view.mark, detail, tooltip, shape, scales };
}

export function branchFields(branch: AxisBranch): FieldInstance[] {
    return branch.position ? [...branch.facets, branch.position] : branch.facets;
}

// A bin is a grouping field. Its numeric edges locate a bar, never supply its length.
const isScalarAxis = (field?: FieldInstance) => field?.display === 'continuous' && field.scale !== 'bin';
const isRawNumber = (field?: FieldInstance) => isScalarAxis(field) && field?.scale !== 'time' && !field?.aggregate;

// Areas can span a scalar axis, or a pair of continuous bin axes.
export function hasAreaExtent(x?: FieldInstance, y?: FieldInstance) {
    return isScalarAxis(x) || isScalarAxis(y) || (x?.display === 'continuous' && y?.display === 'continuous');
}

export function isRawNumericBar(mark: WorksheetSpec['mark'], x?: FieldInstance, y?: FieldInstance): boolean {
    return mark === 'bar' && isRawNumber(x) && isRawNumber(y);
}

export function isAggregateNumericBar(mark: WorksheetSpec['mark'], x?: FieldInstance, y?: FieldInstance): boolean {
    return mark === 'bar' && !!x?.aggregate && !!y?.aggregate && x.scale !== 'time' && y.scale !== 'time';
}

/** Intervals run along a quantitative axis, preferring Y when both axes are numbers.
 * A date locates an observation and is never a quantity to add to a stack. */
export function valueAxis(mark: WorksheetSpec['mark'], x?: FieldInstance, y?: FieldInstance): 'x' | 'y' | undefined {
    const xContinuous = isScalarAxis(x), yContinuous = isScalarAxis(y);
    // A box plot summarises the quantitative axis when paired with a date.
    // For two numbers or two dates, group by x and summarise y.
    if (mark === 'boxplot' && xContinuous && yContinuous) return y!.scale === 'time' && x!.scale !== 'time' ? 'x' : 'y';
    // An explicitly identified dimension in an automatic chart (e.g. year)
    // groups the values of the sole measure. Equal measure values are not a pile of years.
    if (mark === 'bar' && x?.aggregate && y?.dimension && yContinuous) return 'x';
    if (mark === 'bar' || mark === 'area') {
        if (yContinuous && y!.scale !== 'time') return 'y';
        if (xContinuous && x!.scale !== 'time') return 'x';
        return;
    }
    if (xContinuous && yContinuous) return y!.aggregate && !x!.aggregate ? 'y' : 'x';
    return xContinuous ? 'x' : yContinuous ? 'y' : undefined;
}

/** A line follows the date, or the bin when paired with a number. With
 * a category or two bins the binned line runs along X. */
export function lineOrderAxis(x?: FieldInstance, y?: FieldInstance): 'x' | 'y' {
    if (x?.display !== 'continuous') return 'x';
    if (y?.display !== 'continuous') return x.scale === 'bin' ? 'x' : 'y';
    if (x.scale === 'time') return 'x';
    if (y.scale === 'time') return 'y';
    return y.scale === 'bin' && x.scale !== 'bin' ? 'y' : 'x';
}

/** Query tasks are deduplicated by grain, never by pane. No dependency on Vega. */
export function compileWorksheet(spec: WorksheetSpec): Plan {
    if (spec.kind !== 'worksheet' || spec.specVersion !== 2) throw new Error('Expected WorksheetSpec version 2.');
    const rows = compileAxis(spec.rows, spec.instances, 'row');
    const columns = compileAxis(spec.columns, spec.instances, 'column');
    const instance = (id: string, role: string) => {
        const f = spec.instances[id];
        if (!f) throw new Error(`Unknown field instance on ${role}: ${id}`);
        return f;
    };
    const encodingFields = (ids: string[] | undefined, role: string) => (ids ?? []).map(id => {
        const f = instance(id, role);
        if (f.aggregate && f.display !== 'continuous') throw new Error(`${role} takes a dimension or a continuous field, not a discrete aggregate.`);
        return f;
    });
    const encodings = encodingFields(spec.detail, 'Detail');
    if (spec.color) {
        const f = instance(spec.color, 'Color');
        if (f.aggregate && f.display !== 'continuous') throw new Error('Color takes a dimension or a continuous field, not a discrete aggregate.');
        encodings.unshift(f);
    }
    if (spec.text) encodings.push(instance(spec.text, 'Text'));
    for (const [id, role] of [[spec.size, 'Size'], [spec.opacity, 'Opacity']] as const) {
        if (id) encodings.push(instance(id, role));
    }
    if (spec.shape) {
        const f = instance(spec.shape, 'Shape');
        if (f.aggregate && f.display !== 'continuous') throw new WorksheetValidationError('shape_dimension', 'Use a continuous aggregate or a dimension on Shape.');
        encodings.push(f);
    }
    if (spec.angle && spec.mark === 'arc') {
        const f = instance(spec.angle, 'Angle');
        if (f.aggregate && (f.display !== 'continuous' || f.scale === 'time' || f.scale === 'bin')) throw new WorksheetValidationError('angle_numeric', 'Only a numeric angle can be aggregated.');
        encodings.push(f);
    }
    if (spec.radius && spec.mark === 'arc') {
        const f = instance(spec.radius, 'Radius');
        if (f.aggregate && (f.display !== 'continuous' || f.scale === 'time' || f.scale === 'bin')) throw new Error('Only a numeric radius can be aggregated.');
        encodings.push(f);
    }
    // Keep projected values after the drawn measures in the query and CSV.
    encodings.push(...encodingFields(spec.tooltip, 'Tooltip'));
    const tasks = new Map<string, QueryTask>();
    const bindings: Binding[] = [];
    // Separate projections can arrive in different orders and source rows need not have
    // unique keys. Read each complete record once and bind every branch to its result.
    let shared: QueryTask | undefined;
    if (spec.shareRawRows) {
        const fields = [...columns, ...rows].flatMap(branchFields).concat(encodings);
        if (fields.some(f => f.aggregate)) throw new Error('Shared source rows require unaggregated axes and mark channels.');
        const ordered = [...fields.filter(f => f.display === 'discrete'), ...fields.filter(f => f.display === 'continuous')];
        const active = new Set(ordered.map(f => f.field));
        const preferred = Array.isArray(spec.shareRawRows) ? spec.shareRawRows.filter(field => active.has(field)) : [];
        const groupBy = [...new Set([...preferred, ...active])];
        shared = { id: 'raw:' + JSON.stringify(groupBy), groupBy, measures: [], raw: true, payload: { workflow: [] } };
        tasks.set(shared.id, shared);
    }
    for (const row of rows) for (const column of columns) {
        const { mark } = viewSpec(spec, row, column);
        const axes = [row.position, column.position];
        const continuous = axes.filter(isScalarAxis);
        const unpositioned = !row.position && !column.position;
        const cell = unpositioned && encodings.length > 0;
        if (mark === 'bar' && unpositioned && !cell) {
            throw new WorksheetValidationError('bar_axis', 'Bar marks need one measure axis or an encoding.');
        }
        const categoricalArea = spec.allowCategoricalArea && !unpositioned;
        if (mark === 'area' && !cell && !categoricalArea && !hasAreaExtent(row.position, column.position)) {
            throw new WorksheetValidationError('area_axis', 'Area marks need one measure axis, a continuous date axis or two binned axes.');
        }
        if (mark === 'arc' && continuous.length) throw new WorksheetValidationError('arc_axis', 'Arc marks take dimensions on rows and columns. The measure goes on angle.');
        if (mark === 'boxplot' && !continuous.length) {
            throw new WorksheetValidationError('box_axis', 'A box plot needs at least one continuous axis, such as a number or a date.');
        }
        if (shared) {
            bindings.push({ row, column, taskId: shared.id });
            continue;
        }
        const used = [...branchFields(row), ...branchFields(column), ...encodings];
        const groupBy = [...new Set(used.filter(f => !f.aggregate).map(f => f.field))].sort();
        // A distinct-tuple query would collapse equal contributions to a stack.
        // Two dimensions (including a pair of dates) still identify groups.
        const rawInterval = (mark === 'bar' || mark === 'area') && axes.every(f => f?.display === 'continuous')
            && continuous.some(f => isRawNumber(f) && !f!.dimension) && !used.some(f => f.aggregate);
        const rawBox = mark === 'boxplot' && continuous.some(f => !f!.dimension) && !continuous.some(f => f!.aggregate);
        const rawCell = cell && used.some(f => isRawNumber(f) && !f.dimension);
        const raw = rawInterval || (rawCell && !used.some(f => f.aggregate)) || rawBox;
        // Only fields used to split boxes have to exist on each raw observation.
        if (mark === 'boxplot' && raw && [spec.color, spec.size, spec.opacity].some(id => id && spec.instances[id].aggregate)) {
            throw new WorksheetValidationError('box_raw_channels', 'A box plot of individual records takes unaggregated fields on its channels.');
        }
        const id = (raw ? 'raw:' : '') + JSON.stringify(groupBy);
        let task = tasks.get(id);
        if (!task) {
            task = { id, groupBy, measures: [], raw, payload: { workflow: [] } };
            tasks.set(id, task);
        }
        if (!raw) for (const f of used.filter(f => f.aggregate)) if (!task.measures.some(m => m.id === f.id)) task.measures.push(f);
        bindings.push({ row, column, taskId: id });
    }
    // A row limit applies to the records that become marks, never to the values that only order members.
    const limit = spec.limit && spec.limit.rows > 0 ? spec.limit : undefined;
    const limitBy = limit?.by ? [limit.by, ...(limit.thenBy ?? [])].map(id => instance(id, 'Limit')) : [];
    const limited = new Map<string, string[]>();
    if (limit) for (const task of tasks.values()) {
        const keys: string[] = [];
        for (const field of limitBy) {
            // An aggregate can join a grouped query. A plain field must be part of the grain.
            // Stop at the first unavailable key so the next one cannot take its place.
            if (field.aggregate ? task.raw : !task.groupBy.includes(field.field)) break;
            if (field.aggregate && !task.measures.some(m => m.id === field.id)) task.measures.push(field);
            keys.push(resultKey(field));
        }
        limited.set(task.id, keys);
    }
    // Members ordered by a measure need that measure per member, at the grain of the member's own
    // axis path. Where a query of that grain already exists the measure joins it.
    const rankings: Ranking[] = [];
    for (const [id, order] of Object.entries(spec.order ?? {})) {
        if (typeof order !== 'object' || Array.isArray(order)) continue;
        const { by: byId, direction = 'ascending' } = order as { by: string; direction?: 'ascending' | 'descending' };
        const f = instance(id, 'Order'), by = instance(byId, 'Order');
        if (f.display !== 'discrete') throw new Error(`Only the members of a dimension can be ordered by a measure: ${f.label}`);
        if (!by.aggregate || by.display !== 'continuous') throw new Error(`Members are ordered by an aggregated measure, not by ${by.label}.`);
        for (const branch of [...rows, ...columns]) {
            const fields = branchFields(branch), index = fields.indexOf(f);
            if (index < 0) continue;
            const parents = fields.slice(0, index);
            if (rankings.some(r => r.instanceId === id && r.parents.length === parents.length && r.parents.every((p, i) => p === parents[i]))) continue;
            const groupBy = [...new Set([...parents, f].map(p => p.field))].sort();
            const taskId = JSON.stringify(groupBy);
            let task = tasks.get(taskId);
            // A query that returns source rows or is cut by the limit cannot also carry complete totals.
            if (task?.raw || (task && limited.has(taskId))) task = undefined;
            const rankId = task ? taskId : `order:${taskId}`;
            if (!task && !(task = tasks.get(rankId))) tasks.set(rankId, task = { id: rankId, groupBy, measures: [], payload: { workflow: [] } });
            if (!task.measures.some(m => m.id === by.id)) task.measures.push(by);
            rankings.push({ instanceId: id, parents, by, direction, taskId: rankId });
        }
    }
    for (const task of tasks.values()) {
        // Alias collisions must fail before dispatch rather than overwrite grouped data.
        if (task.measures.some(m => task.groupBy.includes(resultKey(m)))) throw new WorksheetValidationError('reserved_field', 'A source field conflicts with a reserved worksheet result alias.');
        const by = limited.get(task.id);
        task.payload = { workflow: [
            ...(spec.filters?.length ? [{ type: 'filter' as const, filters: spec.filters.map(f => ({ fid: f.field, rule: { type: 'one of' as const, value: f.values } })) }] : []),
            { type: 'view', query: [task.raw ? { op: 'raw', fields: task.groupBy } : { op: 'aggregate', groupBy: task.groupBy,
                measures: task.measures.map(m => ({ field: m.field, agg: m.aggregate!, asFieldKey: resultKey(m) })) }] },
            ...(by?.length ? [{ type: 'sort' as const, by, sort: limit!.direction ?? 'ascending' }] : []),
        ], ...(limited.has(task.id) ? { limit: limit!.rows } : {}) };
        if (spec.fold) planFold(task, spec.fold, task.id.startsWith('order:'));
    }
    return { spec, rows, columns, tasks: [...tasks.values()], bindings, rankings };
}

export async function executePlan(plan: Plan, computation: Computation, signal?: AbortSignal): Promise<Map<string, Row[]>> {
    const results = new Map<string, Row[]>();
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, plan.tasks.length) }, async () => {
        while (next < plan.tasks.length) {
            signal?.throwIfAborted();
            const task = plan.tasks[next++];
            const rows = await computation(task.payload);
            signal?.throwIfAborted();
            results.set(task.id, task.fold ? applyFold(task, rows) : rows);
        }
    }));
    return results;
}
