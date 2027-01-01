import { MEA_KEY_ID, MEA_VAL_ID } from '../constants';
import type { DraggableFieldState, IChart, IViewField, IVisualLayout } from '../interfaces';

type ViewKey = Exclude<keyof DraggableFieldState, 'filters'>;
export function pieFacetsEnabled(layout?: Pick<IVisualLayout, 'renderer' | 'pieFacets'>) {
    return layout?.pieFacets === true && (layout.renderer ?? 'native') === 'native';
}

/** Pie facets consume dimensions only. A measure left on an axis must not change the query or dataset joins. */
export function shelfFields(geom: string, key: ViewKey, fields: IViewField[] = []) {
    return geom === 'arc' && (key === 'columns' || key === 'rows') ? fields.filter(f => f.analyticType === 'dimension') : fields;
}

/** Older pies could store their only Measure Names pill on a hidden axis. Restore the
 * virtual detail for the view without editing the saved shelves or reusing their sort or join. */
export function pieFoldEncodings({ encodings, config, layout }: IChart) {
    if (config?.geoms?.[0] !== 'arc' || !config.folds?.length || (layout?.renderer ?? 'native') !== 'native' || layout?.pieFacets) return encodings;
    const isKey = (f: IViewField) => f.fid === MEA_KEY_ID;
    const axisKey = encodings.rows?.find(isKey) ?? encodings.columns?.find(isKey);
    if (axisKey?.analyticType !== 'dimension') return encodings;
    const keys = viewEncodingKeys('arc', layout);
    if (keys.some(k => encodings[k]?.some(isKey))) return encodings;
    // Size is retained for the tooltip and cannot start a fold by itself.
    const hasValue = keys.some(k => k !== 'size' && encodings[k]?.some(f => f.fid === MEA_VAL_ID));
    if (!hasValue) return encodings;
    const name = encodings.dimensions?.find(isKey)?.name ?? axisKey.name;
    const key: IViewField = { fid: MEA_KEY_ID, name, analyticType: 'dimension', semanticType: 'nominal' };
    return { ...encodings, details: [key, ...(encodings.details ?? [])] };
}

export const viewEncodingKeys = (geom: string, layout?: IVisualLayout): ViewKey[] => {
    switch (geom) {
        case 'choropleth':
            return ['geoId', 'color', 'opacity', 'text', 'details'];
        case 'poi':
            return ['longitude', 'latitude', 'color', 'opacity', 'size', 'details'];
        case 'arc':
            if (pieFacetsEnabled(layout)) return ['columns', 'rows', 'radius', 'theta', 'color', 'opacity', 'size', 'details', 'text'];
            return ['radius', 'theta', 'color', 'opacity', 'size', 'details', 'text'];
        case 'bar':
        case 'tick':
        case 'line':
        case 'area':
        case 'boxplot':
            return ['columns', 'rows', 'color', 'opacity', 'size', 'details', 'text'];
        case 'text':
            return ['columns', 'rows', 'color', 'opacity', 'size', 'text'];
        case 'table':
            return ['columns', 'rows'];
        default:
            return ['columns', 'rows', 'color', 'opacity', 'size', 'details', 'shape'];
    }
};
