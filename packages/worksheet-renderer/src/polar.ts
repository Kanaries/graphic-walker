import { angleDomain, logBin, polarBound, polarOrder, positionedAngle } from './angle';
import { isBin, valueKey } from './keys';
import { positionValue } from './time';
import { resultKey, type AxisLayout, type FieldInstance, type Pane, type PaneMark, type WorksheetSpec, type WorksheetWarning } from './types';
import { position } from './warp';

type Coordinate = 'theta' | 'radius';
type Place = (mark: PaneMark, from: number, to: number) => void;

const cell = (m: PaneMark) => `${m.row}:${m.column}`;

function valid(field: FieldInstance, mark: PaneMark) {
    const raw = mark.record[resultKey(field)];
    if (field.scale === 'bin') return isBin(raw);
    if (field.scale === 'time') return Number.isFinite(positionValue(field, mark.record));
    if (field.display === 'discrete') return true;
    return (typeof raw === 'number' || typeof raw === 'bigint' || (typeof raw === 'string' && raw.trim() !== '')) && Number.isFinite(positionValue(field, mark.record));
}

function coordinate(spec: WorksheetSpec, axis: Coordinate) {
    const key = axis === 'theta' ? spec.angle : spec.radius;
    const across = axis === 'theta' ? spec.radius : spec.angle;
    const field = key ? spec.instances[key] : undefined;
    const other = across ? spec.instances[across] : undefined;
    const options = field ? spec.scales?.[axis] : undefined;
    const magnitude = spec.stack === 'normalize' || spec.stack === 'center';
    // A single numeric encoding stacks within each band on the other channel.
    // Two numeric encodings are independent unless explicitly stacked.
    // Without a field, equal slices partition the pie even when stacking is off.
    const stack = !positionedAngle(field) && (!options?.type || options.type === 'linear')
        && (!other || positionedAngle(other) || (magnitude && axis === 'theta'))
        && (spec.stack !== false || !field);
    // Log and unstacked nonzero scales start at the physical origin, even
    // when the scale's output range starts somewhere else.
    const zero = positionedAngle(field) ? !(field?.scale === 'time' && !field.timeUnit)
        : stack || (field?.zero !== false && options?.type !== 'log');
    return { axis, field, other, options, stack, zero, magnitude };
}

type Channel = ReturnType<typeof coordinate>;

/** Resolve output ranges only after the pane has its final size. */
export function sectorGeometry(spec: WorksheetSpec) {
    const theta = coordinate(spec, 'theta'), radial = coordinate(spec, 'radius');
    const interval = ({ options, zero }: Channel, size: number, from: number, to: number) => {
        const [low = 0, high = size] = options?.range ?? [];
        const a = !zero && from === 0 ? 0 : low + from * (high - low);
        const b = !zero && from !== 0 ? 0 : low + to * (high - low);
        return [Math.min(a, b), Math.max(a, b)];
    };
    const turn = 2 * Math.PI;
    return (mark: PaneMark, radius: number) => {
        const [r0, r1] = mark.radii ?? (spec.radius ? [mark.start, mark.end] : [0, 1]);
        const [a, b] = interval(radial, radius, r0, r1);
        const [from, to] = spec.radius && !spec.angle ? [0, turn] : interval(theta, turn, mark.start, mark.end);
        return { start: from / turn, end: to / turn, inner: Math.max(0, a), outer: Math.max(0, b) };
    };
}

// Stacks share a zero across positions. In signed data the lowest negative
// endpoint of any stack and the highest positive endpoint set the scale.
function quantities(marks: PaneMark[], channel: Channel, spec: WorksheetSpec, place: Place, hidden: ReadonlySet<PaneMark>) {
    const { field, other, axis, options, stack, zero, magnitude } = channel;
    const value = (m: PaneMark) => field ? positionValue(field, m.record) : 1;
    let low = zero ? 0 : Infinity, high = zero ? 0 : -Infinity;
    const intervals: { mark: PaneMark; from: number; to: number }[] = [];
    if (stack) {
        const groups = new Map<string, { records: PaneMark[]; total: number; signed: boolean }>();
        let maximum = 0;
        // A repeated measure has two result aliases but only one stack.
        // Different aggregates of the same column still define separate values.
        const repeated = (f?: FieldInstance) => f && f.field === other?.field && f.aggregate === other.aggregate;
        const by = other && !repeated(field) ? resultKey(other) : undefined;
        const order = [spec.color, spec.opacity].filter((id): id is string => Boolean(id))
            .map(id => spec.instances[id]).filter(f => !repeated(f)).map(f => ({ field: f, key: resultKey(f) }));
        for (const mark of marks) {
            const key = cell(mark) + (by ? ':' + valueKey(mark.record[by]) : '');
            const group = groups.get(key) ?? { records: [], total: 0, signed: false };
            const v = value(mark);
            group.records.push(mark);
            group.total += Math.abs(v);
            group.signed ||= v < 0;
            maximum = Math.max(maximum, group.total);
            groups.set(key, group);
        }
        for (const { records: group, total, signed } of groups.values()) {
            // Sort a separate list for stacking, leaving the draw order unchanged.
            if (order.length) group.sort((a, b) => {
                for (const { field, key } of order) {
                    const cmp = polarOrder(field, a.record[key], b.record[key]);
                    if (cmp) return cmp;
                }
                return 0;
            });
            let up = spec.stack === 'center' ? (maximum - total) / 2 : 0, down = 0;
            for (const mark of group) {
                const v = value(mark);
                const negative = !magnitude && v < 0;
                const from = negative ? down : up;
                const to = from + (magnitude ? Math.abs(v) : v);
                if (negative) down = to;
                else up = to;
                const divisor = spec.stack === 'normalize' && total ? total : 1;
                // A missing binned opacity is filtered after stacking. It
                // changes the cumulative endpoints but has no visible extent.
                if (hidden.has(mark)) continue;
                intervals.push({ mark, from: from / divisor, to: to / divisor });
                if (axis === 'theta') {
                    mark.angleShare = total ? Math.abs(v) / total : 0;
                    if (signed || !total) mark.magnitudeTotal = total;
                }
            }
        }
    } else {
        for (const mark of marks) intervals.push({ mark, from: 0, to: value(mark) });
    }
    for (const { from, to } of intervals) {
        low = Math.min(low, zero ? from : to, to);
        high = Math.max(high, zero ? from : to, to);
    }
    if (stack && spec.stack === 'normalize' && high > 0) high = 1;
    const domain: [number, number] = [polarBound(options?.min, low, options), polarBound(options?.max, high, options)];
    const at = (v: number) => domain[0] === domain[1] ? .5 : position(domain, v, options?.type);
    for (const { mark, from, to } of intervals) place(mark, zero ? at(from) : 0, at(to));
}

/** Resolve the two polar coordinates together. A record lacking either value
 * must not affect the other channel's domain, stack or categorical bands. */
export function placeArcs(spec: WorksheetSpec, panes: Pane[], warnings: WorksheetWarning[], rows: AxisLayout, columns: AxisLayout, hidden: ReadonlySet<PaneMark>) {
    const angle = spec.angle ? spec.instances[spec.angle] : undefined;
    const radius = spec.radius ? spec.instances[spec.radius] : undefined;
    const all: PaneMark[] = [];
    const cells = new Map<string, PaneMark[]>();
    const collect = (mark: PaneMark) => {
        if ((angle && !valid(angle, mark)) || (radius && !valid(radius, mark))) {
            mark.start = mark.end = NaN;
            return;
        }
        all.push(mark);
        const key = cell(mark);
        const group = cells.get(key) ?? [];
        group.push(mark);
        cells.set(key, group);
    };
    for (const pane of panes) for (const mark of pane.marks) collect(mark);
    for (const mark of hidden) collect(mark);
    const channels = (['theta', 'radius'] as const).flatMap(axis => {
        const channel = coordinate(spec, axis);
        const { field, other, options } = channel;
        if (!field && (other || axis === 'radius')) return [];
        // A lone measure fills its own pie. With two encodings, shared domains
        // keep radii and angles comparable across cells unless opted out.
        const independent = options?.independent ?? (!other && !positionedAngle(field));
        const sets = independent ? [...cells.values()] : [all];
        return [{ ...channel, sets: !hidden.size || (channel.stack && field) ? sets : sets.map(set => set.filter(m => !hidden.has(m))) }];
    });
    for (const { axis, field, sets, options } of channels) {
        if (!field || options?.type !== 'log' || (positionedAngle(field) && field.scale !== 'bin')) continue;
        const logValue = (m: PaneMark) => {
            const raw = m.record[resultKey(field)];
            return field.scale === 'bin' && isBin(raw) ? logBin(raw, options)[0] : positionValue(field, m.record);
        };
        for (const marks of sets) {
            const negative = options.max !== undefined && options.max <= 0 ||
                (!marks.some(m => logValue(m) > 0) && (options.min === undefined || options.min < 0));
            const opposite = negative ? 'positive' : 'negative';
            const omitted = { zero: 0, negative: 0, positive: 0 };
            for (const mark of marks) {
                const value = logValue(mark);
                if (negative ? value < 0 : value > 0) continue;
                omitted[value === 0 ? 'zero' : opposite]++;
                mark.start = mark.end = NaN;
            }
            for (const reason of ['zero', opposite] as const) if (omitted[reason]) {
                warnings.push({ code: 'log-axis-omitted', axis, field: field.field, label: field.label, reason, count: omitted[reason] });
            }
        }
    }
    for (const channel of channels) {
        const { axis, field, options, sets } = channel;
        const place: Place = (mark, a, b) => {
            const from = Math.min(a, b), to = Math.max(a, b);
            if (axis === 'radius' && angle) mark.radii = [from, to];
            else { mark.start = from; mark.end = to; }
        };
        for (const set of sets) {
            const marks = set.filter(m => Number.isFinite(m.start));
            if (field && positionedAngle(field)) {
                const domain = angleDomain(field, options);
                for (const m of marks) domain.add(m.record);
                const at = domain.resolve();
                for (const m of marks) {
                    const { start, end } = at(m.record);
                    place(m, start, end);
                }
            } else quantities(marks, channel, spec, place, hidden);
        }
    }

    // A final bin can extend beyond the domain of its lower bounds. A manual
    // domain can also leave an outer radius above one. Fit every ring using
    // the same factor as its peers, so adjacent bands keep their thickness
    // and shared facets remain comparable. Use the final layout, never the
    // scrolled window, and leave room for the one-pixel outline.
    const geometry = sectorGeometry(spec);
    const radial = channels.find(c => c.axis === 'radius');
    for (const marks of radial?.sets ?? [all]) {
        let fit = 1;
        for (const mark of marks) {
            if (!Number.isFinite(mark.start) || hidden.has(mark)) continue;
            const half = Math.min(columns.leaves[mark.column].size, rows.leaves[mark.row].size) / 2;
            const sector = geometry(mark, Math.max(4, half - 10));
            if (!Number.isFinite(sector.outer) || !Number.isFinite(sector.inner)) continue;
            mark.sector = sector;
            if (sector.outer > half - .5) fit = Math.min(fit, Math.max(0, half - .5) / sector.outer);
        }
        if (fit < 1) for (const { sector } of marks) if (sector) {
            sector.inner *= fit;
            sector.outer *= fit;
        }
    }
    // A nonlinear radius disables stacking even on the default setting.
    // Keep the original paint order for two measures unless stacking was explicitly turned off.
    if ((!angle || spec.stack === false) && channels.some(c => c.field && !c.stack && !positionedAngle(c.field))) {
        orderOverlaps(panes, channels);
    }
}

// Only reorder sectors that share a baseline in the same cell and band.
// Use the area after projection: either channel can be reversed, and a smaller
// sector can be completely hidden even when both channels are measures.
function orderOverlaps(panes: Pane[], channels: Channel[]) {
    for (const pane of panes) {
        const groups = new Map<string, { index: number; mark: PaneMark; area: number }[]>();
        pane.marks.forEach((mark, index) => {
            if (!mark.sector) return;
            let key = cell(mark);
            for (const { axis, field, zero } of channels) {
                if (positionedAngle(field)) key += ':' + (axis === 'theta' ? [mark.start, mark.end] : mark.radii!).join(',');
                else if (zero) key += positionValue(field!, mark.record) < 0 ? '-' : '+';
            }
            const { start, end, inner, outer } = mark.sector;
            const area = Math.min(1, end - start) * (outer * outer - inner * inner);
            const group = groups.get(key) ?? [];
            group.push({ index, mark, area });
            groups.set(key, group);
        });
        for (const group of groups.values()) {
            if (group.length < 2) continue;
            const slots = group.map(item => item.index);
            group.sort((a, b) => b.area - a.area);
            group.forEach(({ mark }, i) => { pane.marks[slots[i]] = mark; });
        }
    }
}
