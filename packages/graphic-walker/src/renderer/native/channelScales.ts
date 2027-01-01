import type { AxisScaleOptions, FieldInstance, ScaleResolver, Value, WorksheetSpec } from '@kanaries/worksheet-renderer';
import type { IChannelScales, IChart, IFieldInfos } from '../../interfaces';
import { sizeRange } from './adapter';
import { bound } from './colorScale';

const keys = ['row', 'column', 'size', 'opacity', 'theta', 'radius'] as const;
type Sources = Omit<IChannelScales, 'color'>;

// Discrete date headers keep the original group keys. Order text dates by
// their instant, including strings with a timezone or a non-ISO month name.
function dateBound(value: Value) {
    const epochText = typeof value === 'string' && /^[+-]?\d{9,}$/.test(value.trim());
    return bound(epochText ? Number(value) : value, true);
}

function dateOrder(values: Value[], direction: number): Value[] {
    const entries = [...new Set(values)].map(value => ({ value, at: dateBound(value) }));
    entries.sort((a, b) => a.at === undefined ? Number(b.at !== undefined)
        : b.at === undefined ? -1 : direction * (a.at - b.at));
    return entries.map(entry => entry.value);
}

// A callback is identified by reference. Plain options are often recreated by
// the host on each render even if the scale has not changed.
export const scaleKey = (source: unknown) => typeof source === 'function' ? source : JSON.stringify(source,
    (_, value) => typeof value === 'bigint' ? { bigint: String(value) } : value);

/** Keep host functions out of the saved chart and the query cache. An axis
 * callback can return different bounds for each measure on the same shelf. */
export function chartChannelScales(chart: IChart, sources: Sources | undefined, theme: IFieldInfos['theme']): ScaleResolver | undefined {
    if (!sources || !keys.some(key => sources[key])) return;
    return (spec, axes, values) => {
        const scales = { ...spec.scales };
        const axisScales: Record<string, AxisScaleOptions> = {};
        let views = spec.views, order = spec.order;
        for (const key of keys) {
            const source = sources[key];
            if (!source) continue;
            const name = key === 'row' ? 'rows' : key === 'column' ? 'columns' : key;
            const fields: FieldInstance[] = [];
            if (name === 'rows' || name === 'columns') fields.push(...axes[name]);
            else {
                const id = spec[name === 'theta' ? 'angle' : name];
                if (id) fields.push(spec.instances[id]);
            }
            const saved = chart.layout.scale?.[key];
            for (const field of fields) {
                const temporal = field.scale === 'time';
                const numeric = field.display === 'continuous' || field.scale === 'bin';
                // Size and opacity callbacks already receive interval pairs and the
                // original field type. Project only the returned numeric domain.
                const bins = (name === 'size' || name === 'opacity') && field.scale === 'bin';
                const semanticType = temporal ? 'temporal' : numeric && !bins ? 'quantitative'
                    : chart.encodings[name].find(f => f.fid === field.field)?.semanticType ?? 'nominal';
                const scale = typeof source === 'function' ? source({
                    semanticType, theme,
                    values: bins ? values(field).map(v => Array.isArray(v) ? [...v] : v) : values(field),
                }) : source;
                if (!scale) continue;
                // Saved endpoints replace just their own side. The host still
                // controls the opposite endpoint when the dialog left it automatic.
                const { domain, range } = scale;
                const min = bound(saved?.domainMin ?? scale.domainMin ?? domain?.[0], temporal);
                const max = bound(saved?.domainMax ?? scale.domainMax ?? domain?.[domain.length - 1], temporal);
                const low = bound(saved?.rangeMin ?? scale.rangeMin ?? range?.[0], false);
                const high = bound(saved?.rangeMax ?? scale.rangeMax ?? range?.[range.length - 1], false);
                const output = low !== undefined || high !== undefined;
                const limits = { ...(min !== undefined && { min }), ...(max !== undefined && { max }) };
                if (name === 'rows' || name === 'columns') {
                    if (field.display === 'discrete') {
                        // A computed date can be a discrete header. Treat its interval
                        // bounds like those of numeric pie facets, never as new members.
                        if (semanticType === 'temporal' || (spec.mark === 'arc' && semanticType === 'quantitative')) {
                            if (domain?.length === 2) {
                                // An interval specifies direction, not the first two
                                // members. Rank every value between its endpoints.
                                const date = semanticType === 'temporal';
                                const a = date ? dateBound(domain[0]) : bound(domain[0], false);
                                const b = date ? dateBound(domain[1]) : bound(domain[1], false);
                                if (a !== undefined && b !== undefined && a !== b) {
                                    order = { ...order, [field.id]: date ? dateOrder(values(field), a < b ? 1 : -1)
                                        : a < b ? 'ascending' : 'descending' };
                                }
                            } else if (domain?.length) order = { ...order, [field.id]: [...new Set<Value>(domain)] };
                            if (output && spec.mark !== 'arc') axisScales[field.id] = { range: [low, high] };
                            continue;
                        }
                        // A host domain also reserves unobserved members. Leave the saved
                        // sort intact for the query limit and for any unlisted categories.
                        const options: AxisScaleOptions = {};
                        if (domain?.length) options.members = [...domain];
                        if (output) options.range = [low, high];
                        if (options.members || options.range) axisScales[field.id] = options;
                    } else {
                        const options: AxisScaleOptions = { ...scales[name], ...limits };
                        if (output) options.range = [low, high];
                        axisScales[field.id] = options;
                    }
                    continue;
                }
                const polar = name === 'radius' || name === 'theta';
                const continuous = field.display === 'continuous' || (polar && (temporal || numeric));
                const input = continuous ? limits : domain?.length ? { members: [...domain] } : {};
                if (polar) {
                    const options = { ...scales[name], ...input };
                    if (output) options.range = [low, high];
                    scales[name] = options;
                } else {
                    const options = { ...scales[name], ...input };
                    // For binned sizes an explicit domain array chooses the default
                    // minimum output. Individual domainMin/domainMax do not.
                    const binDomain = bins && name === 'size' && domain?.length ? domain : undefined;
                    if (output || binDomain) {
                        const zero = continuous && options.type !== 'log' && !temporal
                            && (!binDomain || (Number(binDomain[0]) <= 0 && Number(binDomain[binDomain.length - 1]) >= 0));
                        const forMark = (mark: WorksheetSpec['mark']): [number, number] => {
                            const [a, b] = name === 'size' ? sizeRange(mark, zero) : [.3, .8];
                            return [low ?? a, high ?? b];
                        };
                        options.range = forMark(spec.mark);
                        if (name === 'size' && views) {
                            views = views.map(row => row.map(view => ({ ...view, sizeRange: forMark(view.mark) })));
                        }
                    }
                    scales[name] = options;
                }
            }
        }
        return { scales, views, order, axisScales };
    };
}
