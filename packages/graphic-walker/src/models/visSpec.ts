import type { DraggableFieldState, IViewField, IVisualLayout } from '../interfaces';

type ViewKey = Exclude<keyof DraggableFieldState, 'filters'>;
export function pieFacetsEnabled(layout?: Pick<IVisualLayout, 'renderer' | 'pieFacets'>) {
    return layout?.pieFacets === true && (layout.renderer ?? 'native') === 'native';
}

/** Pie facets consume dimensions only. A measure left on an axis must not change the query or dataset joins. */
export function shelfFields(geom: string, key: ViewKey, fields: IViewField[] = []) {
    return geom === 'arc' && (key === 'columns' || key === 'rows') ? fields.filter(f => f.analyticType === 'dimension') : fields;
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
