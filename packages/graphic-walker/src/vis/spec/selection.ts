import type { IRow } from '../../interfaces';

// The compiler reads point selection values literally, but normalizes the field
// names in the resulting tuple as paths. "No." becomes "No", "a..b" becomes
// "a.b", and escaped punctuation can end up in the lookup itself.
export function selectionProjection(ids: string[], rows: readonly IRow[]) {
    const reserved = new Set(ids);
    const aliases: Record<string, string> = {};
    const transforms: { calculate: string; as: string }[] = [];
    let serial = 0;
    const fields = Array.from(reserved, fid => {
        if (/^[\w -]+$/.test(fid) && fid !== 'vlPoint' && !(fid in Object.prototype)) return fid;
        let alias: string;
        do { alias = '__gw_selected_' + serial++; }
        while (reserved.has(alias) || rows.some(row => Object.prototype.hasOwnProperty.call(row, alias)));
        aliases[alias] = fid;
        transforms.push({ calculate: 'datum[' + JSON.stringify(fid) + ']', as: alias });
        return alias;
    });
    return { fields, transforms, aliases };
}

// Restore both the external callback's arrays and every selected tuple without
// mutating Vega's live signal or flattening a bin into two unrelated values.
export function restoreSelection(signal: IRow, aliases?: Record<string, string>): IRow {
    if (!aliases) return signal;
    const rename = (fields: IRow) => Object.fromEntries(Object.entries(fields).map(([key, value]) =>
        [Object.prototype.hasOwnProperty.call(aliases, key) ? aliases[key] : key, value]));
    const { vlPoint, ...fields } = signal;
    const values = rename(fields);
    if (Array.isArray(vlPoint?.or)) values.vlPoint = { ...vlPoint, or: vlPoint.or.map(rename) };
    return values;
}

export function selectedMark({ vlPoint, ...fields }: IRow): IRow {
    // The per-field arrays omit nulls, flatten bins and merge selections.
    // Keep the editor's first selection as one intact tuple, separate from the signal.
    const tuple = vlPoint?.or?.[0];
    if (tuple) return { ...tuple };
    return Object.fromEntries(Object.entries(fields).map(([fid, values]) => [fid, Array.isArray(values) ? values[0] : undefined]));
}
