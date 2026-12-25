import type { IDataQueryPayload, IRow } from '../../graphic-walker/src/interfaces';
import { executeWorkflow } from '../../graphic-walker/src/computation/executeWorkflow';

export async function executeClient(data: IRow[], payload: IDataQueryPayload): Promise<IRow[]> {
    return executeWorkflow(data, payload);
}
