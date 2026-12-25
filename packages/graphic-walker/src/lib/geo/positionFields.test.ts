import type { IViewField } from '../../interfaces';
import { emptyEncodings } from '../../utils/save';
import { toWorkflow } from '../../utils/workflow';
import { findPositionFields, isRowPointMap, withPositionFields } from './positionFields';

const field = (fid: string, more: Partial<IViewField> = {}): IViewField => ({
    fid,
    name: fid,
    semanticType: 'quantitative',
    analyticType: 'measure',
    aggName: 'sum',
    ...more,
});
const city = field('city', { semanticType: 'nominal', analyticType: 'dimension' });
const lat = field('lat', { geoRole: 'latitude' });
const lng = field('lng', { geoRole: 'longitude' });
const encodings = { ...emptyEncodings, dimensions: [city], measures: [lat, lng, field('north')] };

describe('position fields of a map', () => {
    test('a field on a shelf comes before one that is known to hold positions', () => {
        expect(findPositionFields(encodings)).toEqual({ latitude: lat, longitude: lng });
        expect(findPositionFields({ ...encodings, latitude: [field('north')] })).toEqual({ latitude: field('north'), longitude: lng });
        expect(findPositionFields({ ...encodings, measures: [] })).toEqual({ latitude: undefined, longitude: undefined });
    });

    test('only a map with a point for each row needs them in its query', () => {
        const pointMap = { coordSystem: 'geographic', geoms: ['poi'], defaultAggregated: false } as const;
        const isPointMap = (more: object) => isRowPointMap({ ...pointMap, geoms: [...pointMap.geoms], ...more });
        expect(isPointMap({})).toBe(true);
        expect(isPointMap({ defaultAggregated: true })).toBe(false);
        expect(isPointMap({ geoms: ['choropleth'] })).toBe(false);
        expect(isPointMap({ coordSystem: 'generic' })).toBe(false);
        expect(isPointMap({ coordSystem: undefined })).toBe(false);
    });

    test('are added when the chart does not show them yet', () => {
        const added = (dimensions: IViewField[], measures: IViewField[], more: object = {}) =>
            withPositionFields(dimensions, measures, { ...encodings, ...more }).map((f) => f.fid);
        expect(added([], [])).toEqual(['lat', 'lng']);
        expect(added([city], [{ ...lng }])).toEqual(['city', 'lat']);
        expect(added([], [field('north')], { latitude: [field('north')] })).toEqual(['lng']);
    });

    test('a computed position is computed by the query', () => {
        const expression = { op: 'expr' as const, as: 'f_lat', params: [{ type: 'sql' as const, value: 'north + 1' }] };
        const computed = field('f_lat', { geoRole: 'latitude', computed: true, expression });
        const measures = [computed, field('north')];
        const steps = toWorkflow([], [city, ...measures], withPositionFields([city], [], { ...encodings, measures }), [], false, 'none');
        expect(steps).toMatchObject([
            { type: 'transform', transform: [{ key: 'f_lat' }] },
            { type: 'view', query: [{ op: 'raw', fields: ['city', 'f_lat'] }] },
        ]);
    });
});
