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
    const colors = map.usedColor.map(index => map.dict[index]).filter(Boolean);
    if (colors.length) return { domain: colors.map(c => c.name), range: colors.map(c => c.color) };
}

function bound(value: unknown, temporal: boolean): number | undefined {
    if (value == null || (typeof value === 'string' && !value.trim())) return;
    const n = temporal && typeof value === 'string' ? Date.parse(value) : Number(value);
    return Number.isFinite(n) && (!temporal || Math.abs(n) <= 8.64e15) ? n : undefined;
}

function mapping(scale: IColorScale, field: FieldInstance, values: Value[]): ColorMapping {
    const discrete = field.display === 'discrete', temporal = field.scale === 'time';
    const domain = scale.domain;
    const result: ColorMapping = discrete
        ? { domain: domain ? [...new Set<Value>(domain)] : undefined }
        : { min: bound(scale.domainMin ?? domain?.[0], temporal), max: bound(scale.domainMax ?? domain?.[domain.length - 1], temporal) };
    const colors = scale.range;
    let range = colors?.length && colors.every((color): color is string => typeof color === 'string') ? colors : undefined;
    if (!range && scale.scheme) {
        const { name, extent = [0, 1] } = typeof scale.scheme === 'string' ? { name: scale.scheme } : scale.scheme;
        const scheme = vega.scheme(name);
        if (typeof scheme === 'function') {
            const interpolate = (t: number) => scheme(extent[0] + (extent[1] - extent[0]) * t);
            if (!discrete && !temporal) return { ...result, interpolate };
            // Vega samples continuous schemes at interior positions for ordinal
            // and calendar scales. One sample per member, two for a date range.
            const count = discrete ? (result.domain?.length ?? new Set(values).size) : 2;
            range = Array.from({ length: count }, (_, i) => interpolate((i + 1) / (count + 1)));
        } else if (Array.isArray(scheme)) range = scheme;
    }
    if (range?.length) {
        if (discrete) result.range = [...range];
        else {
            const stops = temporal ? range.slice(0, 2) : range;
            result.interpolate = stops.length === 1 ? () => stops[0] : interpolateColors(stops, 'hcl');
        }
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
    const semanticType = field.analyticType === 'measure' ? 'quantitative' : field.semanticType;
    return values => {
        const scale = typeof host === 'function' ? host({ semanticType, theme, values }) : host;
        return scale && mapping(scale, color, values);
    };
}
