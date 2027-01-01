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
    const nextAlias = () => {
        let alias: string;
        do { alias = '__gw_selected_' + serial++; }
        while (reserved.has(alias) || rows.some(row => Object.prototype.hasOwnProperty.call(row, alias)));
        return alias;
    };
    const fields = Array.from(reserved, fid => {
        if (/^[\w -]+$/.test(fid) && fid !== 'vlPoint' && !(fid in Object.prototype)) return fid;
        const alias = nextAlias();
        aliases[alias] = fid;
        transforms.push({ calculate: 'datum[' + JSON.stringify(fid) + ']', as: alias });
        return alias;
    });
    return { fields, transforms, aliases, nextAlias };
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
    const selected = new Map(Object.entries(projection.aliases).map(([key, fid]) => [fid, key]));
    const renamed = new Map<string, string>();
    for (const transform of view.transform ?? []) {
        if (!transform.calculate || !/[\[\]'"\\]/.test(transform.as)) continue;
        const fid = transform.as;
        transform.as = selected.get(fid) ?? projection.nextAlias();
        renamed.set(encodeFid(fid), transform.as);
    }
    if (renamed.size) {
        // Text and fallback styling test the shifted value for null as well.
        const rename = (field: IRow) => {
            if (!renamed.has(field?.field)) return field;
            const result: IRow = { ...field, field: renamed.get(field.field) };
            const condition = field.condition;
            if (condition?.test?.field === field.field) {
                result.condition = { ...condition, test: { ...condition.test, field: result.field } };
            }
            return result;
        };
        for (const channel of Object.keys(view.encoding)) {
            const field = view.encoding[channel];
            view.encoding[channel] = Array.isArray(field) ? field.map(rename) : rename(field);
        }
    }
    // A renamed time transform already provides its selection value.
    const extra = projection.transforms.filter(({ as }) => !renamed.has(encodeFid(projection.aliases[as])));
    if (extra.length) view.transform = [...(view.transform ?? []), ...extra];
}

// Match toVegaSpec's facets using the original keys, before Vega derives
// field names such as "utcyear_Date" and "bin.0".
export function pathFields(markType: string, encodings: DraggableFieldState, aggregated: boolean) {
    if (markType !== 'line' && markType !== 'area' && markType !== 'trail') return;
    const facet = (axis: IViewField[]) => axis.filter(f => aggregated || f.aggName !== 'expr')
        .slice(0, -1).filter(f => f.analyticType === 'dimension').at(-1);
    const { rows, columns, color, opacity, size } = encodings;
    // Details only contributes tooltips here and Text is not encoded. Size
    // groups lines, varies along a trail and is ignored for areas.
    const fields = [facet(rows), facet(columns), color[0], opacity[0]];
    if (markType === 'line') fields.push(size[0]);
    return fields.filter((field): field is IViewField => !!field && (aggregated || field.aggName !== 'expr'));
}

// A stacked path can start at an imputed zero without selection aliases.
// Read the same projected fields from a real member of this path, including
// any shifted time value stored under an alias rather than its original name.
export function imputedPathMember(items: readonly { datum: IRow }[], fields: string[], aliases?: Record<string, string>) {
    if (items[0]?.datum?._impute !== true) return;
    const row = items.find(item => item.datum?._impute !== true)?.datum;
    if (row) return restoreSelection(Object.fromEntries(fields.map(key => [key, row[key]])), aliases);
}

// Vega reports the first datum for a whole path. Use the rendered mark type
// so a symbol drawn over a path still selects its own observation.
export function scopeMark(mark: IRow, markType: string, encodings: DraggableFieldState, aggregated: boolean, member?: IRow) {
    const fields = pathFields(markType, encodings, aggregated);
    if (!fields) return mark;
    const keys = fields.filter(field => !aggregated || field.analyticType === 'dimension').map(field => field.fid);
    return Object.fromEntries(keys.map(key => [key, mark[key] === undefined ? member?.[key] : mark[key]]));
}
