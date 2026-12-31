// Cross-check the source comparison against queries sent by the published components.
// Ignore additional queries from e.g. range-filter controls and independent task completion order.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IDataQueryWorkflowStep, IRow } from '../../packages/graphic-walker/src/interfaces';

export type Execution = { workflow: IDataQueryWorkflowStep[]; limit?: number; result: IRow[] };
export type Trace = { id: string; vega: Execution[]; worksheet: Execution[] };

const serialize = (value: unknown) =>
    JSON.stringify(value, (_key, v) => {
        if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
        return Object.fromEntries(
            Object.keys(v)
                .sort()
                .map((k) => [k, v[k]])
        );
    });
const key = ({ workflow, limit }: Execution) => serialize({ workflow, limit });
function rows({ workflow, result }: Execution) {
    const step = workflow.find((t) => t.type === 'view');
    const query = step?.type === 'view' && step.query[0];
    // The row engine can return extra columns on a raw projection.
    const projected = query && query.op === 'raw' ? result.map((row) => Object.fromEntries(query.fields.map((k) => [k, row[k]]))) : result;
    return projected.map(serialize).sort().join('\n');
}

export async function verify(directory: string, traces: Trace[], names: string[]) {
    type Difference = { id: string; side: string; reason: 'rows' | 'workflow' };
    const reports: { name: string; cases: number; expected: number; matched: number; extra: number; differences: Difference[] }[] = [];
    for (const name of names) {
        const file = join(directory, name + '-queries.json');
        const observed: Trace[] = JSON.parse(await readFile(file, 'utf8'));
        if (observed.length !== traces.length || observed.some((t, i) => t.id !== traces[i].id)) throw new Error('Refresh ' + file);
        const differences: Difference[] = [];
        let expected = 0,
            matched = 0,
            extra = 0;
        for (const [i, trace] of traces.entries())
            for (const side of ['vega', 'worksheet'] as const) {
                const actual = observed[i][side].slice();
                for (const request of trace[side]) {
                    expected++;
                    const index = actual.findIndex((q) => key(q) === key(request));
                    if (index < 0) {
                        differences.push({ id: trace.id, side, reason: 'workflow' });
                        continue;
                    }
                    const [answer] = actual.splice(index, 1);
                    if (rows(answer) !== rows(request)) differences.push({ id: trace.id, side, reason: 'rows' });
                    else matched++;
                }
                extra += actual.length;
            }
        console.log(name, observed.length, 'cases,', matched, 'of', expected, 'requests matched,', extra, 'additional calls');
        reports.push({ name, cases: observed.length, expected, matched, extra, differences });
    }
    await writeFile(join(directory, 'host-verification.json'), JSON.stringify(reports, null, 2) + '\n');
}
