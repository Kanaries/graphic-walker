import type { IComputationFunction, IRow } from '../../interfaces';
import { executeWorkflow } from '../../computation/executeWorkflow';

/**
 * Worker-free computation function with the semantics of `dataQueryClient`,
 * for tests only (the production client computation goes through vite
 * `?worker&inline` imports that jest cannot resolve).
 */
export const getTestComputation = (rawData: IRow[]): IComputationFunction => {
    return (payload) => executeWorkflow(rawData, payload);
};
