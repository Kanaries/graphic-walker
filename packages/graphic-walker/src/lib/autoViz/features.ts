import { IViewField } from '../../interfaces';
import { MEA_KEY_ID, MEA_VAL_ID } from '../../constants';
import { IFieldFeatures } from './types';

export const isCoordinate = (f: IViewField): boolean => f.geoRole === 'longitude' || f.geoRole === 'latitude';

/** A coordinate as a number to plot. Unlike other dimensions it does not split the data into groups. */
const asPosition = (f: IViewField): IViewField =>
    f.analyticType === 'dimension' && isCoordinate(f) ? { ...f, analyticType: 'measure', aggName: f.aggName ?? 'sum' } : f;

/**
 * Compute the statistical features of a field selection.
 * This is the "三特征" step of Auto Viz: dimension count, measure count and
 * special data types (temporal / ordinal / geographic).
 */
export function extractFeatures(fields: IViewField[], geoFeatureReady = false): IFieldFeatures {
    const selected = fields.filter((f) => f.fid !== MEA_KEY_ID && f.fid !== MEA_VAL_ID);
    const lon = selected.find((f) => f.geoRole === 'longitude');
    const lat = selected.find((f) => f.geoRole === 'latitude');
    const lonLat: [IViewField, IViewField] | null = lon && lat ? [lon, lat] : null;
    const typed = lonLat ? selected.map(asPosition) : selected;
    const dimensions = typed.filter((f) => f.analyticType === 'dimension');
    const measures = typed.filter((f) => f.analyticType === 'measure');
    const temporalDims = dimensions.filter((f) => f.semanticType === 'temporal');
    const ordinalDims = dimensions.filter((f) => f.semanticType === 'ordinal');
    const nonGeoMeasures = typed.filter((f, i) => f.analyticType === 'measure' && selected[i] !== lon && selected[i] !== lat);
    return {
        fields: selected,
        dimensions,
        measures,
        nDim: dimensions.length,
        nMea: measures.length,
        temporalDims,
        ordinalDims,
        lonLat,
        nonGeoMeasures,
        geoFeatureReady,
    };
}
