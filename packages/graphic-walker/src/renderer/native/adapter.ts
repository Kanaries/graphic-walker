import type { Aggregate, AxisExpr, FieldInstance, PolarScaleOptions, ScaleOptions, Selection, WorksheetSpec } from '@kanaries/worksheet-renderer';
import type { ChartWarning } from './warnings';
import type { NativeUnsupported } from '../nativeTypes';
import { MEA_KEY_ID, MEA_VAL_ID } from '../../constants';
import type { IChart, IViewField } from '../../interfaces';
import { autoMark } from '../../vis/spec/mark';
import { getMeaAggName } from '../../utils';
import { pieFoldEncodings, shelfFields, viewEncodingKeys } from '../../models/visSpec';
import { getSort } from '../../utils';

type Unsupported = { error: string; message: NonNullable<NativeUnsupported['message']> };

export interface AdaptedChart {
    /** Absent when the worksheet renderer cannot draw the chart; `error` says why. */
    spec?: WorksheetSpec;
    error?: string;
    message?: NativeUnsupported['message'];
    /** The chart has nothing on its shelves to draw yet, which is no fault of the chart. */
    empty?: boolean;
    /** Parts of the chart that were left out or approximated. */
    notes: string[];
    /** The same diagnostics for the chart area, with unmodified field names. */
    warnings: ChartWarning[];
    /** The fields the worksheet queries, split the way the editor's workflow builder takes them. */
    viewDimensions: IViewField[];
    viewMeasures: IViewField[];
}

/** Predicates for the host's data inspector always name source fields.
 * Aggregate marks retain only their grouping keys. A raw folded value belongs
 * to one of the original measures, whose name can differ from its field id.
 */
export function markFields(predicates: Selection['predicates'], fold?: WorksheetSpec['fold']) {
    const fields = Object.fromEntries(predicates.map(p => [p.field, p.value]));
    if (!fold) return fields;
    const source = fold.fields.find(f => f.label === fields[fold.key]);
    if (source && !source.aggregate && Object.prototype.hasOwnProperty.call(fields, fold.value)) {
        fields[source.field] = fields[fold.value];
    }
    delete fields[fold.key];
    delete fields[fold.value];
    return fields;
}

const aggregates = new Set<string>(['sum', 'mean', 'median', 'min', 'max', 'count', 'distinctCount', 'variance', 'stdev']);
const shelves = ['rows', 'columns', 'color', 'details', 'text', 'theta', 'radius', 'size', 'opacity', 'shape'] as const;
const marks: Record<string, WorksheetSpec['mark'] | undefined> = {
    bar: 'bar', line: 'line', area: 'area', trail: 'trail', point: 'point', circle: 'circle', tick: 'tick', rect: 'rect', text: 'text',
    arc: 'arc', boxplot: 'boxplot',
};
const isMeasure = (f: IViewField) => f.analyticType === 'measure';
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

// The saved Vega charts use a 20 px default step. A point's size is its area,
// a bar uses the step minus one pixel, and a line uses a stroke width.
// Only fill in a missing endpoint when the user supplied the other one.
export function sizeRange(mark: WorksheetSpec['mark'], zero: boolean): [number, number] {
    switch (mark) {
        case 'bar': case 'tick': case 'boxplot': return [zero ? 0 : 2, 19];
        case 'line': case 'trail': return [zero ? 0 : 1, 4];
        case 'text': return [zero ? 0 : 8, 40];
        default: return [zero ? 0 : 9, 19 ** 2];
    }
}

/**
 * Maps a stored chart to the worksheet renderer's input. The chart stays the source of
 * truth; nothing here is saved.
 *
 * Shelf rule, per axis, after the editor has put dimensions before measures:
 * - with measures, every dimension is a header level and each measure is a value axis;
 * - without measures, the last dimension is the position inside a pane: one slot per
 *   member when nominal or ordinal, a linear axis when quantitative, a time axis when temporal.
 *
 * Two mark types read the shelves differently. A pie has no axes: every dimension on rows and
 * columns is a header, each cell has its own arcs. Angle and radius can act separately or together.
 * A box plot takes observations from one continuous axis. The other groups the boxes.
 */
export function chartToWorksheet(chart: IChart): AdaptedChart {
    const { config, layout } = chart;
    const aggregated = config.defaultAggregated;
    const geom = config.geoms[0] ?? 'auto';
    const visible = viewEncodingKeys(geom, layout);
    const shown = new Set<string>(visible);
    // A previous mark's pills stay in history. Exclude hidden fields before
    // checking for inactive expressions, folds or automatic mark choices.
    const active = {
        ...pieFoldEncodings(chart),
        ...(!shown.has('details') && { details: [] }),
        ...(geom === 'auto' && { text: [] }),
        // Legacy pies leave axes in history. Only explicit facets should group the query.
        ...(geom === 'arc' && !shown.has('rows') && { rows: [], columns: [] }),
    };
    const notes: string[] = [];
    const warnings: ChartWarning[] = [];
    function warn(text: string, warning: ChartWarning) {
        notes.push(text);
        warnings.push(warning);
    }
    // A measure made from other aggregates, such as sum(Sales) / sum(Cost), has no value per source row.
    // Without aggregation the editor greys its pill out and no renderer draws it; it is left out here too.
    const idle = aggregated ? [] : shelves.flatMap((shelf) => active[shelf].filter((f) => f.aggName === 'expr'));
    // Hidden shelves can retain old pills. Explain only the visible fields, including pie facets.
    const activeShelves = shelves.filter(shelf => shown.has(shelf) || shelf === 'rows' || shelf === 'columns');
    const disabled = activeShelves.filter(shelf => active[shelf].some(f => idle.includes(f)));
    const expressions = [...new Set(disabled.flatMap(shelf => active[shelf].filter(f => idle.includes(f)).map(f => f.name)))].join(', ');
    if (disabled.length) {
        warn(`${expressions}: an aggregate expression is not drawn while aggregation is off.`, { key: 'aggregation', field: expressions, channel: disabled });
    }
    const encodings = { ...chart.encodings, ...Object.fromEntries(shelves.map((shelf) => [shelf, active[shelf].filter((f) => !idle.includes(f))])) } as IChart['encodings'];
    // The dataset's own entry for a field is what the editor's workflow builder reads an expression from.
    const defined = new Map([...chart.encodings.dimensions, ...chart.encodings.measures].map((f) => [f.fid, f]));
    const used: IViewField[] = [];
    const instances: Record<string, FieldInstance> = {};
    const result = (extra: Partial<AdaptedChart>): AdaptedChart => ({
        notes, warnings,
        viewDimensions: unique(used.filter((f) => !isMeasure(f))),
        viewMeasures: unique(used.filter(isMeasure)),
        ...extra,
    });
    if (config.coordSystem === 'geographic') return result({ error: 'Maps are not drawn by the worksheet renderer.', message: { key: 'map' } });
    const headersOnly = geom === 'arc';
    // A measure discarded from a pie facet cannot pair with a retained fold field.
    const all = shelves.flatMap(shelf => shown.has(shelf) ? shelfFields(geom, shelf, encodings[shelf]) : []);
    // A date paired with a numeric dimension groups distinct tuples in aggregate
    // mode. A raw numeric measure at the same positions needs every observation.
    const groupedAxes = aggregated && (geom === 'bar' || geom === 'area') && !encodings.rows.some(isMeasure) && !encodings.columns.some(isMeasure);
    // A box shows where the records lie, so its axis does not reach back to zero.
    const zero = geom !== 'boxplot' && layout.zeroScale !== false;
    const rectFromBaseline = geom === 'rect' && layout.rectFromBaseline !== false;

    // Epochs and timestamps with their own zone already identify an instant.
    // Other text also needs the field's zone and, for local times, the machine's zone.
    const local = new Date().getTimezoneOffset() * 60000;
    const display = (config.timezoneDisplayOffset ?? new Date().getTimezoneOffset()) * -60000;
    function storedTimeOffset(f: IViewField) {
        const recorded = f.offset === undefined ? local : f.offset * 60000;
        // Local parsing uses the offset on the date of each record, which can differ from today's.
        return { epoch: display, zoned: display, date: display + recorded, dateTime: display + recorded, adjustLocalDateTime: true };
    }

    function instance(id: string, f: IViewField, position: 'header' | 'terminal' | 'channel' | 'encoding'): FieldInstance | Unsupported {
        const made = makeInstance(id, f, position);
        if (!('error' in made)) used.push(f);
        return made;
    }
    function makeInstance(id: string, f: IViewField, position: 'header' | 'terminal' | 'channel' | 'encoding'): FieldInstance | Unsupported {
        if (isMeasure(f)) {
            if (!aggregated) return (instances[id] = { id, field: f.fid, label: f.name, display: 'continuous', zero });
            const aggregate = f.aggName ?? 'sum';
            if (aggregate === 'expr') {
                // The expression stays with the editor: its workflow builder resolves the fields it names and the
                // data source works it out per group. The sheet asks for it by field id at each grain it draws.
                if ((defined.get(f.fid) ?? f).expression?.op !== 'expr') return { error: `${f.name} is an aggregate expression, but the dataset has no expression for it.`, message: { key: 'missing_expression', values: { field: f.name } } };
                return (instances[id] = { id, field: f.fid, label: f.name, display: 'continuous', aggregate: 'expr', zero });
            }
            if (!aggregates.has(aggregate)) return { error: `${f.name} uses the aggregation "${aggregate}", which is not supported yet.`, message: { key: 'aggregation', values: { field: f.name, aggregate } } };
            return (instances[id] = { id, field: f.fid, label: `${aggregate}(${f.name})`, display: 'continuous', aggregate: aggregate as Aggregate, zero });
        }
        // The editor types an expression by its first operand, and one over fields it cannot resolve comes out as
        // a dimension. An aggregate has one value per group and no members to group by.
        if (f.aggName === 'expr') return { error: `${f.name} is an aggregate expression, but it is set as a dimension. An aggregate has a value per group, so it is drawn as a measure only.`, message: { key: 'expression_dimension', values: { field: f.name } } };
        // A date drilled to a unit, such as the year of a date, holds the start of each period as a
        // timestamp. It is shifted to the display time zone, as the editor's other renderers do, and
        // its members are named after the period.
        const drilled = f.semanticType === 'temporal' && f.computed && f.timeUnit;
        const polar = id === 'angle' || id === 'radius';
        const stored = f.semanticType === 'temporal' && (!f.computed || position === 'channel' || polar ||
            (geom === 'arc' && [encodings.theta[0], encodings.radius[0]].some(field => field?.fid === f.fid)));
        const time = drilled ? { scale: 'time' as const, timeUnit: f.timeUnit, timeOffset: display }
            : stored ? { scale: 'time' as const, timeOffset: storedTimeOffset(f) } : undefined;
        // Visual scales use the lower bound of a bin. The original pair
        // still groups and identifies the marks, including in raw queries.
        const binned = (f.expression ?? defined.get(f.fid)?.expression)?.op === 'bin';
        if (position === 'channel' && (binned || f.semanticType === 'quantitative' || time)) {
            const scale = binned && id !== 'color' ? 'bin' : 'linear';
            return (instances[id] = { id, field: f.fid, label: f.name, display: 'continuous', dimension: true, ...(time ?? { scale }) });
        }
        // Quantitative dimensions keep their own grain while sizing a polar interval.
        if (polar) {
            if ((defined.get(f.fid) ?? f).expression?.op === 'bin') return (instances[id] = { id, field: f.fid, label: f.name, display: 'discrete', scale: 'bin' });
            if (f.semanticType === 'quantitative') return (instances[id] = { id, field: f.fid, label: f.name, display: 'continuous', dimension: true, zero });
        }
        // A dimension becomes an axis only where it ends a shelf that has no measure.
        // Use the numeric interval at a position. On a header or a pie facet the
        // same bin is still a discrete member identified by both bounds.
        if (position === 'terminal' && !headersOnly && binned) {
            return (instances[id] = { id, field: f.fid, label: f.name, display: 'continuous', scale: 'bin', zero: false });
        }
        if (position === 'terminal' && !headersOnly && (f.semanticType === 'quantitative' || time)) {
            const dimension = groupedAxes || geom === 'boxplot' || (geom === 'auto' && aggregated && !time);
            return (instances[id] = { id, field: f.fid, label: f.name, display: 'continuous', scale: 'linear', zero: rectFromBaseline && !time && zero, ...time, ...(dimension ? { dimension } : {}) });
        }
        // As a header a stored date is written as a date, a drilled one as its period.
        return (instances[id] = { id, field: f.fid, label: f.name, display: 'discrete', ...time });
    }

    interface Shelf {
        expr: AxisExpr;
        measures: number;
        positions: (IViewField | undefined)[];
        /** A continuous number or date can give a rectangle its length. A bin already has both edges. */
        spans: boolean;
        binned: boolean;
        values: FieldInstance[];
        sorted: { id: string; direction: 'ascending' | 'descending' }[];
    }
    function shelf(name: string, fields: IViewField[]): Shelf | Unsupported {
        const dimensions = fields.filter((f) => !isMeasure(f));
        const measures = geom === 'arc' ? [] : fields.filter(isMeasure);
        if (geom === 'arc' && fields.some(isMeasure)) warn(`Measures on the ${name} shelf are not part of a pie. The angle shelf sizes the slices.`, { key: 'pie_axis', field: fields.filter(isMeasure).map(f => f.name).join(', '), channel: name === 'row' ? 'rows' : 'columns' });
        let spans = measures.length > 0, binned = false;
        const items: AxisExpr[] = [];
        const sorted: Shelf['sorted'] = [];
        for (const [index, f] of dimensions.entries()) {
            const last = index === dimensions.length - 1 && measures.length === 0;
            const made = instance(`${name}${index}`, f, last ? 'terminal' : 'header');
            if ('error' in made) return made;
            if (last) {
                binned = made.display === 'continuous' && made.scale === 'bin';
                spans = made.display === 'continuous' && !binned;
            }
            // A continuous axis keeps its scale order, but its sort still decides which records survive a limit.
            if ((f.sort === 'ascending' || f.sort === 'descending') && (made.display === 'discrete' || config.limit > 0)) {
                sorted.push({ id: made.id, direction: f.sort });
            }
            items.push({ kind: 'field', instanceId: made.id });
        }
        const values: FieldInstance[] = [];
        for (const [index, f] of measures.entries()) {
            const made = instance(`${name}m${index}`, f, 'terminal');
            if ('error' in made) return made;
            values.push(made);
        }
        const axes: AxisExpr[] = values.map((made) => ({ kind: 'field', instanceId: made.id }));
        if (axes.length) items.push(axes.length === 1 ? axes[0] : { kind: 'concat', items: axes });
        // Each measure has its own view. Without measures only the last dimension chooses the mark.
        const positions = measures.length ? measures : [dimensions[dimensions.length - 1]];
        return { expr: items.length ? { kind: 'nest', items } : { kind: 'empty' }, measures: measures.length, positions, spans, binned, values, sorted };
    }

    const rows = shelf('row', encodings.rows);
    if ('error' in rows) return result(rows);
    const columns = shelf('column', encodings.columns);
    if ('error' in columns) return result(columns);

    const noAxes = rows.expr.kind === 'empty' && columns.expr.kind === 'empty';
    let color: string | undefined;
    if (encodings.color[0]) {
        const made = instance('color', encodings.color[0], 'channel');
        if ('error' in made) return result(made);
        color = made.id;
    }
    // An expression such as max(Region) can be stored as a dimension. On
    // Details, Shape or a tooltip it gives one value per group, not a key.
    const groupValue = (f: IViewField): IViewField => f.aggName === 'expr' ? { ...f, analyticType: 'measure' } : f;
    function formatGroupValue(made: FieldInstance, f: IViewField) {
        const dateValue = !made.aggregate || ['expr', 'min', 'max', 'mean', 'median'].includes(made.aggregate);
        if (made.display === 'continuous' && f.semanticType === 'temporal' && dateValue) {
            // The editor formats aggregated date measures in local time. Raw values and
            // date expressions stored as dimensions follow the chart's display offset.
            made.scale = 'time';
            made.timeOffset = aggregated && isMeasure(f) ? 'local' : storedTimeOffset(f);
        }
    }
    const detail: string[] = [];
    for (const [index, f] of encodings.details.entries()) {
        const made = instance(`detail${index}`, groupValue(f), 'encoding');
        if ('error' in made) return result(made);
        formatGroupValue(made, f);
        detail.push(made.id);
    }

    let mark = marks[geom];
    let views: WorksheetSpec['views'];
    if (geom === 'auto') {
        if (noAxes) mark = encodings.shape.length ? 'point' : aggregated ? 'bar' : 'tick';
        else {
            const choices = rows.positions.map(y => columns.positions.map(x => ({
                mark: autoMark([x, y].flatMap(f => f ? [f.semanticType] : []), aggregated),
            })));
            mark = choices[0][0].mark;
            if (choices.some(row => row.some(view => view.mark !== mark))) views = choices;
        }
    }
    if (!mark) return result({ error: `The mark type "${geom}" is not drawn by the worksheet renderer yet.`, message: { key: 'mark', values: { mark: geom } } });

    // Saved categorical areas have no filled region, but their axes and
    // table are still useful. Two bin axes together do define a ribbon.
    const axesOnly = mark === 'area' && !noAxes && !rows.spans && !columns.spans && !(rows.binned && columns.binned);
    if (axesOnly) warn('Only category or bin axes are shown. You can export the image and data. Add a measure to Rows or Columns to draw an area.', { key: 'area_axes' });

    let text: string | undefined;
    // On a box plot text sets the grain of the observations, without labelling or dividing the boxes.
    if (encodings.text[0] && (mark === 'text' || shown.has('text'))) {
        const made = instance('text', encodings.text[0], 'encoding');
        if ('error' in made) return result(made);
        text = made.id;
    }
    const channels: { size?: string; opacity?: string; shape?: string } = {};
    // Vega drops unsupported visual channels after the view query has already
    // grouped and ranked by them. Keep those values without starting new series.
    // Graphic Walker sends Details to the tooltip. Observation IDs set query grain,
    // while only visual channels divide an area, line or trail into separate paths.
    const path = !views && (mark === 'area' || mark === 'line' || mark === 'trail');
    const symbols = (kind: WorksheetSpec['mark']) => kind === 'point' || kind === 'circle' || kind === 'trail' || kind === 'line';
    const hasSymbols = symbols(mark) || views?.some(row => row.some(view => symbols(view.mark)));
    // Keep the editor's implicit Measure Names split when folding multiple measures.
    // Measures do not divide paths and retain their original query and CSV positions.
    const pathTooltip = !layout.splitPathsByDetails
        ? detail.filter(id => instances[id].field !== MEA_KEY_ID && instances[id].display === 'discrete')
        : [];
    const tooltip = path ? [...pathTooltip] : [];
    const seriesDetails = tooltip.length ? detail.filter(id => !tooltip.includes(id)) : detail;
    // A rectangle can shrink along a category or bin, but never shorten either
    // value interval to encode an unrelated measure.
    const unsized = (mark === 'area' && !noAxes) || mark === 'arc' || (rectFromBaseline && rows.spans && columns.spans);
    // Worksheet circles have always supported filled Shape symbols, including
    // saved charts whose legacy Vega-Lite counterpart only draws circles.
    for (const channel of ['size', 'opacity', 'shape'] as const) {
        const f = encodings[channel][0];
        if (!f || !shown.has(channel)) continue;
        const retained = channel === 'size' ? unsized : channel === 'shape' && !hasSymbols;
        if (channel === 'shape') {
            for (const kind of new Set(views?.flat().map(view => view.mark) ?? [mark])) {
                if (!symbols(kind)) warn(`Shape is not drawn on ${kind} marks.`, { key: 'shape', field: f.name, mark: kind });
            }
        }
        if (retained) {
            if (channel === 'size') warn(`Size is not drawn on ${mark} marks.`, { key: 'size', field: f.name, mark });
            // The query drops an unpaired virtual field. A stale pill here must
            // not start a fold or invalidate the mark's actual coordinates.
            const partner = f.fid === MEA_VAL_ID ? MEA_KEY_ID : f.fid === MEA_KEY_ID ? MEA_VAL_ID : undefined;
            if (partner && !all.some(other => other.fid === partner)) continue;
        }
        const made = instance(channel, retained || channel === 'shape' ? groupValue(f) : f, channel === 'shape' ? 'encoding' : 'channel');
        if ('error' in made) {
            if (!retained) return result(made);
            notes.push(made.error);
            continue;
        }
        if (retained || channel === 'shape') formatGroupValue(made, f);
        if (retained) {
            tooltip.push(made.id);
        } else {
            if (channel === 'shape' && isMeasure(f)) warn(`${f.name} on Shape uses a symbol per distinct value. Use Size to show magnitude.`, { key: 'shape_measure', field: f.name });
            channels[channel] = made.id;
        }
    }

    // The query retains the whole grain. A mixed view may use a visible field
    // only for its tooltip and selection, without grouping or drawing a symbol.
    if (views) for (const row of views) for (const view of row) {
        const tooltipOnly = view.mark === 'line' ? [...pathTooltip] : [];
        if (channels.shape && !symbols(view.mark)) tooltipOnly.push(channels.shape);
        if (tooltipOnly.length) view.tooltipOnly = tooltipOnly;
    }
    let angle: string | undefined;
    if (mark === 'arc' && encodings.theta[0]) {
        const made = instance('angle', encodings.theta[0], 'encoding');
        if ('error' in made) return result(made);
        angle = made.id;
    }

    let radius: string | undefined;
    if (mark === 'arc' && encodings.radius[0]) {
        const made = instance('radius', encodings.radius[0], 'encoding');
        if ('error' in made) return result(made);
        radius = made.id;
    }

    // Use active instances, including Size and Angle. A stale virtual field on
    // a hidden shelf cannot turn a normal chart into a folded one.
    const names = used.some(f => f.fid === MEA_KEY_ID);
    const value = used.find(f => f.fid === MEA_VAL_ID);
    let fold: WorksheetSpec['fold'];
    if (names || value) {
        if (!names || !value) return result({ error: 'Measure names and Measure values must be used together.', message: { key: 'fold_pair' } });
        const fields: NonNullable<WorksheetSpec['fold']>['fields'] = [];
        // A single aggregate appears in the series title. When pills have different
        // aggregations, their own axis or encoding labels distinguish them instead.
        const functions = new Set(used.filter(f => f.fid === MEA_VAL_ID).map(f => f.aggName ?? 'sum'));
        for (const id of new Set(config.folds ?? [])) {
            const f = defined.get(id);
            if (!f || id === MEA_KEY_ID || id === MEA_VAL_ID || (!aggregated && f.aggName === 'expr')) continue;
            const aggregate = aggregated && f.aggName === 'expr' ? 'expr' : undefined;
            const title = aggregated && functions.size === 1 ? aggregate ?? value.aggName ?? 'sum' : undefined;
            fields.push({ field: id, label: getMeaAggName(f.name || f.fid, title), aggregate });
        }
        if (!fields.length) return result({ error: 'Choose at least one measure for Measure values.', message: { key: 'fold_empty' } });
        // Distinct source fields can have the same display name after a join.
        const labels = new Set<string>();
        for (const source of fields) {
            const name = source.label;
            if (labels.has(name)) source.label = `${name} (${source.field})`;
            while (labels.has(source.label)) source.label += '_';
            labels.add(source.label);
        }
        fold = { key: MEA_KEY_ID, value: MEA_VAL_ID, fields };
    }

    // An expression can be the entire chart. Keep truly empty charts blank and
    // let any remaining active channel follow the normal drawing rules below.
    if (disabled.length && !used.length) {
        return result({
            error: `${expressions} requires aggregation. Turn on aggregation or choose a field with a value for each row.`,
            message: { key: 'aggregation_required', values: { fields: expressions } },
        });
    }
    // An empty pair of axes still gives the other encodings a cell to draw in.
    // Unsupported pills on a visible shelf should show their reason, even when they stand alone.
    if (!used.length) {
        if (warnings.length) return result({ error: notes.join(' '), message: { key: 'worksheet_warning', issues: warnings } });
        return result({ error: 'There is nothing on rows or columns to draw yet.', empty: true });
    }
    // The editor's sort orders a dimension by the measure across from it, the first one where there are
    // several, as Tableau's toolbar sort takes the leftmost. Each parent header is ordered on its own.
    // A measure that is drawn per record still orders the members by one number per member: its sum,
    // or its median under a box plot, which is the line the box shows.
    const order: NonNullable<WorksheetSpec['order']> = {};
    // The editor's limit orders whole records by each visible measure in encoding order.
    // This is independent of member ordering, which only uses the first measure.
    let ranked: Omit<NonNullable<WorksheetSpec['limit']>, 'rows'> | undefined;
    // Use the stored shelves to pick the direction, including a disabled expression
    // that still tells the editor which shelf contains measures. Restrict the keys
    // themselves to active measures. A limit must not change the member ranking.
    const direction = getSort(chart.encodings);
    if (direction !== 'none') {
        const keys = visible.flatMap((shelf) => {
            if (shelf === 'columns' || shelf === 'rows') return (shelf === 'columns' ? columns : rows).values.map((f) => f.id);
            if (shelf === 'details') return detail.filter((_, i) => isMeasure(encodings.details[i]));
            const id = shelf === 'theta' ? 'angle' : shelf;
            return instances[id]?.display === 'continuous' && encodings[shelf]?.[0]?.analyticType === 'measure' ? [id] : [];
        });
        // The editor appends the source measures of a fold after the ordinary measures.
        if (fold) keys.sort((a, b) => Number(instances[a].field === MEA_VAL_ID) - Number(instances[b].field === MEA_VAL_ID));
        const [by, ...thenBy] = keys;
        if (by) ranked = { by, ...(thenBy.length ? { thenBy } : {}), direction };
    }
    for (const [own, other] of [[rows, columns], [columns, rows]] as const) {
        if (!own.sorted.length) continue;
        const measure = (id?: string) => id && instances[id].display === 'continuous' && !instances[id].dimension ? instances[id] : undefined;
        const candidates = [other.values[0], own.values[0], measure(angle), measure(radius), text && isMeasure(encodings.text[0]) ? measure(text) : undefined, measure(color)];
        let by = candidates.find((f): f is FieldInstance => Boolean(f)) ?? (ranked?.by ? instances[ranked.by] : undefined);
        if (!by) { warn('There is no measure to sort by; members are in value order.', { key: 'sort', field: own.sorted.map(f => instances[f.id].label).join(', ') }); continue; }
        ranked ??= { by: by.id, direction: own.sorted[own.sorted.length - 1].direction };
        for (const { id, direction } of own.sorted) {
            if (instances[id].display !== 'discrete') continue;
            if (!by.aggregate) by = instances.order = { id: 'order', field: by.field, label: by.label, display: 'continuous', aggregate: geom === 'boxplot' ? 'median' : 'sum' };
            order[id] = { by: by.id, direction };
        }
    }
    // Settings the editor offers that this renderer does not read yet. Every one of them is listed in
    // the gap table of the plan document; a setting that starts to work is removed here and there.
    // Scale settings: the axes of each shelf, and the color, size and opacity channels. The editor's
    // 'pow' has no exponent setting and is a linear scale, as in its other renderers.
    const scales: NonNullable<WorksheetSpec['scales']> = {};
    const continuous = (id?: string) => Boolean(id && instances[id].display === 'continuous');
    for (const [from, to, id] of [['row', 'rows', undefined], ['column', 'columns', undefined], ['color', 'color', color], ['size', 'size', channels.size], ['opacity', 'opacity', channels.opacity]] as const) {
        const set = layout.scale?.[from];
        const channel = to !== 'rows' && to !== 'columns';
        const options: ScaleOptions = {};
        if (set?.type && set.type !== 'linear' && (!channel || set.type !== 'pow')) options.type = set.type;
        if (isNumber(set?.domainMin)) options.min = set!.domainMin;
        if (isNumber(set?.domainMax)) options.max = set!.domainMax;
        if (!channel && set && (isNumber(set.rangeMin) || isNumber(set.rangeMax))) {
            // Resolve omitted pixel bounds inside each pane after layout.
            scales[to] = { ...options, range: [isNumber(set.rangeMin) ? set.rangeMin : undefined, isNumber(set.rangeMax) ? set.rangeMax : undefined] };
            continue;
        }
        // Bins use the continuous output defaults even if both bounds are automatic.
        const binned = id && instances[id].scale === 'bin';
        if ((to === 'size' || to === 'opacity') && (binned || isNumber(set?.rangeMin) || isNumber(set?.rangeMax))) {
            const zero = continuous(id) && options.type !== 'log' && (!id || instances[id].scale !== 'time');
            const { rangeMin, rangeMax } = set ?? {};
            const range = (kind: WorksheetSpec['mark']): [number, number] => {
                const [min, max] = to === 'opacity' ? [0.3, 0.8] : sizeRange(kind, zero);
                return [isNumber(rangeMin) ? rangeMin : min, isNumber(rangeMax) ? rangeMax : max];
            };
            options.range = range(mark);
            // A missing endpoint is a stroke width on a line and an area on a point.
            if (views && to === 'size' && !(isNumber(rangeMin) && isNumber(rangeMax))) {
                for (const row of views) for (const view of row) view.sizeRange = range(view.mark);
            }
        }
        if (channel && Object.keys(options).length && id && !continuous(id)) {
            // Only the output range applies to discrete members.
            if (options.type || options.min !== undefined || options.max !== undefined) warn(`The ${to} scale type and domain apply to a measure, not to a dimension.`, { key: 'scale_dimension', field: instances[id].label, channel: to });
            delete options.type; delete options.min; delete options.max;
        }
        if (channel && id && layout.resolve?.[to]) options.independent = true;
        if (Object.keys(options).length) scales[to] = options;
    }
    if (layout.resolve?.shape && channels.shape) scales.shape = { independent: true };
    for (const [channel, id] of [['theta', angle], ['radius', radius]] as const) {
        const set = layout.scale?.[channel] ?? {};
        if (!id) {
            if (mark === 'arc' && Object.keys(set).length) warn(`The ${channel} scale is not applied.`, { key: 'scale', channel, field: encodings[channel]?.[0]?.name });
            continue;
        }
        const options: PolarScaleOptions = {};
        const field = instances[id];
        if (field.display === 'continuous' || field.scale === 'time' || field.scale === 'bin') {
            if (set.type && set.type !== 'linear' && field.scale !== 'time') options.type = set.type;
            if (isNumber(set.domainMin)) options.min = set.domainMin;
            if (isNumber(set.domainMax)) options.max = set.domainMax;
        } else if (set.type || isNumber(set.domainMin) || isNumber(set.domainMax)) {
            warn(`The ${channel} scale type and domain do not apply to categories.`, { key: 'scale_dimension', field: field.label, channel });
        }
        const min = isNumber(set.rangeMin) ? set.rangeMin : undefined, max = isNumber(set.rangeMax) ? set.rangeMax : undefined;
        if (min !== undefined || max !== undefined) options.range = [min, max];
        if (layout.resolve?.[channel] !== undefined) options.independent = layout.resolve[channel];
        if (Object.keys(options).length) scales[channel] = options;
    }

    // Visual continuity does not imply that a column is a measure. For example, dates
    // belong with the dimensions in the editor's raw table even on a continuous axis.
    const sourceRows = !aggregated && (mark === 'trail' || rows.measures > 1 || columns.measures > 1);
    const projected = sourceRows ? visible.flatMap<IViewField>(key => encodings[key]) : [];
    const spec: WorksheetSpec = {
        kind: 'worksheet', specVersion: 2, instances,
        rows: rows.expr, columns: columns.expr,
        ...(axesOnly && { allowCategoricalArea: true }),
        // Trails need every vertex in input order. Repeated axes share the same raw projection.
        ...(sourceRows ? { shareRawRows: [...projected.filter(f => !isMeasure(f)), ...projected.filter(isMeasure)].map(f => f.fid) } : {}),
        mark, ...(views && { views }), ...(rectFromBaseline && { rectFromBaseline }), color, detail: seriesDetails, text, angle, radius, ...channels,
        ...(tooltip.length ? { tooltip } : {}),
        categoryOrder: 'lexical',
        ...(fold ? { fold } : {}),
        // 'zero' is the editor's older name for a plain stack. Trails have no stacking transform.
        stack: geom === 'trail' || layout.stack === 'none' ? false : layout.stack === 'normalize' || layout.stack === 'center' ? layout.stack : true,
        order,
        ...(Object.keys(scales).length ? { scales } : {}),
        // The editor's limit cuts the query result, after sorting by all active measures when a sort is on.
        limit: config.limit > 0 ? { rows: config.limit, ...ranked } : undefined,
        ...(aggregated && encodings.filters.some(f => f.enableAgg && f.aggName && f.rule) && { hasAggregateFilter: true }),
        // The editor's switches are per direction: x is the axes along the columns, y the axes along the rows.
        scaleScope: { columns: layout.resolve?.x ? 'pane' : 'shared', rows: layout.resolve?.y ? 'pane' : 'shared' },
    };
    return result({ spec });
}

function unique(fields: IViewField[]): IViewField[] {
    return [...new Map(fields.map((f) => [`${f.fid}|${f.aggName ?? ''}`, f])).values()];
}
