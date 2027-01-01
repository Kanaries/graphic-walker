import { branchFields } from './compiler';
import { displayValue, isRange, isStructured, looksStructured } from './keys';
import { resultKey, type Plan, type Row } from './types';

/** The records behind the marks of a sheet, as a table a host can save. */
export interface ResultTable {
    columns: { key: string; label: string }[];
    rows: Row[];
}

/**
 * One table per query whose records are drawn. Queries that only order members are left out.
 * Columns read like a table: the dimensions first, in the order of rows, columns and then
 * the rest; after them the fields drawn as an axis without aggregation, such as a date or
 * the values of a box plot; last the aggregated measures. A shared raw projection
 * already has the editor's column order. Rows follow the query order and limit.
 */
export function resultTables(plan: Plan, results: Map<string, Row[]>): ResultTable[] {
    const instances = Object.values(plan.spec.instances);
    const extra = new Set([...(plan.spec.detail ?? []), ...(plan.spec.tooltip ?? []), plan.spec.shape]);
    const shelf = [...plan.rows, ...plan.columns].flatMap(branchFields).filter(f => !f.aggregate).map(f => f.field);
    return [...new Set(plan.bindings.map(binding => binding.taskId))].map(id => {
        const task = plan.tasks.find(t => t.id === id)!;
        const dimension = (field: string) => instances.some(f => f.field === field && !f.aggregate && (f.display === 'discrete' || f.dimension || f.scale === 'bin'));
        const position = (field: string) => { const index = shelf.indexOf(field); return (dimension(field) ? 0 : 1e6) + (index < 0 ? shelf.length : index); };
        const dimensions = plan.spec.shareRawRows ? task.groupBy : [...task.groupBy].sort((a, b) => position(a) - position(b));
        // Extra encodings and polar channels can repeat a measure under different query aliases.
        // Keep distinct aggregations and labels, and prefer the main encoding to a duplicate on Details.
        const repeated = (id: string) => plan.spec.mark === 'arc' || extra.has(id);
        return {
            columns: [
                ...dimensions.map(field => ({ key: field, label: instances.find(f => f.field === field && !f.aggregate)?.label ?? field })),
                ...task.measures.filter((f, i, all) => !repeated(f.id) || !all.some((other, j) =>
                    (j < i || !repeated(other.id)) &&
                    other.field === f.field && other.aggregate === f.aggregate && other.label === f.label
                )).map(f => ({ key: resultKey(f), label: f.label })),
            ],
            rows: results.get(id) ?? [],
        };
    });
}

const cell = (value: unknown): string => {
    const text = value == null ? '' : value instanceof Date ? (Number.isFinite(value.getTime()) ? value.toISOString() : String(value))
        : isRange(value) ? value.join(' – ') : displayValue(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
/** Comma-separated text with a header line. Values are written as stored; a bin is written as its two bounds. */
export function tableToCSV(table: ResultTable): string {
    // Only check for mixed columns if a literal label might read like a structured member.
    const readers = table.columns.map(({ key }) => {
        let structured: boolean | undefined;
        return (row: Row) => {
            const value = row[key];
            if (looksStructured(value) && (structured ??= table.rows.some(r => isStructured(r[key])))) return cell(JSON.stringify(value));
            return cell(value);
        };
    });
    return [table.columns.map(c => cell(c.label)), ...table.rows.map(row => readers.map(read => read(row)))].map(line => line.join(',')).join('\n');
}
