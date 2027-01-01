import { viewEncodingKeys } from '@/models/visSpec';
import type { MarkQuery } from '@kanaries/worksheet-renderer';
import { DraggableFieldState, IDataQueryPayload, IViewField } from '../interfaces';

export interface MarkSource {
    request: IDataQueryPayload;
    box?: MarkQuery['box'];
}

// Keep query aliases out of the mark, the host filters and saved charts. Each click
// creates a new mark object, even when adjacent boxes have identical predicates.
export const markSources = new WeakMap<object, MarkSource>();

export function getAllFields(encodings: { dimensions: IViewField[]; measures: IViewField[] }) {
    return [...encodings.dimensions, ...encodings.measures];
}

export function getViewEncodingFields(encodings: Partial<Omit<DraggableFieldState, 'filters'>>, geom: string) {
    return viewEncodingKeys(geom).flatMap((k) => encodings[k] ?? []);
}
