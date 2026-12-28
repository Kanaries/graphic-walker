import { join } from '../lib/join';
import type { IComputationFunction, IDataQueryPayload, IDataQueryWorkflowStep, IFilterFiledSimple, IRow } from "../interfaces";
import { applyFilter, applySort, applyViewQuery, transformDataService } from "../services";
import { isLargeData } from "../utils/largeRows";
import { createRowsComputation, EngineUnavailableError } from "./engine";

export const dataQueryClient = async (
    rawData: IRow[],
    workflow: IDataQueryWorkflowStep[],
    offset?: number,
    limit?: number,
): Promise<IRow[]> => {
    if (process.env.NODE_ENV !== "production") {
        console.log('local query triggered', workflow);
    }
    let res = rawData;
    for await (const step of workflow) {
        switch (step.type) {
            case 'join':
                throw new Error('A join requires named datasets');
            case 'filter': {
                res = await applyFilter(res, step.filters.map(filter => {
                    const res: IFilterFiledSimple = {
                        fid: filter.fid,
                        rule: filter.rule,
                    };
                    return res;
                }).filter(Boolean));
                break;
            }
            case 'transform': {
                res = await transformDataService(res, step.transform);
                break;
            }
            case 'view': {
                for await (const job of step.query) {
                    res = await applyViewQuery(res, job);
                }
                break;
            }
            case 'sort': {
                res = await applySort(res, step.by, step.sort);
                break;
            }
            default: {
                // @ts-expect-error - runtime check
                console.warn(new Error(`Unknown step type: ${step.type}`));
                break;
            }
        }
    }
    return res.slice(offset ?? 0, limit && limit > 0 ? (offset ?? 0) + limit : undefined);
};

export interface IComputationOptions {
    /**
     * Where queries run:
     * - `rows`: every step of a query copies its rows to a worker of its own.
     * - `columnar`: the rows are copied once, as columns, to a worker that answers all queries.
     * - `auto` (default): `columnar` from 200,000 cells on, `rows` below.
     */
    engine?: 'auto' | 'rows' | 'columnar';
}

/**
 * Computes queries on an array of rows in the browser.
 *
 * With the columnar engine, every query checks whether the array was changed in place since it was copied: its length and the values of up to
 * 512 rows spread over it. Changes to other rows are not noticed, so pass a new array after an edit, or use the `rows` engine.
 */
export const getComputation = (rawData: IRow[] | Record<string, IRow[]>, { engine = 'auto' }: IComputationOptions = {}): IComputationFunction => {
    if (!Array.isArray(rawData)) {
        return async ({ workflow, datasets, ...options }) => {
            const first = workflow[0];
            if (first?.type === 'join') {
                return getComputation(join(rawData, first.foreigns), { engine })({ ...options, workflow: workflow.slice(1) });
            }
            const id = datasets?.[0] ?? Object.keys(rawData)[0];
            if (!Object.prototype.hasOwnProperty.call(rawData, id)) throw new Error(`Unknown dataset: ${id}`);
            return getComputation(rawData[id], { engine })({ ...options, workflow });
        };
    }
    const computeOnRows: IComputationFunction = (payload) => dataQueryClient(rawData, payload.workflow, payload.offset, payload.limit);
    if (engine === 'rows') return computeOnRows;
    return async (payload) => {
        if (engine === 'auto' && !isLargeData(rawData)) return computeOnRows(payload);
        try {
            return await createRowsComputation(rawData)(payload);
        } catch (error) {
            if (error instanceof EngineUnavailableError) return computeOnRows(payload);
            throw error;
        }
    };
};
