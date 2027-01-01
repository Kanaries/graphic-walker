import { colorValue } from './color';
import { binTextMinimum } from './text';
import { polarOrder } from './angle';
import { placeArcs } from './polar';
import { compareCategory, compareValue, isBin, isStructured, orderedMembers, pathKey, typed, valueKey } from './keys';
import { resolveFormats, type Format, type Formats } from './formats';
import { axisOutput, bandStep, placeBands, buildAxis, imageLimits, leafFloors, leafSizes, leastSize, metrics, resizeAxis, fitAxis, setFont, stretchAxis, tickScale, textWidth, type LeafDraft, type MemberCompare } from './layout';
import { acceptsRange, logTicks, position, valueAt, warp } from './warp';
import { memberLabel, periodBounds, periodEnd, periodSamples, positionValue, rankingValue, timeLabel, timeScale } from './time';
import { branchFields, isAggregateNumericBar, isRawNumericBar, lineOrderAxis, valueAxis, viewSpec } from './compiler';
import { channelValue, legendFacetHeight, legendTitleHeight, level, levelOf, memberLevel, paneChannel, paneColor, symbolArea, tickLength, type ChannelScale, type LegendBlock } from './channels';
import { groupsMarks, resultKey, type AxisBranch, type AxisLayout, type AxisLeaf, type ColorScale, type FieldInstance, type Frame, type MarkQuery, type Pane, type PaneMark, type Plan, type Row, type ScaleOptions, type Selection, type Value, type WorksheetModel, type WorksheetSpec, type WorksheetWarning } from './types';

function draft(axis: 'row' | 'column', branch: AxisBranch, record: Row): LeafDraft {
    const facets = branch.facets.map(f => ({ instanceId: f.id, value: record[f.field] as Value }));
    const groupId = JSON.stringify([branch.id, pathKey(axis, facets)]);
    if (branch.position?.display !== 'discrete') return { id: groupId, groupId, branch, path: facets, kind: branch.position ? 'continuous' : 'single' };
    const path = [...facets, { instanceId: branch.position.id, value: record[branch.position.field] as Value }];
    return { id: JSON.stringify([branch.id, pathKey(axis, path)]), groupId, branch, path, kind: 'band' };
}

// The number of allocated slots alone cannot predict exportability. Check the
// final plot after fitting, excluding legend height that an export can reflow.
function warnSlotSize(layout: AxisLayout, drafts: Map<string, LeafDraft>, side: number, area: number, warnings: WorksheetWarning[]) {
    if (layout.leaves.length === drafts.size) return;
    const png = side > imageLimits.side / imageLimits.minScale || area > imageLimits.area / imageLimits.minScale ** 2;
    const svg = area > imageLimits.vectorArea;
    if (!png && !svg) return;
    const added = new Map<FieldInstance, number>();
    for (const leaf of layout.leaves) {
        const field = leaf.branch.position;
        if (field && !drafts.has(leaf.id)) added.set(field, (added.get(field) ?? 0) + 1);
    }
    for (const [{ field, label }, count] of added) warnings.push({
        code: 'axis-slots-export', reason: png && svg ? 'png-svg' : png ? 'png' : 'svg',
        axis: layout.axis === 'column' ? 'x' : 'y', field, label, count,
    });
}

// Intervals stack along their length, including vertical bars positioned by
// another measure. Stacking X on those bars would rescale X to fractions but
// still position them at their raw X coordinates, off the chart.
export function cartesianStack(spec: WorksheetSpec, x?: FieldInstance, y?: FieldInstance) {
    if (spec.stack === false) return;
    const { mark } = spec;
    const mode = spec.stack === 'normalize' || spec.stack === 'center' ? spec.stack : 'stack';
    const endpoint = mark !== 'bar' && mark !== 'area';
    if (endpoint && (mode === 'stack' || !['point', 'circle', 'tick', 'line', 'text'].includes(mark))) return;
    // Explicitly stacked point-like marks take the first quantitative axis.
    const quantitative = (f?: FieldInstance) => f?.display === 'continuous' && f.scale !== 'time' && f.scale !== 'bin';
    const axis = endpoint ? (quantitative(x) ? 'x' : 'y') : valueAxis(mark, x, y);
    if (!axis || !quantitative(axis === 'x' ? x : y)) return;
    const type = spec.scales?.[axis === 'x' ? 'columns' : 'rows']?.type;
    if (type && type !== 'linear') return;
    return { axis, mode, endpoint } as const;
}

// Vega centers all stacks of a view before resolving the facet scales.
// A repeated pair of axes forms a separate view with its own maximum.
interface Center { half: number; panes: PaneMark[][] }

interface CellItem { record: Row; row: string; column: string }
/** Value at share p of an ascending list, interpolated between neighbours. */
const quantile = (sorted: number[], p: number) => {
    const at = (sorted.length - 1) * p, i = Math.floor(at);
    return sorted[i] + (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]) * (at - i);
};

// A visual channel separates boxes even when its values are continuous. Detail and
// text affect the observations returned by the query, not the grouping of those observations.
function boxChannels(spec: WorksheetSpec) {
    return [spec.color, spec.size, spec.opacity].filter((id): id is string => Boolean(id)).map(id => spec.instances[id]);
}

function boxMembers(row: AxisBranch, column: AxisBranch) {
    const axis = valueAxis('boxplot', column.position, row.position);
    return [...(axis === 'y' ? row.facets : branchFields(row)), ...(axis === 'x' ? column.facets : branchFields(column))];
}

export function boxFields(spec: WorksheetSpec, row: AxisBranch, column: AxisBranch) {
    return [...boxMembers(row, column), ...boxChannels(spec)];
}

// Keep the rendered observations out of public selections and exported scenes.
export const lineMembers = new WeakMap<Selection, readonly Row[]>();

/** Look up the drawing task only on click. Ordering tasks can have the same dimensions. */
export function markQuery(model: WorksheetModel, selection: Selection): MarkQuery | undefined {
    const pane = model.paneIndex.get(selection.paneId);
    if (!pane) return;
    const { plan } = model;
    const row = pane.row.branch, column = pane.column.branch;
    const binding = plan.bindings.find(b => b.row.id === row.id && b.column.id === column.id);
    const task = plan.tasks.find(t => t.id === binding?.taskId);
    if (!task) return;
    const path = lineMembers.get(selection);
    if (path) return { payload: task.payload, path };
    const { spec } = plan;
    if (spec.mark !== 'boxplot') return { payload: task.payload };
    const value = valueAxis(spec.mark, column.position, row.position) === 'x' ? column.position : row.position;
    if (!value) return { payload: task.payload };
    const groups = boxFields(spec, row, column);
    const coordinates = (keyOf: (field: FieldInstance) => string) => ({
        valueKey: keyOf(value),
        aggregates: groups.filter(f => f.aggregate).map(f => ({
            key: keyOf(f), label: f.label, value: selection.values[resultKey(f)],
        })),
    });
    // Measure Names on a grouping channel selects one source. On Detail or
    // Text the box can combine several measures from the same grouped row.
    const { fold } = task;
    const byName = fold && groups.some(f => f.field === fold.key);
    const folded = fold?.sources.filter(source => !byName || source.label === selection.values[fold.key]).map(source => coordinates(field => {
        const key = resultKey(field), index = fold.values.indexOf(key);
        return index < 0 ? key : source.keys[index];
    }));
    return {
        payload: task.payload,
        box: {
            ...coordinates(resultKey),
            temporal: value.scale === 'time',
            ...(value.scale === 'time' && { timeOffset: value.timeOffset }),
            dimensions: groups.filter(f => !f.aggregate && f.field !== fold?.key).map(f => f.field),
            ...(folded && { folded }),
        },
    };
}

const boxKey = (fields: FieldInstance[], record: Row) => JSON.stringify(fields.map(f => typed(record[resultKey(f)])));

function sharedBoxSlots(plan: Plan, panes: Pane[], capacity: number): WorksheetModel['boxSlots'] {
    // An encoding that already heads an axis must not reserve a second slot.
    const fields = boxChannels(plan.spec).filter(f => !plan.bindings.every(({ row, column }) =>
        boxMembers(row, column).some(member => member.field === f.field && member.aggregate === f.aggregate)));
    if (!fields.length || !fields.every(groupsMarks)) return;
    const continuous = fields.some(f => f.display === 'continuous');
    const groups = new Map<string, Row>();
    for (const pane of panes) for (const { record } of pane.marks) {
        groups.set(boxKey(fields, record), record);
        if (continuous && groups.size > capacity) return;
    }
    const compare = categoryComparator(plan.spec);
    const sorted = [...groups].sort((a, b) => compareSeries(fields, a[1], b[1], compare));
    const positions = new Map(sorted.map(([key], index) => [key, index]));
    for (const pane of panes) for (const mark of pane.marks) {
        mark.slot = [positions.get(boxKey(fields, mark.record))!, positions.size];
    }
    return { fields, positions };
}

const categoryComparator = (spec: WorksheetSpec) => spec.categoryOrder === 'lexical' ? compareCategory : compareValue;

function compareSeries(fields: FieldInstance[], a: Row, b: Row, categories: typeof compareValue) {
    for (const f of fields) {
        const compare = f.display === 'discrete' && f.scale !== 'time' ? categories : compareValue;
        const key = resultKey(f), cmp = compare(a[key], b[key]);
        if (cmp) return cmp;
    }
    return 0;
}

// Orders the records of one pane by series and gives each its interval on the measure axis.
// Stacking accumulates per member, positive and negative values apart.
// A shared slot map keeps categorical boxes in the same position across members.
function paneMarks(items: CellItem[], rowBranch: AxisBranch, columnBranch: AxisBranch, spec: WorksheetSpec, rowIndex: Map<string, number>, columnIndex: Map<string, number>, centers: Map<string, Center>, slots?: WorksheetModel['boxSlots']): PaneMark[] {
    // Arc scales can span several cells. Keep query order for overlapping sectors until all cells are known.
    if (spec.mark === 'arc') return items.map(({ record, row, column }) => ({ record, row: rowIndex.get(row)!, column: columnIndex.get(column)!, start: 0, end: 1 }));
    const x = columnBranch.position;
    const y = rowBranch.position;
    const placement = cartesianStack(spec, x, y);
    const axis = placement?.axis ?? valueAxis(spec.mark, x, y);
    const mode = placement?.mode, endpoint = placement?.endpoint;
    const measure = axis === 'x' ? x : axis === 'y' ? y : undefined;
    // Bars placed along a continuous field stack per position, not per pane.
    const other = axis === 'x' ? y : x;
    const along = other?.display === 'continuous' ? other : undefined;
    // Shape changes the vertex symbols on a connected path without changing its series.
    const shape = spec.mark === 'trail' || spec.mark === 'line' ? undefined : spec.shape;
    const series = spec.mark === 'boxplot' ? slots?.fields ?? boxChannels(spec)
        : [spec.color, ...(spec.detail ?? []), spec.mark === 'trail' ? undefined : spec.size, spec.opacity, shape, spec.text]
            .filter((id): id is string => Boolean(id)).map(id => spec.instances[id]).filter(groupsMarks);
    const rawBar = isRawNumericBar(spec.mark, x, y);
    const aggregateBar = isAggregateNumericBar(spec.mark, x, y);
    // Keep a series on the same layer throughout a path or across bars.
    // A changing measure (e.g. profit on Color) must not reorder the layers.
    // Continuous dimensions still split series, just as they do in the scene.
    let order = series;
    if (mode && (rawBar || aggregateBar || (endpoint && spec.mark !== 'line'))) {
        // Numeric bars at identical X positions preserve query order for ties.
        // Point-like marks can also be ordered by quantitative channels.
        order = [spec.color, spec.opacity, spec.size, shape, spec.mark === 'text' ? spec.text : undefined]
            .filter((id): id is string => Boolean(id)).map(id => spec.instances[id])
            .filter(f => !aggregateBar || !f.aggregate);
        if (endpoint) for (const f of series) if (!order.includes(f)) order.push(f);
    }
    // Stacks and grouped boxes use source categories, independent of any explicit palette.
    // Preserve the existing paint order of overlapping, unstacked marks.
    const compare = mode || spec.mark === 'boxplot' ? categoryComparator(spec) : compareValue;
    const sorted = [...items].sort((a, b) => {
        const cmp = compareSeries(order, a.record, b.record, compare);
        // The first series appears at the top of a vertical stack or the left of a horizontal one.
        return mode && axis === 'y' ? -cmp : cmp;
    });
    // The tooltip reports the sum of the original values even when the stack is normalized or centered.
    const sumsByX = mode && rawBar ? new Map<number, number>() : undefined;
    if (sumsByX) {
        for (const { record } of items) {
            const at = positionValue(x!, record), value = positionValue(y!, record);
            if (Number.isFinite(at) && Number.isFinite(value)) sumsByX.set(at, (sumsByX.get(at) ?? 0) + value);
        }
    }
    const place = (item: CellItem) => ({
        record: item.record, row: rowIndex.get(item.row)!, column: columnIndex.get(item.column)!,
        ...(sumsByX ? { stackTotal: sumsByX.get(positionValue(x!, item.record)) } : {}),
    });
    // Without a quantitative axis there is no measure to stack or turn into
    // a percentage. The scene uses the original positions of the record.
    if ((spec.mark === 'bar' || spec.mark === 'area') && !axis) return sorted.map(item => ({ ...place(item), start: 0, end: 0 }));
    if (spec.mark === 'boxplot') {
        const kept = boxFields(spec, rowBranch, columnBranch).map(resultKey);
        const members = new Map<string, Map<string, CellItem[]>>();
        for (const item of sorted) {
            // Continuous positions occupy one leaf. Their actual values separate the boxes.
            const at = along?.scale === 'bin' ? valueKey(item.record[along.field]) : along && positionValue(along, item.record);
            const member = JSON.stringify([item.row, item.column, at]);
            const key = boxKey(series, item.record);
            let groups = members.get(member);
            if (!groups) members.set(member, groups = new Map());
            let box = groups.get(key);
            if (!box) groups.set(key, box = []);
            box.push(item);
        }
        const marks: PaneMark[] = [];
        for (const groups of members.values()) {
            // Continuous channel values may differ for every observation. Share the available
            // space between the groups of this member instead of reserving unused slots.
            let index = 0;
            for (const [key, box] of groups) {
                const values = box.map(item => positionValue(measure!, item.record));
                const finite = [...values].sort((a, b) => a - b);
                const q1 = quantile(finite, .25), median = quantile(finite, .5), q3 = quantile(finite, .75), reach = 1.5 * (q3 - q1);
                const low = finite.find(v => v >= q1 - reach)!, high = finite.filter(v => v <= q3 + reach).pop()!;
                const slot: [number, number] | undefined = slots ? [slots.positions.get(key)!, slots.positions.size] : groups.size > 1 ? [index++, groups.size] : undefined;
                // Keep the original member when the observation is also a grouping field.
                // The median may already include a display timezone offset.
                const record = { [resultKey(measure!)]: median, ...Object.fromEntries(kept.map(k => [k, box[0].record[k]])) };
                marks.push({ ...place(box[0]), record, start: low, end: high, box: { low, q1, median, q3, high, count: finite.length }, slot });
                box.forEach((item, i) => {
                    if (values[i] < low || values[i] > high) marks.push({ ...place(item), start: values[i], end: values[i], outlier: true, slot });
                });
            }
        }
        return marks;
    }
    // Marks pile up where they share a member, or a position along a continuous field.
    const group = along && (!endpoint || along.field !== measure?.field || along.aggregate !== measure.aggregate) ? along : undefined;
    const pile = (item: CellItem) => {
        const member = axis === 'x' ? item.row : item.column;
        if (!group) return member;
        const at = group.scale === 'bin' ? valueKey(item.record[group.field]) : positionValue(group, item.record);
        return `${member}|${at}`;
    };
    const valueOf = (item: CellItem) => {
        if (along && !Number.isFinite(positionValue(along, item.record))) return NaN;
        return measure ? positionValue(measure, item.record) : 0;
    };
    if (mode === 'normalize' || mode === 'center') {
        // Both pile magnitudes in one direction, so a negative value takes room like a positive one.
        const sums = new Map<string, number>();
        const id = rowBranch.order + ':' + columnBranch.order;
        const center: Center | undefined = mode === 'center' ? centers.get(id) ?? { half: 0, panes: [] } : undefined;
        for (const item of sorted) {
            const value = valueOf(item);
            if (!Number.isFinite(value)) continue;
            const key = pile(item), sum = (sums.get(key) ?? 0) + Math.abs(value);
            sums.set(key, sum);
            if (center) center.half = Math.max(center.half, sum / 2);
        }
        const reached = new Map<string, number>();
        const marks = sorted.map(item => {
            const value = valueOf(item);
            if (!Number.isFinite(value)) return { ...place(item), start: NaN, end: NaN };
            const key = pile(item), sum = sums.get(key) ?? 0;
            // A pile that adds up to nothing has no shares to show.
            if (mode === 'normalize' && !(sum > 0)) return { ...place(item), start: NaN, end: NaN };
            const size = mode === 'normalize' ? Math.abs(value) / sum : Math.abs(value);
            // Accumulate the unscaled values before dividing. This also makes
            // the last endpoint exactly 1 when rounding the individual shares would not.
            const before = reached.get(key) ?? (mode === 'center' ? -sum / 2 : 0);
            const after = before + Math.abs(value);
            reached.set(key, after);
            return mode === 'normalize'
                ? { ...place(item), start: before / sum, end: after / sum, share: size }
                : { ...place(item), start: before, end: after };
        });
        if (center) {
            center.panes.push(marks);
            centers.set(id, center);
        }
        return marks;
    }
    const totals = new Map<string, [number, number]>();
    const stack = Boolean(mode);
    const marks = sorted.map(item => {
        const leaves = place(item);
        const value = valueOf(item);
        if (!Number.isFinite(value)) return { ...leaves, start: NaN, end: NaN };
        if (!stack) return { ...leaves, start: 0, end: value };
        const key = pile(item);
        const total = totals.get(key) ?? [0, 0];
        const sign = value >= 0 ? 0 : 1;
        const start = total[sign];
        total[sign] += value;
        totals.set(key, total);
        return { ...leaves, start, end: total[sign] };
    });
    // Bars that overlap are painted longest first, so a short one is not hidden behind a long one.
    if (!stack && spec.mark === 'bar') marks.sort((a, b) => (Math.abs(b.end) || 0) - (Math.abs(a.end) || 0));
    return marks;
}

// Tally a field once across its facets. Box plots discard bad observations
// before computing a summary, so their counts start before the marks exist.
interface AxisCounts {
    field: string;
    label: string;
    time: boolean;
    bin: boolean;
    hasValue: boolean;
    missing: number;
    invalid: number;
    example?: unknown;
}
function countsFor(omissions: Map<string, AxisCounts>, f: FieldInstance): AxisCounts {
    let counts = omissions.get(f.id);
    if (!counts) {
        counts = { field: f.field, label: f.label, time: f.scale === 'time', bin: f.scale === 'bin', hasValue: false, missing: 0, invalid: 0 };
        omissions.set(f.id, counts);
    }
    return counts;
}
function omit(counts: AxisCounts, raw: unknown) {
    const missingBounds = counts.bin && Array.isArray(raw) && raw.length === 2 && (raw[0] == null || raw[1] == null);
    if (raw == null || missingBounds || (typeof raw === 'string' && !raw.trim()) || (typeof raw === 'number' && !Number.isFinite(raw))) counts.missing++;
    else {
        counts.invalid++;
        counts.example ??= raw;
    }
}

function scaleGrouping(layout: AxisLayout, plan: Plan) {
    const set = plan.spec.scaleScope;
    const scope = (typeof set === 'object' ? set[layout.axis === 'column' ? 'columns' : 'rows'] : set) ?? 'shared';
    const keyOf = (leaf: AxisLeaf) => {
        const id = leaf.branch.position!.id;
        return scope === 'independent' ? leaf.id : scope === 'prefix' ? JSON.stringify([id, pathKey(layout.axis, leaf.path.slice(0, 1))]) : id;
    };
    return { local: scope === 'pane', keyOf };
}

// Compute ranges from all records, never from the visible window. A pane-local
// range uses the full facet intersection as its identity, including for zoom.
// The ranges are read from the records once. What comes back places the ticks for the sizes the
// slots have at that moment, and is called again whenever the slots are resized.
function assignScales(layout: AxisLayout, axis: 'x' | 'y', panes: Pane[], plan: Plan, format: Format, warnings: WorksheetWarning[], omissions: Map<string, AxisCounts>, zoom?: Zoom, source?: AxisLayout, imageCell = false): () => void {
    const { local, keyOf } = scaleGrouping(layout, plan);
    const inherited = !local && source ? new Map(source.leaves.map(leaf => [leaf.scale?.key, leaf.scale])) : undefined;
    const slot = axis === 'x' ? 'xAxis' : 'yAxis';
    type Target = { leaf: AxisLeaf; key: string; pane?: Pane };
    const targets: Target[] = [];
    const byLeaf = new Map<AxisLeaf, Target[]>();
    const extents = new Map<string, [number, number]>();
    // A log axis can show one sign. Keep the negative extent separately until every
    // pane sharing this scale has contributed, so the choice is independent of row order.
    const logs = new Map<string, { id: string; field: string; label: string; extent: [number, number]; zero: number; negative: number; positive: number }>();
    const positions = new Map<string, Set<number>>();
    const narrowWidths = new Map<string, number>();
    const boxes = plan.spec.mark === 'boxplot';
    const modes = new Map<string, 'stack' | 'none' | 'normalize' | 'center'>();
    const stackPrefix = plan.spec.stack === 'normalize' ? 'share|' : plan.spec.stack === 'center' ? 'center|' : '';
    // A time axis uses display timestamps as bounds and always has linear spacing.
    const shelf = plan.spec.scales?.[axis === 'x' ? 'columns' : 'rows'];
    const settings = (id: string) => plan.axisScales?.[id] ?? shelf;
    for (const pane of panes) {
        const group = axis === 'x' ? pane.column : pane.row;
        const f = group.branch.position;
        if (!f || f.display !== 'continuous') continue;
        const leaf = layout.leaves[group.start];
        const time = f.scale === 'time';
        const counts = countsFor(omissions, f);
        // A value axis starts from zero. A date axis has no zero worth showing, and a log axis has no zero at all.
        const x = pane.column.branch.position, y = pane.row.branch.position;
        const spec = viewSpec(plan.spec, pane.row.branch, pane.column.branch);
        const bin = f.scale === 'bin' && spec.mark !== 'text';
        const bars = spec.mark === 'bar';
        // Bars, areas and boxes contribute their intervals, other marks their values.
        const spans = bars || spec.mark === 'area' || boxes;
        const stack = cartesianStack(spec, x, y);
        const endpoint = stack?.endpoint;
        const carriesValue = (stack?.axis ?? valueAxis(spec.mark, x, y)) === axis;
        // One repeated field can use raw units in one view and shares or centered values in another.
        // Use the same unit-aware key for the data extent, ticks and zoom.
        const base = local ? pane.id : keyOf(leaf);
        const key = stack?.axis === axis ? stackPrefix + base : base;
        if (local) targets.push({ leaf, key, pane });
        else if (stackPrefix) {
            const group = byLeaf.get(leaf) ?? [];
            group.push({ leaf, key, pane });
            byLeaf.set(leaf, group);
        }
        const options = settings(f.id);
        const pixelRange = options?.range?.some(Number.isFinite);
        const log = !time && options?.type === 'log' ? logs.get(key) ?? {
            id: f.id, field: f.field, label: f.label, extent: [Infinity, -Infinity] as [number, number], zero: 0, negative: 0, positive: 0,
        } : undefined;
        let populated = false;
        // A known position preserves a line gap or the spacing of an interval with no length.
        const keepPosition = spec.mark === 'line' && !endpoint ? lineOrderAxis(x, y) === axis
            : spec.mark === 'trail' ? axis === 'x' : (bars || spec.mark === 'area' || endpoint) && !carriesValue;
        const other = axis === 'x' ? y : x;
        const dateSpan = time && (other?.scale === 'time' || other?.scale === 'bin') && other.display === 'continuous';
        // A date paired with a bin or another date spans from the domain minimum.
        // A date positioning individual bars needs room for their thickness.
        // Keep the half-step spacing of a date series with aggregated values.
        const period = bars && time && !dateSpan ? f.timeUnit : undefined;
        // A drilled rectangle has its own two edges on either shelf, even
        // when the other shelf also contains a date or a numeric bin.
        const calendar = spec.mark === 'rect' && spec.rectFromBaseline && time ? f.timeUnit : undefined;
        const narrow = bars && !carriesValue && (f.aggregate || (time && !period && !dateSpan && (pixelRange || !other?.aggregate)));
        if (narrow) {
            const range = spec.size && spec.scales?.size?.range;
            narrowWidths.set(key, range ? Math.max(1, ...range) : metrics.aggregateBarWidth);
        }
        const areaPosition = spec.mark === 'area' && !carriesValue;
        const extent: [number, number] = extents.get(key) ?? [Infinity, -Infinity];
        let includeZero = !(time || f.scale === 'bin' || log || narrow || areaPosition || f.zero === false);
        const distinct = (boxes || (bars && !bin && !period && !narrow && !dateSpan)) && !carriesValue ? positions.get(key) ?? new Set<number>() : undefined;
        for (const mark of pane.marks) {
            const raw = mark.record[resultKey(f)];
            // A missing interval has no drawable coordinate on either axis.
            // Keep the source row for exports without stretching its partner.
            if (f.scale === 'bin' && !isBin(raw)) {
                omit(counts, raw);
                continue;
            }
            if (other?.scale === 'bin' && !isBin(mark.record[other.field])) continue;
            // Summary timestamps have already been shifted to the display time zone.
            const value = mark.box && carriesValue ? mark.box.median : positionValue(f, mark.record, spec.mark);
            if (!Number.isFinite(value)) {
                omit(counts, raw);
                continue;
            }
            counts.hasValue = true;
            if (!Number.isFinite(mark.end) && !keepPosition) continue;
            // Only a populated view can contribute zero to a shared domain.
            if (includeZero) {
                extent[0] = Math.min(extent[0], 0);
                extent[1] = Math.max(extent[1], 0);
                includeZero = false;
            }
            const crossesZero = bin && log && raw[0] < 0 && raw[1] > 0;
            distinct?.add(value);
            if (period) {
                const end = periodEnd(value, period);
                if (Number.isFinite(end)) extent[1] = Math.max(extent[1], end);
            }
            // Count real values only. The zero where a bar starts is not an omitted record.
            if (log && (!crossesZero || (!bars && spec.mark !== 'rect'))) log[value === 0 ? 'zero' : value < 0 ? 'negative' : 'positive']++;
            // Zero cannot be a log endpoint. Reserve a decade on each side the
            // interval reaches. A crossing bin can be shown on either signed axis.
            let edges = raw;
            if (crossesZero) {
                // Only intervals can straddle zero. A mark placed at its
                // midpoint can contribute to the domain of just that sign.
                if (bars || spec.mark === 'rect') edges = [raw[0], raw[0] / 10, raw[1] / 10, raw[1]];
                else if (value !== 0) edges = value < 0 ? [raw[0], value / 10] : [value / 10, raw[1]];
                else continue;
            } else if (bin && log && (raw[0] === 0 || raw[1] === 0)) {
                edges = [raw[0] || raw[1] / 10, raw[1] || raw[0] / 10];
            }
            const values = calendar ? periodBounds(value, calendar) : bin ? edges : (spans || stack) && carriesValue ? [mark.start, mark.end] : [value];
            for (const v of values) {
                if (!Number.isFinite(v) || (log && v === 0)) continue;
                populated = true;
                const range = log && v < 0 ? log.extent : extent;
                range[0] = Math.min(range[0], v);
                range[1] = Math.max(range[1], v);
            }
        }
        if (log) logs.set(key, log);
        // Filtering the final segment must not expand the visible shares to 100%.
        extents.set(key, carriesValue && stack?.mode === 'normalize' ? [0, 1] : extent);
        if (carriesValue && (stack?.mode === 'normalize' || (populated && (stack || bars || spec.mark === 'area')))) {
            modes.set(key, stack?.mode ?? 'none');
        }
        if (distinct) positions.set(key, distinct);
    }
    if (!local) for (const leaf of layout.leaves) {
        if (leaf.kind !== 'continuous') continue;
        const key = keyOf(leaf), stacked = stackPrefix + key;
        if (stackPrefix && extents.has(key) && extents.has(stacked)) {
            // Only a mixed axis needs separate tick strips. Facets with matching
            // units still share the requested extent and respond to the same zoom.
            for (const target of byLeaf.get(leaf) ?? []) targets.push(target);
        } else targets.push({ leaf, key: extents.has(stacked) ? stacked : key });
    }
    const hasValue = [...omissions.values()].some(counts => counts.hasValue);
    for (const { field, label, time, missing, invalid, example } of omissions.values()) {
        // Validate the whole shelf once. An exported cell may contain only the
        // empty measure of an otherwise usable sheet.
        if (!imageCell && !hasValue && invalid) {
            throw new Error(time ? `Time field ${label} returned a value that is not a date: ${String(example)}`
                : `Continuous field ${label} returned a value that is not a number: ${String(example)}`);
        }
        if (missing) warnings.push({ code: 'axis-value-omitted', axis, field, label, reason: 'missing', count: missing });
        if (invalid) warnings.push({ code: 'axis-value-omitted', axis, field, label, reason: time ? 'invalid-date' : 'invalid-number', count: invalid });
    }
    for (const [key, log] of logs) {
        const options = settings(log.id);
        // A maximum at or below zero excludes positives. A negative minimum alone
        // does not: mixed data and other measures sharing the shelf still prefer positives.
        const noPositive = extents.get(key)![1] === -Infinity;
        const negative = (options?.max !== undefined && options.max <= 0)
            || (noPositive && log.extent[1] !== -Infinity && (options?.min === undefined || options.min < 0));
        if (negative) extents.set(key, log.extent);
        for (const reason of ['zero', negative ? 'positive' : 'negative'] as const) {
            if (log[reason]) warnings.push({ code: 'log-axis-omitted', axis, field: log.field, label: log.label, reason, count: log[reason] });
        }
    }
    return () => { for (const { leaf, key, pane } of targets) {
        const options = settings(leaf.branch.position!.id);
        const time = leaf.branch.position!.scale === 'time';
        let [min, max] = extents.get(key) ?? [0, 1];
        const empty = min > max || omissions.get(leaf.branch.position!.id)?.hasValue === false;
        if (min > max) {
            const negativeLog = options?.type === 'log' && options.max !== undefined && options.max <= 0;
            [min, max] = time ? [0, 86_400_000] : negativeLog ? [-1, 0] : [0, 1];
        }
        // Equal input values produce one zero-width interval. Leave room around its position.
        if (leaf.branch.position!.scale === 'bin' && min === max) {
            const pad = Math.abs(min) * .05 || .5;
            min -= pad;
            max += pad;
        }
        const type = time ? undefined : options?.type;
        const negative = type === 'log' && min < 0;
        const nearest = negative ? -max : min;
        // Pad the outside positions by half a step. On a non-linear box axis
        // measure gaps after projection so equally spaced decades get equal room.
        const { to, from } = warp(boxes ? type : undefined, min);
        const sorted = [...positions.get(key) ?? []].filter(v => type !== 'log' || (negative ? v < 0 : v > 0)).sort((a, b) => a - b);
        let step: number | undefined;
        if (boxes && sorted.length > 1) {
            // Box widths encode Size, not the distance between neighbours. Use
            // the average projected gap so a close pair (even float noise)
            // cannot collapse every distribution. Centers stay at their values.
            step = (to(sorted[sorted.length - 1]) - to(sorted[0])) / (sorted.length - 1);
        } else {
            for (let i = 1; i < sorted.length; i++) step = Math.min(step ?? Infinity, to(sorted[i]) - to(sorted[i - 1]));
        }
        // A lone group offset from zero needs space on both sides as well as
        // a finite step to keep the combined width of its boxes inside that space.
        if (boxes && sorted.length === 1 && min < max && !time) step = to(max) - to(min);
        // A lone numeric group needs padding, but has no measured gap to use as its width.
        const padding = step ?? (boxes && sorted.length === 1 && min === max && !time ? 1 : 0);
        if (padding) { min = from(to(min) - padding / 2); max = from(to(max) + padding / 2); }
        const output = axisOutput(axis, leaf.size, options?.range);
        // A range can reverse, collapse or extend far beyond its pane. Keep
        // the amount of tick work proportional to the available screen space.
        const span = output ? Math.abs(output.span) : leaf.size - metrics.scalePadStart - metrics.scalePadEnd;
        const pixels = Math.min(leaf.size, span);
        // Pad narrow bars in screen space. A lone date is centered by the time scale.
        const narrowWidth = narrowWidths.get(key);
        if (pixels > 0 && narrowWidth !== undefined && (!time || min !== max) && (type !== 'log' || (min !== 0 && max !== 0))) {
            const { to, from } = warp(type, min);
            const lo = to(min), hi = to(max);
            // Vega reserves five pixels at each end of a custom continuous
            // date range. Keep fitted panes and singular spans finite.
            const width = output && time ? 2 * metrics.aggregateBarWidth : Math.min(span / 2, narrowWidth);
            const pad = lo === hi ? (type === 'log' ? 1 : Math.abs(lo) || 1) / 10
                : span === width ? 0 : (hi - lo) * width / (2 * (span - width));
            const start = from(lo - pad), end = from(hi + pad);
            if (Number.isFinite(start) && Number.isFinite(end) && (!time || (Math.abs(start) <= 8.64e15 && Math.abs(end) <= 8.64e15))) [min, max] = [start, end];
        }
        // Ends of the range set by hand win over the data.
        const valid = (v: number) => Number.isFinite(v) && (!time || Number.isFinite(new Date(v).getTime()));
        const hasMin = options?.min !== undefined && valid(options.min);
        const hasMax = options?.max !== undefined && valid(options.max);
        const fixed = hasMin || hasMax;
        const mode = modes.get(key);
        const zeroPile = !time && mode && mode !== 'normalize' && (!type || type === 'linear') && min === 0 && max === 0;
        if (hasMin) min = options!.min!;
        if (hasMax) max = options!.max!;
        // Preserve a pair of descending bounds. When a single bound excludes all
        // points, keep a one-day window on its open side where representable.
        if (time && fixed) {
            if (!hasMin && min >= max) min = Math.max(-8.64e15, max - 86_400_000);
            if (!hasMax && min >= max) max = Math.min(8.64e15, min + 86_400_000);
        }
        // The two settings address the start and end of the axis. Either
        // can pass the other, including when the other end comes from data.
        // Never infer a reversal from a fallback extent or across log zero.
        const descending = min > max && fixed && (!empty || (hasMin && hasMax)) && (type !== 'log' || min < 0 || max > 0);
        if (!descending && type === 'log') {
            // Apply the same padding to both signs, working in increasing magnitudes.
            if (negative) [min, max] = [-max, -min];
            if (min > 0 && min >= max && (negative ? options?.max : options?.min) !== undefined) max = min * 10;
            if (!(max > 0)) max = 1;
            // When a bound crosses zero, leave room for at least three decades
            // without clipping a real value even closer to zero.
            if (!(min > 0)) min = nearest > 0 ? Math.min(nearest, max / 1000) : max / 1000;
            else if (min >= max) min = min === max ? max / 10 : max / 1000;
            if (negative) [min, max] = [-max, -min];
        } else if (!descending && !time && min >= max && fixed) {
            if (!hasMin) min = max - 1;
            else max = min + 1;
        }
        // Every axis carries its labels: dates from the time scale, shares in percent, other numbers as ticks.
        const ticksFor = (min: number, max: number, gap: number, least = 2) => {
            // Keep usable panes and their scales, but do not label a fallback range as real data.
            if (empty && !original?.ticks.length && !(hasMin && hasMax)) return { domain: [min, min === max ? min + 1 : max] as [number, number], ticks: [], labels: [] };
            if (time) return timeScale(min, max, pixels, gap, format, leaf.branch.position!.timeUnit);
            // Generate numeric ticks on an increasing interval, then order
            // them as painted so label thinning works in both directions.
            // Zero-only stacks keep one tick and an invertible domain for zooming.
            const middle = zeroPile && !fixed && min === max;
            const low = Math.min(min, max), high = Math.max(min, max);
            const scale = tickScale(middle ? -1 : low, middle ? 1 : high, pixels, gap, least);
            if (middle) scale.ticks = [0];
            if (type === 'log') scale.ticks = logTicks(low, high, Math.max(2, Math.floor(pixels / gap))) ?? scale.ticks;
            if (min > max) {
                scale.domain.reverse();
                scale.ticks.reverse();
            }
            scale.labels = mode === 'normalize' ? scale.ticks.map(format.share) : format.ticks(scale.ticks);
            return scale;
        };
        // The work budget is capped at the slot size. Actual label spacing
        // still depends on the full output span before clipping.
        const at = (scale: { domain: [number, number] }, tick: number) => position(scale.domain, tick, type) * span;
        let gap = axis === 'x' ? (time ? 62 : 46) : 30;
        // The range the data asks for, and in its place the one the viewer zoomed or panned to.
        const id = `${axis}|${key}`;
        // An exported cell can have fewer valid positions than the original shared
        // axis. Reuse its domain and step, but choose ticks for this image's size.
        const original = inherited?.get(id);
        if (original) {
            [min, max] = original.full ?? original.domain;
            step = original.step;
        }
        const make = (spacing: number, least = 2) => ticksFor(min, max, spacing, least);
        const singleDate = original?.singleDate ?? (time && min === max && !empty ? min : undefined);
        const full = make(gap).domain;
        const zoomed = zoom?.[id];
        if (zoomed && zoomed.every(valid) && acceptsRange(zoomed, full, type)) [min, max] = zoomed;
        let scale = make(gap);
        // Labels along a horizontal axis must not run into each other. A format that writes long labels gets fewer ticks.
        for (let round = 0; axis === 'x' && round < 3 && scale.ticks.length > 1; round++) {
            const widest = Math.max(...scale.labels!.map(label => textWidth(label, 10)));
            // The two closest ticks decide; on an axis that is not linear they are not the first two.
            const spacing = Math.min(...scale.ticks.slice(1).map((tick, i) => at(scale, tick) - at(scale, scale.ticks[i])));
            if (widest + 10 <= spacing) break;
            // Where even two steps are too many, one step keeps a label at each end of the range.
            scale = make(gap = Math.max(gap * 1.5, widest + 14), 1);
        }
        if (output) {
            // A tick outside this slot must not draw in the next facet. On
            // a collapsed range one tick suffices at the common coordinate.
            const inPane = (tick: number, i: number) => {
                const pixel = output.start + position(scale.domain, tick, type) * output.span;
                return pixel >= 0 && pixel <= leaf.size && (output.span !== 0 || i === 0);
            };
            // A small visible slice can fall between two consecutive ticks.
            // Generate labels for that slice without changing the scale used by
            // marks, zoom and exports or allocating ticks outside the viewport.
            if (!empty && output.span !== 0 && !scale.ticks.some(inPane)) {
                const a = -output.start / output.span, b = (leaf.size - output.start) / output.span;
                const low = Math.max(0, Math.min(a, b)), high = Math.min(1, Math.max(a, b));
                if (low < high) {
                    const first = valueAt(scale.domain, low, type), last = valueAt(scale.domain, high, type);
                    if (first !== last && valid(first) && valid(last)) {
                        const local = ticksFor(first, last, gap);
                        scale.ticks = local.ticks;
                        scale.labels = local.labels;
                    }
                }
            }
            const visible = scale.ticks.map(inPane);
            scale.labels = scale.labels?.filter((_, i) => visible[i]);
            scale.ticks = scale.ticks.filter((_, i) => visible[i]);
        }
        // In a slot too narrow even for that, a label that would run into the one before it is left blank. Its tick stays.
        // The same goes for a vertical axis whose ticks crowd together, as near the start of a square root axis.
        if (scale.labels && (axis === 'x' || type || output)) {
            let free = -Infinity;
            scale.labels = scale.labels.map((label, i) => {
                const center = at(scale, scale.ticks[i]), half = axis === 'x' ? textWidth(label, 10) / 2 : 5;
                if (center - half < free) return '';
                free = center + half + (axis === 'x' ? 6 : 2);
                return label;
            });
        }
        const target = pane ? (pane[slot] = { ...leaf }) : leaf;
        target.scale = { ...scale, step, key: id, full, ...(type && type !== 'linear' ? { type } : {}), ...(fixed ? { fixed } : {}) };
        if (output) target.scale.output = output;
        if (singleDate !== undefined) target.scale.singleDate = singleDate;
        if (axis === 'y' && plan.spec.mark === 'text' && leaf.branch.position!.scale === 'bin') target.scale.balancedInsets = true;
    } };
}

// The range of a continuous channel: the extent of the data, with the ends set by hand in their place.
function continuousRange(field: FieldInstance, extent: [number, number], options?: ScaleOptions, size = false): { domain?: [number, number]; type?: ScaleOptions['type']; fixed?: boolean } {
    const fixed = options?.min !== undefined || options?.max !== undefined;
    let [low, high] = extent[0] <= extent[1] ? extent : [NaN, NaN];
    // Specifying only the upper size bound leaves the natural zero baseline in place.
    if (size && (fixed || field.scale === 'bin') && options?.type !== 'log') {
        low = Math.min(0, low);
        high = Math.max(0, high);
    }
    if (options?.min !== undefined) low = options.min;
    if (options?.max !== undefined) high = options.max;
    const type = field.scale !== 'time' && options?.type && options.type !== 'linear' ? options.type : undefined;
    // A log range needs a positive start.
    if (type === 'log' && !(low > 0) && high > 0) low = high / 1000;
    // A manual bound can pass the far end of the data. Keep that reversed domain
    // distinct from the invalid extent of an entirely missing field.
    const valid = Number.isFinite(low) && Number.isFinite(high) && (type !== 'log' || (low < 0 ? high < 0 : low > 0 && high > 0));
    return { domain: valid ? [low, high] : undefined, ...(type ? { type } : {}), ...(fixed ? { fixed } : {}) };
}

function keepMissingStyle(mark: WorksheetSpec['mark'], x?: FieldInstance, y?: FieldInstance) {
    if (mark !== 'bar') return mark === 'line' || mark === 'area' || mark === 'trail' || mark === 'boxplot';
    // Match the host's keepBarsWithoutValue for an unbinned category multiplied by a quantity.
    if (!x || !y || x.scale === 'bin' || y.scale === 'bin' || x.display === y.display) return false;
    return (x.display === 'continuous' ? x : y).scale !== 'time';
}

const missingBin = (record: Row, row: AxisBranch, column: AxisBranch) =>
    (row.position?.scale === 'bin' && !isBin(record[row.position.field]))
    || (column.position?.scale === 'bin' && !isBin(record[column.position.field]));

// One shared legend per channel, or one labelled block per populated facet.
// Pane order follows the drawn rows and columns, not the query's return order.
function buildLegends(plan: Plan, panes: Pane[], colors: Value[], colorScale: ColorScale | undefined, channels: WorksheetModel['channels'], format: Format) {
    const { spec } = plan;
    const blocks: LegendBlock[] = [];
    let height = 0;
    const facets = (pane: Pane) => [pane.row, pane.column].flatMap((group, i) => {
        const labels = group.path.map(({ instanceId, value }) => {
            const field = spec.instances[instanceId];
            return `${field.label} = ${memberLabel(field, value, format)}`;
        });
        const branches = i === 0 ? plan.rows : plan.columns;
        if (branches.length > 1 && group.branch.position) labels.push(group.branch.position.label);
        return labels;
    });
    const add = (pane: Pane | undefined, block: Omit<LegendBlock, 'facets' | 'offset'>) => {
        const lines = pane ? facets(pane) : [];
        block.height += legendFacetHeight * lines.length;
        const view = pane && spec.views?.[pane.row.branch.order]?.[pane.column.branch.order];
        blocks.push({ ...block, ...(view && { mark: view.mark }), offset: height, facets: lines });
        height += block.height;
    };
    const labels = (field: FieldInstance, values: number[]) => field.scale === 'time' ? values.map(v => timeLabel(v, field.timeUnit, format)) : format.ticks(values);
    let ordered: Pane[] | undefined;
    let sharedColors: LegendBlock['entries'] | undefined;
    for (const channel of ['color', 'size', 'opacity', 'shape'] as const) {
        const id = spec[channel];
        if (!id) continue;
        const field = spec.instances[id], title = field.label;
        const scopes = spec.scales?.[channel]?.independent
            ? ordered ??= [...panes].sort((a, b) => a.row.index - b.row.index || a.column.index - b.column.index)
            : [undefined];
        for (const pane of scopes) {
            if (pane && channel === 'shape' && !viewSpec(spec, pane.row.branch, pane.column.branch).shape) continue;
            const list = (entries: LegendBlock['entries'], sizeScale?: ChannelScale) => {
                const step = channel === 'size' ? 22 : 18;
                if (entries.length) add(pane, { channel, title, kind: 'list', entries, step, height: legendTitleHeight + entries.length * step + 6,
                    ...(sizeScale && { sizeScale }),
                    ...(channel === 'color' && pane?.palette ? { palette: pane.palette } : {}) });
            };
            if (channel === 'color') {
                if (field.display === 'discrete') {
                    const entries = (values: Value[]) => values.map((value, level) => ({ label: memberLabel(field, value, format), level, ...(isStructured(value) && { structured: true }) }));
                    // Fixed domains apply even to absent members. Share their labels
                    // across facets, including when the whole image exceeds export limits.
                    list(pane?.members?.color ? entries(pane.members.color) : sharedColors ??= entries(colors));
                } else {
                    const scale = paneColor(colorScale, pane);
                    if (!scale || (pane && !pane.domains?.color)) continue;
                    const [low, high] = scale.domain;
                    const entries = labels(field, low === high ? [low] : [low, high]).map((label, level) => ({ label, level }));
                    // Dates with times may need a second line under the gradient.
                    const height = entries.length > 1 && rampWidth(entries) > metrics.legendMaxWidth - 24 ? 78 : 64;
                    add(pane, { channel, title, kind: 'ramp', step: 0, height, entries, colorScale: scale });
                }
                continue;
            }
            const scale = paneChannel(channel, channels[channel], pane, pane ? viewSpec(spec, pane.row.branch, pane.column.branch) : spec);
            if (scale?.members) {
                list(scale.members.map((value, i) => ({
                    label: channel === 'shape' && field.display === 'continuous' && field.scale !== 'time' && typeof value === 'number'
                        ? format.tooltipNumber(value) : memberLabel(field, value, format),
                    level: channel === 'shape' ? i : memberLevel(scale, i),
                    ...(isStructured(value) && { structured: true }),
                })), channel === 'size' ? scale : undefined);
            } else if (scale?.domain && channel !== 'shape' && (!pane || pane.domains?.[channel])) {
                if (field.scale === 'bin') {
                    // A fixed scale controls level, never membership. Preserve gaps and
                    // irregular widths by labelling only returned intervals in this scope.
                    const bins = new Map<string, readonly [number, number]>();
                    for (const scope of pane ? [pane] : panes) for (const record of scope.records) {
                        const bin = record[resultKey(field)];
                        if (isBin(bin) && !missingBin(record, scope.row.branch, scope.column.branch)) bins.set(valueKey(bin), bin);
                    }
                    list([...bins.values()].sort(compareValue).flatMap(bin => {
                        const level = levelOf(scale, bin[0], channel === 'size');
                        return Number.isFinite(level) ? [{ label: memberLabel(field, bin, format), level }] : [];
                    }));
                    continue;
                }
                const [low, high] = scale.domain;
                const samples = field.timeUnit ? periodSamples(low, high, field.timeUnit) : low === high ? [low] : [low, low / 2 + high / 2, high];
                list(labels(field, samples).map((label, i) => ({ label, level: levelOf(scale, samples[i], channel === 'size') })));
            }
        }
    }
    return { legends: blocks, legendHeight: height };
}
function rampWidth(entries: LegendBlock['entries']): number {
    return Math.max(110, entries.reduce((sum, entry) => sum + textWidth(entry.label, 10), 10));
}
export function legendWidth(blocks: LegendBlock[]): number {
    if (!blocks.length) return 0;
    let widest = metrics.legendMinWidth - 24;
    let previous: LegendBlock['entries'] | undefined;
    for (const block of blocks) {
        widest = Math.max(widest, textWidth(block.title, metrics.fontSize, 600));
        for (const label of block.facets) widest = Math.max(widest, textWidth(label));
        if (block.entries === previous) continue;
        previous = block.entries;
        if (block.kind === 'ramp') {
            widest = Math.max(widest, Math.min(metrics.legendMaxWidth - 24, rampWidth(block.entries)));
            for (const entry of block.entries) widest = Math.max(widest, textWidth(entry.label, 10));
        } else {
            const gutter = block.channel === 'size' ? 26 : 18;
            for (const entry of block.entries) widest = Math.max(widest, textWidth(entry.label) + gutter);
        }
    }
    return Math.ceil(widest + 24);
}

function buildFrame(rows: AxisLayout, columns: AxisLayout, panes: Pane[], spec: WorksheetSpec, right: number, format: Format, headerBudget?: number): Frame {
    const pad = metrics.headerPadding * 2;
    const widest = (layout: AxisLayout, level: number) => layout.levels[level].reduce((width, span) =>
        Math.max(width, textWidth(memberLabel(spec.instances[span.part.instanceId], span.part.value, format))), 0);
    const rowHeaderWidths = rows.levels.map((_, level) => Math.min(metrics.headerMaxWidth,
        Math.max(metrics.headerMinWidth, Math.ceil(Math.max(widest(rows, level), textWidth(rows.captions[level], metrics.fontSize, 600)) + pad))));
    // Deep row headers must not push the marks out of a narrow window. Over budget, every level
    // gives up width in proportion and its labels are cut with an ellipsis; no level is dropped.
    const headerTotal = rowHeaderWidths.reduce((a, b) => a + b, 0);
    if (headerBudget && headerTotal > headerBudget) {
        const floor = metrics.headerMinWidth / 2;
        const scale = Math.max(headerBudget, floor * rowHeaderWidths.length) / headerTotal;
        rowHeaderWidths.forEach((width, level) => { rowHeaderWidths[level] = Math.max(floor, Math.floor(width * scale)); });
    }
    let tickWidth = 0;
    const measureTicks = ({ scale }: AxisLeaf) => scale?.ticks.forEach((t, i) => {
        tickWidth = Math.max(tickWidth, textWidth(scale.labels?.[i] ?? format.tick(t), 10));
    });
    rows.leaves.forEach(measureTicks);
    for (const pane of panes) if (pane.yAxis) measureTicks(pane.yAxis);
    const yAxisWidth = rows.leaves.some(leaf => leaf.kind === 'continuous') ? Math.ceil(tickWidth) + 30 : 0;
    const inner = columns.levels.length - 1;
    const innerWidth = inner >= 0 ? widest(columns, inner) : 0;
    const member = columns.leaves.find(leaf => leaf.kind === 'band' && leaf.path.length === inner + 1);
    const rotateColumnLabels = Boolean(member) && innerWidth + 8 > bandStep(columns, member!);
    const columnHeaderHeights = columns.levels.map((_, level) => rotateColumnLabels && level === inner ? Math.ceil(Math.min(innerWidth, metrics.rotatedLabelMax)) + 10 : metrics.headerHeight);
    const columnCaptionHeight = columns.levels.length ? metrics.captionHeight : 0;
    // With a value axis on the rows, the member names of the innermost column field read better under the marks.
    const valueAxisOnRows = rows.leaves.some(leaf => leaf.kind === 'continuous');
    const membersOnly = columns.leaves.length > 0 && columns.leaves.every(leaf => leaf.kind === 'band' && leaf.path.length === inner + 1);
    const atBottom = membersOnly && (spec.innerColumnHeader ? spec.innerColumnHeader === 'bottom' : valueAxisOnRows);
    const bottomHeaderHeight = atBottom ? columnHeaderHeights[inner] : 0;
    const top = Math.max(rows.levels.length ? metrics.captionHeight : 0, columnCaptionHeight + columnHeaderHeights.reduce((a, b) => a + b, 0) - bottomHeaderHeight);
    return {
        left: rowHeaderWidths.reduce((a, b) => a + b, 0) + yAxisWidth,
        top,
        bottom: columns.leaves.some(leaf => leaf.kind === 'continuous') ? metrics.xAxisHeight : bottomHeaderHeight,
        right, bottomHeaderHeight,
        rowHeaderWidths, columnHeaderHeights, rotateColumnLabels, columnCaptionHeight, yAxisWidth,
    };
}

/** Ranges that replace what the data asks for, by the key of the axis scale. */
export type Zoom = Readonly<Record<string, readonly [number, number]>>;

// A fitted sheet that reserved scrollbar space needs its full height back
// for images. Build that layout only on the first export, across formats.
const fittedImages = new WeakMap<WorksheetModel, () => WorksheetModel>();
export function imageModel(model: WorksheetModel): WorksheetModel {
    return fittedImages.get(model)?.() ?? model;
}

/**
 * Builds the axis layouts and sparse panes. The members under a header are the union of
 * what occurs anywhere along the other axis, so a pane without a record for some member
 * still leaves that member's slot empty. Absent intersections allocate no pane.
 * With spec.fit and a target size, leaf steps are scaled so the sheet fills the target.
 * A fitted height reserves target.scrollbar pixels when the sheet exceeds target.width.
 * The fitted width uses the client width, already excluding any vertical scrollbar.
 * With spec.stretch, the target is the window the sheet scrolls in: continuous slots share what the
 * member steps leave of it, and target.scrollbar is the thickness of a scroll bar, which takes
 * its room from the other direction when the sheet does not fit.
 * target.headerWidth caps the total width of the row headers. target.font is the font texts are measured in.
 * formats says how numbers, dates and the sheet's own words are written; the labels built here already follow it.
 * zoom replaces the range of the axes it names; marks outside a zoomed range are cut off at the edge of their pane.
 */
export function buildModel(plan: Plan, results: Map<string, Row[]>, target?: {
    width: number; height: number; headerWidth?: number; font?: string; scrollbar?: number;
    boxSource?: WorksheetModel; imageCell?: boolean; imageSteps?: ReadonlyMap<string, number>;
}, formats?: Formats, zoom?: Zoom): WorksheetModel {
    const { spec } = plan;
    setFont(target?.font);
    // Inspect only fields that contain a bracketed string, once per sheet. Keep the shared format untouched.
    const structured = new Map<string, boolean>();
    let tasks: string[] | undefined;
    const format: Format = {
        ...resolveFormats(formats),
        hasStructuredMembers(key) {
            if (!structured.has(key)) {
                const domain = spec.color && resultKey(spec.instances[spec.color]) === key ? plan.colorMapping?.domain : undefined;
                tasks ??= [...new Set(plan.bindings.map(binding => binding.taskId))];
                structured.set(key, domain?.some(isStructured) || tasks.some(id => results.get(id)?.some(row => isStructured(row[key]))));
            }
            return structured.get(key)!;
        },
    };
    const rowDrafts = new Map<string, LeafDraft>();
    const columnDrafts = new Map<string, LeafDraft>();
    const cells = new Map<string, { row: string; column: string; items: CellItem[] }>();
    const omissions = { x: new Map<string, AxisCounts>(), y: new Map<string, AxisCounts>() };
    // Text with no position reads as a list. Give each result a line in query order
    // without adding a field to the query, headers or selection predicates.
    const list = spec.mark === 'text' && spec.rows.kind === 'empty' && spec.columns.kind === 'empty';
    // A null style is valid on a path, a box or a bar of categories. Other
    // marks can still contribute to a stack before Vega filters them out.
    const binChannels = (['size', 'opacity'] as const).flatMap(channel => {
        const id = spec[channel], field = id && spec.instances[id];
        return field && field.display === 'continuous' && field.scale === 'bin' ? [{ channel, key: resultKey(field) }] : [];
    });
    const stackOnly = new Map<string, CellItem[]>();
    for (const binding of plan.bindings) {
        const x = binding.column.position, y = binding.row.position;
        const view = viewSpec(spec, binding.row, binding.column);
        const keep = keepMissingStyle(view.mark, x, y);
        const stack = binChannels.length && !keep && (view.mark === 'arc' || cartesianStack(view, x, y));
        const boxX = spec.mark === 'boxplot' && x?.display === 'continuous' ? x : undefined;
        const boxY = spec.mark === 'boxplot' && y?.display === 'continuous' ? y : undefined;
        for (const record of results.get(binding.taskId) ?? []) {
            let hidden = false, malformed = false;
            for (const { channel, key } of binChannels) {
                const value = record[key];
                if (value != null) malformed ||= !isBin(value);
                else if (!keep && !(channel === 'size' && (view.mark === 'rect' || view.mark === 'arc'))) hidden = true;
            }
            if (malformed || (hidden && !stack)) continue;
            // Filter before collecting either local or shared slots. An empty distribution takes no space.
            const badX = boxX && !Number.isFinite(positionValue(boxX, record));
            const badY = boxY && !Number.isFinite(positionValue(boxY, record));
            if (badX || badY) {
                if (badX) omit(countsFor(omissions.x, boxX), record[resultKey(boxX)]);
                if (badY) omit(countsFor(omissions.y, boxY), record[resultKey(boxY)]);
                // Keep a repeated measure's axis and title even if its distribution is empty.
                // Do not introduce an empty category, pane, legend entry or mark.
                if (x?.display === 'continuous' && plan.columns.length > 1) {
                    const column = draft('column', binding.column, record);
                    columnDrafts.set(column.id, column);
                }
                if (y?.display === 'continuous' && plan.rows.length > 1) {
                    const row = draft('row', binding.row, record);
                    rowDrafts.set(row.id, row);
                }
                continue;
            }
            const row = draft('row', binding.row, record);
            if (list) row.id += ':' + rowDrafts.size;
            const column = draft('column', binding.column, record);
            const id = JSON.stringify([row.groupId, column.groupId]);
            if (hidden) {
                const skipped = stackOnly.get(id) ?? [];
                skipped.push({ record, row: row.id, column: column.id });
                stackOnly.set(id, skipped);
                continue;
            }
            if (!rowDrafts.has(row.id)) rowDrafts.set(row.id, row);
            if (!columnDrafts.has(column.id)) columnDrafts.set(column.id, column);
            let cell = cells.get(id);
            if (!cell) cells.set(id, cell = { row: row.groupId, column: column.groupId, items: [] });
            cell.items.push({ record, row: row.id, column: column.id });
        }
    }
    const direction = spec.sort === 'descending' ? -1 : 1;
    const ranks = new Map(Object.entries(spec.order ?? {}).filter(([, order]) => Array.isArray(order))
        .map(([id, order]) => [id, new Map((order as Value[]).map((value, index) => [valueKey(value), index]))]));
    // Values that order members by a measure, per field and per parent path.
    const parentKey = (id: string, parent: { instanceId: string; value: Value }[]) => JSON.stringify([id, parent.map(p => [p.instanceId, typed(p.value)])]);
    const measured = new Map<string, Map<string, number | bigint>>();
    for (const ranking of plan.rankings) for (const record of results.get(ranking.taskId) ?? []) {
        const key = parentKey(ranking.instanceId, ranking.parents.map(p => ({ instanceId: p.id, value: record[p.field] as Value })));
        const value = rankingValue(record[resultKey(ranking.by)], positionValue(ranking.by, record));
        if (value === undefined) continue;
        let values = measured.get(key);
        if (!values) measured.set(key, values = new Map());
        values.set(valueKey(record[spec.instances[ranking.instanceId].field]), value);
    }
    const byMeasure = new Map(plan.rankings.map(r => [r.instanceId, r.direction === 'descending' ? -1 : 1]));
    const compare: MemberCompare = (id, a, b, parent) => {
        const sign = byMeasure.get(id);
        if (sign) {
            const values = measured.get(parentKey(id, parent));
            const va = values?.get(valueKey(a)), vb = values?.get(valueKey(b));
            // A member without a value comes last whichever way the rest runs. Equal values fall back to value order.
            if (va === undefined || vb === undefined) return va !== undefined ? -1 : vb !== undefined ? 1 : compareValue(a, b);
            return va < vb ? -sign : va > vb ? sign : compareValue(a, b);
        }
        const order = spec.order?.[id];
        const rank = ranks.get(id);
        if (!rank) return compareValue(a, b) * (order ? (order === 'descending' ? -1 : 1) : direction);
        // Listed members come first in list order, the rest follow by value.
        const ra = rank.get(valueKey(a)), rb = rank.get(valueKey(b));
        return ra !== undefined && rb !== undefined ? ra - rb : ra !== undefined ? -1 : rb !== undefined ? 1 : compareValue(a, b);
    };
    const sizes = leafSizes(spec);
    const single = spec.rows.kind === 'empty' && spec.columns.kind === 'empty' ? viewSpec(spec, plan.rows[0], plan.columns[0]) : undefined;
    const symbols = single && ['point', 'circle', 'line', 'tick'].includes(single.mark) ? single : undefined;
    const sizeRange = symbols?.size && symbols.scales?.size?.range;
    if (symbols && sizeRange) {
        // Points use area, whereas a lone line uses its stroke width as the dot's diameter.
        // Leave room for the outline. Bound automatic growth as for standalone labels.
        const max = Math.max(1, ...sizeRange);
        const diameter = symbols.mark === 'line' || symbols.mark === 'tick' ? max : Math.sqrt(max);
        const side = Math.min(1024, Math.ceil(diameter) + 4);
        if (spec.band?.height === undefined) sizes.row.band = Math.max(sizes.row.band, side);
        if (symbols.mark !== 'tick' && spec.band?.width === undefined) sizes.column.band = Math.max(sizes.column.band, side);
    }
    // Give a standalone value enough room for the actual formatted label in
    // the full export as well as the scrolling viewport. Respect explicit widths.
    if (list && spec.text) {
        const f = spec.instances[spec.text];
        const font = spec.size ? Math.max(24, ...(spec.scales?.size?.range ?? [])) : metrics.fontSize;
        if (spec.band?.height === undefined) sizes.row.band = Math.max(sizes.row.band, Math.ceil(font * 1.2) + 4);
        // Keep a long paragraph from stretching the whole list past image
        // limits. The original value stays in the tooltip and source records.
        const maxListWidth = 1024;
        if (spec.band?.width === undefined) for (const cell of cells.values()) for (const { record } of cell.items) {
            if (sizes.column.band >= maxListWidth) break;
            const value = record[resultKey(f)];
            if (value == null) continue;
            const label = f.display === 'continuous' && typeof value === 'number'
                ? format.number(value) : memberLabel(f, value as Value, format);
            sizes.column.band = Math.max(sizes.column.band, Math.min(maxListWidth, Math.ceil(textWidth(label, font)) + 10));
        }
    }
    const warnings: WorksheetWarning[] = [];
    const rows = buildAxis('row', [...rowDrafts.values()], compare, sizes.row, plan, warnings);
    const columns = buildAxis('column', [...columnDrafts.values()], compare, sizes.column, plan, warnings);
    const rowIndex = new Map(rows.leaves.map(leaf => [leaf.id, leaf.index]));
    const columnIndex = new Map(columns.leaves.map(leaf => [leaf.id, leaf.index]));
    const rowGroups = new Map(rows.groups.map(group => [group.id, group]));
    const columnGroups = new Map(columns.groups.map(group => [group.id, group]));

    const panes: Pane[] = [];
    const paneIndex = new Map<string, Pane>();
    const colors = new Map<string, Value>();
    const color = spec.color ? spec.instances[spec.color] : undefined;
    const extent: [number, number] = [Infinity, -Infinity];
    // Size, opacity and shape span the complete result too, so a mark keeps its look when the window moves.
    // In a repeated box plot an entire category can be missing for just one measure.
    // A cell export must use the same visual scales and slot positions as the full sheet.
    const source = target?.boxSource;
    const channels: WorksheetModel['channels'] = {};
    const spans = (['size', 'opacity', 'shape'] as const).flatMap(channel => {
        const field = spec[channel] ? spec.instances[spec[channel]!] : undefined;
        return field ? [{ channel, field, discrete: channel === 'shape' || field.display === 'discrete', members: new Map<string, Value>(), domain: [Infinity, -Infinity] as [number, number] }] : [];
    });
    const binned = [...plan.rows, ...plan.columns].some(branch => branch.position?.scale === 'bin');
    for (const cell of cells.values()) for (const { record } of cell.items) {
        if (binned && missingBin(record, rowGroups.get(cell.row)!.branch, columnGroups.get(cell.column)!.branch)) continue;
        for (const span of spans) {
            const raw = record[resultKey(span.field)];
            if (span.discrete) span.members.set(valueKey(raw), raw);
            else {
                const value = channelValue(span.field, record);
                if (Number.isFinite(value)) { span.domain[0] = Math.min(span.domain[0], value); span.domain[1] = Math.max(span.domain[1], value); }
            }
        }
        if (color && (color.display === 'discrete' || spec.mark === 'boxplot')) colors.set(valueKey(record[color.field]), record[color.field]);
        if (color?.display === 'continuous') {
            const value = colorValue(color, record);
            if (Number.isFinite(value)) { extent[0] = Math.min(extent[0], value); extent[1] = Math.max(extent[1], value); }
        }
    }
    const categoryOrder = categoryComparator(spec);
    const members = [...colors.values()].sort(spec.mark === 'arc' && color ? (a, b) => polarOrder(color, a, b) : categoryOrder);
    const mapping = plan.colorMapping;
    const palette = source?.colors ?? (color?.display === 'discrete' ? mapping?.domain ?? members : []);
    for (const span of spans) {
        const options = span.channel === 'shape' ? undefined : spec.scales?.[span.channel];
        const scale: ChannelScale = span.discrete ? { field: span.field, members: options?.members ? orderedMembers(options.members, span.members) : [...span.members.values()].sort(categoryOrder) }
            : { field: span.field, ...continuousRange(span.field, span.domain, options, span.channel === 'size' && span.field.scale !== 'time') };
        if (options?.range) scale.range = options.range;
        if (span.field.scale === 'bin' && scale.fixed && span.channel === 'opacity') scale.extrapolate = 'both';
        if (scale.members?.length || scale.domain) channels[span.channel] = scale;
    }
    if (source) Object.assign(channels, source.channels);
    let slots = source?.boxSlots;
    let boxSlotCount = source?.boxSlotCount ?? 0;
    const centers = new Map<string, Center>();
    const hiddenArcs = new Set<PaneMark>();
    for (const [id, cell] of cells) {
        const row = rowGroups.get(cell.row)!;
        const column = columnGroups.get(cell.column)!;
        const view = viewSpec(spec, row.branch, column.branch);
        const skipped = stackOnly.get(id);
        const items = skipped ? cell.items.concat(skipped) : cell.items;
        let marks = paneMarks(items, row.branch, column.branch, view, rowIndex, columnIndex, centers, slots);
        if (skipped) {
            const hidden = new Set(skipped.map(item => item.record));
            marks = marks.filter(mark => {
                if (!hidden.has(mark.record)) return true;
                if (view.mark === 'arc' && mark.row !== undefined && mark.column !== undefined) hiddenArcs.add(mark);
                return false;
            });
        }
        if (spec.mark === 'boxplot') for (const mark of marks) boxSlotCount = Math.max(boxSlotCount, mark.slot?.[1] ?? 1);
        const pane: Pane = { id, row, column, records: marks.map(mark => mark.record), marks, xDomain: [0, 1], yDomain: [0, 1] };
        panes.push(pane);
        paneIndex.set(id, pane);
    }
    // Intervals were centered at zero until the largest pile was known.
    for (const { half, panes } of centers.values()) for (const marks of panes) for (const mark of marks) {
        mark.start += half;
        mark.end += half;
    }
    const floors = leafFloors(spec);
    if (boxSlotCount > 0 && rows.leaves.length && columns.leaves.length) {
        // Give dense groups room in the default layout. Explicit band sizes and fit requests still win.
        const flat = valueAxis('boxplot', columns.leaves[0].branch.position, rows.leaves[0].branch.position) === 'x';
        const axis = flat ? rows : columns;
        const slot = spec.size ? metrics.sizedBoxSlotMin : metrics.boxSlotMin;
        const continuous = axis.leaves[0].kind === 'continuous';
        if (!source) {
            // Never shift singletons away from their coordinates. For a
            // dimension with multiple series allow gaps, but keep at least
            // half of the densest member's slots occupied. A continuous axis
            // would multiply those gaps by every distinct position.
            const capacity = continuous || boxSlotCount === 1 ? boxSlotCount : 2 * boxSlotCount;
            slots = sharedBoxSlots(plan, panes, capacity);
            if (slots) boxSlotCount = slots.positions.size;
        }
        const dimensions = continuous ? spec.pane : spec.band;
        if ((flat ? dimensions?.height : dimensions?.width) === undefined) {
            // A continuous leaf contains multiple distributions. Allocate the same
            // minimum per position as a band and carry it through auto stretch.
            let groups = 1;
            if (continuous) {
                const { local, keyOf } = scaleGrouping(axis, plan);
                const byScale = new Map<string, Set<number>>();
                for (const pane of panes) {
                    const leaf = axis.leaves[(flat ? pane.row : pane.column).start];
                    const field = leaf.branch.position;
                    if (!field || leaf.kind !== 'continuous') continue;
                    const key = local ? pane.id : keyOf(leaf);
                    const positions = byScale.get(key) ?? new Set<number>();
                    for (const m of pane.marks) if (m.box) positions.add(positionValue(field, m.record));
                    byScale.set(key, positions);
                    groups = Math.max(groups, positions.size);
                }
            }
            const pad = continuous ? metrics.scalePadStart + metrics.scalePadEnd : 0;
            // Automatic expansion alone must not take the worksheet beyond an exportable canvas.
            const minimum = Math.min(Math.ceil(groups * boxSlotCount * slot / metrics.barFill + pad), Math.floor(16_000 / axis.leaves.length));
            if (axis.leaves[0].size < minimum) resizeAxis(axis, () => minimum);
            const key = flat ? 'row' : 'column';
            if (continuous) floors[key] = Math.max(floors[key], minimum);
        }
    }
    const scaleColumns = assignScales(columns, 'x', panes, plan, format, warnings, omissions.x, zoom, source?.columns, target?.imageCell);
    const scaleRows = assignScales(rows, 'y', panes, plan, format, warnings, omissions.y, zoom, source?.rows, target?.imageCell);
    // A split image inherits the final plot geometry. Its own tick labels
    // and legend are measured outside that plot, even for very narrow cells.
    const imageSteps = target?.imageSteps;
    if (imageSteps) for (const axis of [columns, rows]) {
        resizeAxis(axis, leaf => imageSteps.get(axis.groups[leaf.group].id) ?? leaf.size);
    }
    const scales = () => { scaleColumns(); scaleRows(); };
    scales();
    // A color range comes from the complete result, like an axis range.
    const colorOptions = mapping ? { min: mapping.min, max: mapping.max, ...spec.scales?.color } : spec.scales?.color;
    const colorRange = (field: FieldInstance, values: [number, number]) => {
        // Explicit descending domains run the ramp in the opposite direction.
        if (mapping && colorOptions?.min !== undefined && colorOptions.max !== undefined && colorOptions.min > colorOptions.max) {
            const range = continuousRange(field, values, { ...colorOptions, min: colorOptions.max, max: colorOptions.min });
            range.domain?.reverse();
            return range;
        }
        return continuousRange(field, values, colorOptions);
    };
    const global = color?.display === 'continuous' ? colorRange(color, extent) : undefined;
    // Keep interior color stops only for a monotonic domain, including
    // after a chart setting replaces one of the host's endpoints.
    const orderedStops = (domain: [number, number]) => {
        if (!mapping?.stops?.length) return;
        const [first, last] = domain;
        const before = (a: number, b: number) => first < last ? a < b : a > b;
        return mapping.stops.every((x, i, all) => before(i ? all[i - 1] : first, x) && before(x, last)) ? mapping.stops : undefined;
    };
    // A dimension always runs from low to high. Only a measure diverges around zero.
    const colorScale: ColorScale | undefined = source ? source.colorScale : color && global?.domain
        ? { field: color, domain: global.domain, type: global.type, stops: orderedStops(global.domain),
            ordered: mapping?.min !== undefined || mapping?.max !== undefined,
            ...(mapping?.interpolate ? { interpolate: mapping.interpolate } : {}),
            diverging: !mapping?.interpolate && !color.dimension && color.scale !== 'time' && !global.fixed && !global.type && extent[0] < 0 && extent[1] > 0 } : undefined;
    // Use the same returned rows for independent scales and their legends.
    // A saved paint map or an explicit host domain retains its assigned colors.
    for (const channel of ['color', 'size', 'opacity', 'shape'] as const) {
        const field = spec[channel] ? spec.instances[spec[channel]!] : undefined;
        if (!spec.scales?.[channel]?.independent || !field) continue;
        for (const pane of panes) {
            if (channel === 'shape' && !viewSpec(spec, pane.row.branch, pane.column.branch).shape) continue;
            if (channel === 'shape' || field.display === 'discrete') {
                if (channel === 'color' && mapping?.domain) continue;
                if ((channel === 'size' || channel === 'opacity') && spec.scales[channel]?.members) continue;
                const members = new Map<string, Value>();
                const key = resultKey(field);
                for (const record of pane.records) {
                    if (binned && missingBin(record, pane.row.branch, pane.column.branch)) continue;
                    members.set(valueKey(record[key]), record[key]);
                }
                (pane.members ??= {})[channel] = [...members.values()].sort(spec.mark === 'arc' && channel === 'color' ? (a, b) => polarOrder(field, a, b) : categoryOrder);
                if (channel === 'color' && mapping?.sample) pane.palette = mapping.sample(members.size);
            } else {
                const own: [number, number] = [Infinity, -Infinity];
                for (const record of pane.records) {
                    if (binned && missingBin(record, pane.row.branch, pane.column.branch)) continue;
                    const value = channel === 'color' ? colorValue(field, record) : channelValue(field, record);
                    if (Number.isFinite(value)) { own[0] = Math.min(own[0], value); own[1] = Math.max(own[1], value); }
                }
                const range = (channel === 'color' ? colorRange(field, own) : continuousRange(field, own, spec.scales[channel], channel === 'size' && field.scale !== 'time')).domain;
                if (range) (pane.domains ??= {})[channel] = range;
            }
        }
    }
    const { legends, legendHeight } = buildLegends(plan, panes, palette, colorScale, channels, format);
    const fullWidth = legendWidth(legends);
    const right = Math.min(metrics.legendMaxWidth, fullWidth);
    // Reserve space between facets for their own tick labels. The first Y and last X
    // axes use the fixed strips on the edges, so these gaps never duplicate the frame.
    const localY = panes.some(pane => pane.yAxis) && columns.groups.length > 1;
    const localX = panes.some(pane => pane.xAxis) && rows.groups.length > 1;
    const measure = () => {
        const next = buildFrame(rows, columns, panes, spec, right, format, target?.headerWidth);
        if ((localY && columns.gap !== next.yAxisWidth) || (localX && rows.gap !== next.bottom)) {
            if (localY) {
                columns.gap = next.yAxisWidth;
                resizeAxis(columns, leaf => leaf.size);
            }
            if (localX) {
                rows.gap = next.bottom;
                resizeAxis(rows, leaf => leaf.size);
            }
            // Only offsets changed. Keep the ticks computed for the same slot sizes.
            for (const pane of panes) {
                if (pane.xAxis) pane.xAxis.offset = pane.column.offset;
                if (pane.yAxis) pane.yAxis.offset = pane.row.offset;
            }
        }
        return next;
    };
    let frame = measure();
    const textMinimum = spec.mark === 'text' && binned && !imageSteps ? binTextMinimum(spec, panes, columns, rows, format, channels.size, {
        x: frame.left + fullWidth, y: frame.top + frame.bottom, legendHeight, target,
    }) : undefined;
    if (textMinimum) {
        // Filled and stretched sheets can scroll once neighbouring text stops fitting.
        resizeAxis(columns, leaf => Math.max(leaf.size, textMinimum.column[leaf.index]));
        resizeAxis(rows, leaf => Math.max(leaf.size, textMinimum.row[leaf.index]));
        scales();
        frame = measure();
    }
    // Keep room for the marks when long labels need a horizontally scrolling legend.
    const plotWidth = (width: number) => width - frame.left - (width - frame.left - frame.right < metrics.slotMinWidth ? 0 : frame.right);
    const resize = target && !imageSteps;
    const fitWidth = resize && (spec.fit === 'width' || spec.fit === 'both') && columns.size > 0;
    const fitHeight = resize && (spec.fit === 'height' || spec.fit === 'both') && rows.size > 0;
    let fitBar = 0;
    // Header and axis sizes depend on the steps and the steps on what the headers leave over.
    // Two rounds settle it; the frame of the first round is kept so the second fits it exactly.
    if (fitWidth || fitHeight) for (let round = 0; round < 2; round++) {
        if (fitWidth) fitAxis(columns, plotWidth(target!.width), textMinimum?.column);
        if (fitHeight) {
            // Reserve a horizontal scrollbar only after measuring the frame.
            // A shorter scale can choose narrower Y ticks and otherwise keep
            // switching off the very scrollbar that shortened it.
            if (round === 1 && frame.left + columns.size + frame.right > target!.width + .5) {
                fitBar = Math.max(0, target!.scrollbar ?? 0);
            }
            fitAxis(rows, target!.height - fitBar - frame.top - frame.bottom, textMinimum?.row);
        }
        scales();
        if (round === 0) frame = measure();
    }
    const stretch = resize && !spec.fit ? spec.stretch : undefined;
    if (target && stretch && columns.leaves.length && rows.leaves.length) {
        const { width: windowWidth, height: windowHeight } = target;
        const pie = spec.mark === 'arc', wide = stretch !== 'height', tall = stretch !== 'width';
        // Pies are squares, so they only grow when both directions may.
        const grows = pie ? stretch === 'both' : true;
        // A sheet that does not fit one way gets a scroll bar, which takes room from the other way.
        // Whether it fits is decided on the least size, and a bar that came never goes, so this settles.
        const bar = target.scrollbar ?? 0;
        let across = false, down = false;
        const bars = () => {
            // Tick widths and therefore all gaps between facets can change after a resize.
            const least = {
                width: pie ? (grows ? columns.leaves.length * floors.column : columns.size) : leastSize(columns, wide ? floors.column : undefined, textMinimum?.column),
                height: pie ? (grows ? rows.leaves.length * floors.row : rows.size) : leastSize(rows, tall ? floors.row : undefined, textMinimum?.row),
            };
            let changed = false;
            for (let pass = 0; pass < 2; pass++) {
                if (!across && frame.left + least.width + frame.right > windowWidth - (down ? bar : 0) + .5) across = changed = true;
                if (!down && windowHeight > 0 && Math.max(frame.top + least.height + frame.bottom, legendHeight) > windowHeight - (across ? bar : 0) + .5) down = changed = true;
            }
            return changed;
        };
        const place = () => {
            const roomX = plotWidth(windowWidth - (down ? bar : 0)), roomY = windowHeight - (across ? bar : 0) - frame.top - frame.bottom;
            if (pie) {
                if (!grows) return;
                const side = Math.max(floors.column, Math.min(roomX / columns.leaves.length, roomY / rows.leaves.length));
                resizeAxis(columns, () => side);
                resizeAxis(rows, () => side);
            } else {
                if (wide) stretchAxis(columns, roomX, floors.column, textMinimum?.column);
                if (tall) stretchAxis(rows, roomY, floors.row, textMinimum?.row);
            }
            scales();
        };
        // The axis labels depend on the slot sizes and the slot sizes on the room the labels leave.
        let settled = false;
        for (let round = 0; round < 3 && !settled; round++) {
            bars();
            place();
            const next = measure();
            settled = next.left === frame.left && next.right === frame.right && next.top === frame.top && next.bottom === frame.bottom;
            frame = next;
            if (settled) settled = !bars();
        }
        // The last frame is kept and the slots are fitted to it exactly.
        if (!settled) place();
    }
    const frameWidth = frame.left + frame.right, frameHeight = frame.top + frame.bottom;
    placeBands(columns, plan, panes, warnings, frameWidth, Math.max(legendHeight, frameHeight + rows.size));
    placeBands(rows, plan, panes, warnings, frameHeight, frameWidth + columns.size);
    // The default end of a custom radial range depends on the final cell size.
    if (spec.mark === 'arc') placeArcs(spec, panes, warnings, rows, columns, hiddenArcs);
    for (const pane of panes) {
        // All these marks have the same centre. Compute their order once, after fitting,
        // so the smallest remains pickable on scroll. Leave records and query results alone.
        if (symbols) {
            const scale = paneChannel('size', channels.size, pane, symbols);
            const range = symbols.scales?.size?.range;
            const step = Math.max(3, pane.row.size * metrics.barFill);
            for (const mark of pane.marks) {
                const t = scale ? level(scale, mark.record, true) : NaN;
                mark.symbolSize = symbols.mark === 'tick' ? tickLength(step, t, range)
                    : symbolArea(t, range, symbols.mark === 'line');
            }
            if (scale) pane.marks.sort((a, b) => b.symbolSize! - a.symbolSize!);
        }
        pane.xDomain = (pane.xAxis ?? columns.leaves[pane.column.start]).scale?.domain ?? [0, 1];
        pane.yDomain = (pane.yAxis ?? rows.leaves[pane.row.start]).scale?.domain ?? [0, 1];
        // Positive log bars on a descending scale grow from the largest value.
        // Sort by painted length without changing which records belong to the pane.
        const view = viewSpec(spec, pane.row.branch, pane.column.branch);
        const x = pane.column.branch.position, y = pane.row.branch.position;
        if (view.mark === 'bar' && !cartesianStack(view, x, y)) {
            const axis = valueAxis(view.mark, x, y);
            const scale = axis === 'x' ? (pane.xAxis ?? columns.leaves[pane.column.start]).scale
                : axis === 'y' ? (pane.yAxis ?? rows.leaves[pane.row.start]).scale : undefined;
            if (scale?.type === 'log' && scale.domain[0] > scale.domain[1] && scale.domain[1] > 0) {
                pane.marks.sort((a, b) => a.end - b.end);
            }
        }
    }
    const width = frame.left + columns.size + frame.right, plotHeight = frame.top + rows.size + frame.bottom;
    warnSlotSize(columns, columnDrafts, width, width * plotHeight, warnings);
    warnSlotSize(rows, rowDrafts, plotHeight, width * plotHeight, warnings);
    const model: WorksheetModel = { plan, rows, columns, panes, paneIndex, frame, width,
        height: Math.max(plotHeight, legendHeight), colors: palette, colorScale, channels, legends, legendHeight, legendWidth: fullWidth, format, boxSlotCount, boxSlots: slots, ...(warnings.length ? { warnings } : {}) };
    if (fitBar && target) fittedImages.set(model, () => {
        const image = buildModel(plan, results, { ...target, scrollbar: 0 }, formats, zoom);
        fittedImages.set(model, () => image);
        return image;
    });
    return model;
}
