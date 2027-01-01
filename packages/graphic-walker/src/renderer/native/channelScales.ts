import type { AxisScaleOptions, FieldInstance, ScaleResolver, Value, WorksheetSpec } from '@kanaries/worksheet-renderer';
import type { IChannelScales, IChart, IFieldInfos } from '../../interfaces';
import { sizeRange } from './adapter';
import { bound } from './colorScale';

const keys = ['row', 'column', 'size', 'opacity', 'theta', 'radius'] as const;
type Sources = Omit<IChannelScales, 'color'>;

// A callback is identified by reference. Plain options are often recreated by
// the host on each render even if the scale has not changed.
export const scaleKey = (source: unknown) => typeof source === 'function' ? source : JSON.stringify(source);

/** Keep host functions out of the saved chart and the query cache. An axis
 * callback can return different bounds for each measure on the same shelf. */
export function chartChannelScales(chart: IChart, sources: Sources | undefined, theme: IFieldInfos['theme']): ScaleResolver | undefined {
    if (!sources || !keys.some(key => sources[key])) return;
    return (spec, axes, values) => {
        const scales = { ...spec.scales };
        const order = { ...spec.order };
        const axisScales: Record<string, AxisScaleOptions> = {};
        let views = spec.views;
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
                        if (domain?.length) order[field.id] = [...new Set<Value>(domain)];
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
        return { scales, order, views, axisScales };
    };
}
