import type { DraggableFieldState, IViewField, IVisualConfigNew } from '../../interfaces';

type PositionEncodings = Pick<DraggableFieldState, 'latitude' | 'longitude' | 'dimensions' | 'measures'>;

/** The fields a point map takes its positions from: those on its shelves, or else the first ones known to hold such values. */
export function findPositionFields({ latitude, longitude, dimensions, measures }: PositionEncodings): { latitude?: IViewField; longitude?: IViewField } {
    const findByRole = (role: IViewField['geoRole']) => [...dimensions, ...measures].find((f) => f.geoRole === role);
    return {
        latitude: latitude[0] ?? findByRole('latitude'),
        longitude: longitude[0] ?? findByRole('longitude'),
    };
}

/** Whether a chart is a map with one point for each row. */
export function isRowPointMap({ coordSystem, geoms, defaultAggregated }: Pick<IVisualConfigNew, 'coordSystem' | 'geoms' | 'defaultAggregated'>): boolean {
    return coordSystem === 'geographic' && geoms[0] === 'poi' && !defaultAggregated;
}

/** The dimensions such a map has to query: those on its shelves, and the position fields that are on none. */
export function withPositionFields(viewDimensions: IViewField[], viewMeasures: IViewField[], encodings: PositionEncodings): IViewField[] {
    const queried = new Set([...viewDimensions, ...viewMeasures].map((f) => f.fid));
    const { latitude, longitude } = findPositionFields(encodings);
    return [...viewDimensions, ...[latitude, longitude].filter((f): f is IViewField => f !== undefined && !queried.has(f.fid))];
}
