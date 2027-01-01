import type { ColorMapping, ColorSource, FieldInstance, Value, WorksheetSpec } from '@kanaries/worksheet-renderer';
import * as vega from 'vega';
import type { IChannelScales, IChart, IColorScale, IFieldInfos, IViewField } from '../../interfaces';

// The Vega runtime exports this interpolation helper alongside scheme(). Its
// declaration is missing from the installed vega-typings version.
const { interpolateColors } = vega as typeof vega & {
    interpolateColors(colors: string[], type: 'hcl'): (fraction: number) => string;
};

function painted(field: IViewField): ColorMapping | undefined {
    const expression = field.expression;
    if (expression?.op !== 'paint') return;
    const map = expression.params.find(p => p.type === 'map' || p.type === 'newmap')?.value;
    if (!map) return;
    // A paint expression returns the brush name. Brushes sharing a name are
    // indistinguishable in the result, and the first one determines its color.
    const colors = new Map<string, string>();
    for (const index of map.usedColor) {
        const brush = map.dict[index];
        if (brush && !colors.has(brush.name)) colors.set(brush.name, brush.color);
    }
    if (colors.size) return { domain: [...colors.keys()], range: [...colors.values()] };
}

export function bound(value: unknown, temporal: boolean): number | undefined {
    if (value == null || (typeof value === 'string' && !value.trim())) return;
    const n = temporal && typeof value === 'string' ? Date.parse(value) : Number(value);
    return Number.isFinite(n) && (!temporal || Math.abs(n) <= 8.64e15) ? n : undefined;
}

// A temporal range normally uses two colors. When the host specifies a
// color for each date, preserve the actual distance between those stops.
function timeRamp(domain: IColorScale['domain'], range: string[], { min, max }: ColorMapping): ColorMapping {
    if (domain && domain.length === range.length && domain.length > 2 && min !== undefined && max !== undefined && min !== max) {
        const dates = domain.map(date => bound(date, true));
        const offsets = dates.map(value => value === undefined ? NaN : (value - min) / (max - min));
        offsets[0] = 0;
        offsets[offsets.length - 1] = 1;
        if (offsets.every((t, i) => !i || t > offsets[i - 1])) {
            // RGB interpolation preserves achromatic stops such as white.
            const ramp = vega.scale('linear')().domain(offsets).range(range);
            return { interpolate: t => ramp(t), legendFractions: offsets.slice(1, -1) };
        }
    }
    return { interpolate: interpolateColors(range.slice(0, 2), 'hcl') };
}

function mapping(scale: IColorScale, field: FieldInstance, values: Value[]): ColorMapping {
    const discrete = field.display === 'discrete', temporal = field.scale === 'time';
    const domain = scale.domain;
    const result: ColorMapping = discrete
        ? { domain: domain ? [...new Set<Value>(domain)] : undefined }
        : { min: bound(scale.domainMin ?? domain?.[0], temporal), max: bound(scale.domainMax ?? domain?.[domain.length - 1], temporal) };
    if (!discrete && !temporal && domain && domain.length > 2) {
        const stops = domain.slice(1, -1).map(Number);
        if (stops.every(Number.isFinite)) result.stops = stops;
    }
    const colors = scale.range;
    let range = colors?.length && colors.every((color): color is string => typeof color === 'string') ? colors : undefined;
    if (!range && scale.scheme) {
        const { name, extent = [0, 1] } = typeof scale.scheme === 'string' ? { name: scale.scheme } : scale.scheme;
        const scheme = vega.scheme(name);
        if (typeof scheme === 'function') {
            const interpolate = (t: number) => scheme(extent[0] + (extent[1] - extent[0]) * t);
            // Vega interpolates schemes directly on sequential and diverging
            // scales. Other scales use one interior sample per range entry.
            const count = discrete ? (result.domain?.length ?? new Set(values).size) : temporal ? 2 : domain?.length ?? 2;
            if (!discrete && !temporal && count <= 3) return { ...result, interpolate };
            const sample = (count: number) => Array.from({ length: count }, (_, i) => interpolate((i + 1) / (count + 1)));
            if (discrete && !result.domain) result.sample = sample;
            range = sample(count);
        } else if (Array.isArray(scheme)) range = scheme;
    }
    if (range?.length) {
        if (discrete) result.range = [...range];
        else if (range.length === 1) {
            const [only] = range;
            result.interpolate = () => only;
        } else if (temporal) return { ...result, ...timeRamp(domain, range, result) };
        else result.interpolate = interpolateColors(range, 'hcl');
    }
    return result;
}

/** Resolve a host scale after the worksheet query, without putting callbacks into a saved chart. */
export function chartColorScale(chart: IChart, spec: WorksheetSpec | undefined, host: IChannelScales['color'], theme: IFieldInfos['theme']): ColorSource | undefined {
    const field = chart.encodings.color[0];
    if (!spec?.color || !field) return;
    const color = spec.instances[spec.color];
    if (!host) {
        const source = chart.encodings.dimensions.find(f => f.fid === field.fid && f.expression?.op === 'paint');
        return painted(source ?? field);
    }
    // A fixed palette needs no pass over the data. A named scheme may be
    // sampled at one position per distinct member.
    if (typeof host !== 'function' && !host.scheme) return mapping(host, color, []);
    // The host overrides a paint map and receives every raw or aggregated
    // value in query order, including duplicates, before sorting into panes.
    const semanticType = field.analyticType === 'measure' || color.scale === 'linear' ? 'quantitative' : field.semanticType;
    return values => {
        const scale = typeof host === 'function' ? host({ semanticType, theme, values }) : host;
        return scale && mapping(scale, color, values);
    };
}
