import type { IRow } from '../../interfaces';
import { encodeFid } from './encode';

// Vega-Lite looks up selection fields literally on the datum, then escapes
// dots in the resolved signal keys. Join paths must survive both steps.
function unescapeDots(field: string) {
    return field.replace(/\\\./g, '.');
}

export function selectionField(fid: string) {
    return unescapeDots(encodeFid(fid));
}

export function selectedMark({ vlPoint, ...fields }: IRow): IRow {
    // The per-field arrays omit nulls, flatten bins and merge selections.
    // Keep the editor's first selection as one intact tuple, separate from the signal.
    const tuple = vlPoint?.or?.[0];
    if (tuple) return Object.fromEntries(Object.entries(tuple).map(([fid, value]) => [unescapeDots(fid), value]));
    return Object.fromEntries(Object.entries(fields).map(([fid, values]) => [fid, Array.isArray(values) ? values[0] : undefined]));
}
