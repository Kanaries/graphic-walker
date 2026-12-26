import type { IDataQueryPayload, IDataQueryWorkflowStep, IRow } from '../interfaces';
import { filter } from '../lib/filter';
import { sortBy } from '../lib/sort';
import { transformData } from '../lib/transform';
import { queryView } from '../lib/viewQuery';

async function executeStep(rows: IRow[], step: IDataQueryWorkflowStep): Promise<IRow[]> {
    switch (step.type) {
        case 'filter':
            return step.filters.length > 0 ? filter(rows, step.filters) : rows;
        case 'transform':
            return rows.length > 0 ? transformData(rows, step.transform) : rows;
        case 'view':
            return step.query.reduce(queryView, rows);
        case 'sort':
            return sortBy(rows, step.by, step.sort);
        default:
            console.warn(new Error(`Unknown step type: ${(step as { type: string }).type}`));
            return rows;
    }
}

/** Runs a query over rows on the calling thread. The rows are not changed. */
export async function executeWorkflow(rows: IRow[], payload: Pick<IDataQueryPayload, 'workflow' | 'offset' | 'limit'>): Promise<IRow[]> {
    let result = rows;
    for (const step of payload.workflow) {
        result = await executeStep(result, step);
    }
    const offset = payload.offset ?? 0;
    return result.slice(offset, payload.limit && payload.limit > 0 ? offset + payload.limit : undefined);
}
