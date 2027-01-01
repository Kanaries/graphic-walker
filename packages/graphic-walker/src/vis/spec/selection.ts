import type { DraggableFieldState, IRow, IViewField } from '../../interfaces';
import { encodeFid } from './encode';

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

// A formula that writes a timestamp to a key like "Date]" is itself parsed
// as a path by Vega-Lite. Use its safe projection name for the calculation
// and for any channel that consumes the shifted timestamp.
export function projectSelection(view: IRow, projection: ReturnType<typeof selectionProjection>) {
    const renamed = new Map<string, string>();
    const extra = projection.transforms.filter(({ as }) => {
        const fid = projection.aliases[as];
        if (!/[\[\]'"]/.test(fid)) return true;
        const offset = view.transform?.find((t: IRow) => t.calculate && t.as === fid);
        if (!offset) return true;
        offset.as = as;
        renamed.set(encodeFid(fid), as);
        return false;
    });
    if (renamed.size) {
        const rename = (field: IRow) => renamed.has(field?.field) ? { ...field, field: renamed.get(field.field) } : field;
        for (const channel of Object.keys(view.encoding)) {
            const field = view.encoding[channel];
            view.encoding[channel] = Array.isArray(field) ? field.map(rename) : rename(field);
        }
    }
    view.transform = [...(view.transform ?? []), ...extra];
}

// A line selects its series within this pane, not its first x/y pair.
// Vega's group datum uses derived names such as "utcyear_Date" and "bin.0";
// use the same shelves as toVegaSpec to keep the original grouping keys.
export function lineSeries(mark: IRow, encodings: DraggableFieldState, aggregated: boolean) {
    const facet = (axis: IViewField[]) => axis.filter(f => aggregated || f.aggName !== 'expr')
        .slice(0, -1).filter(f => f.analyticType === 'dimension').at(-1);
    const { rows, columns, color, opacity, size } = encodings;
    const fields = [facet(rows), facet(columns), color[0], opacity[0], size[0]];
    const keys = new Set(fields.filter((field): field is IViewField => !!field && (!aggregated || field.analyticType === 'dimension')).map(f => f.fid));
    return Object.fromEntries(Object.entries(mark).filter(([key]) => keys.has(key)));
}
