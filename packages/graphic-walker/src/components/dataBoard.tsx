import { datasetComputation, planDatasets } from '../utils/datasets';
import { getAllFields } from '../store/storeStateLib';
import { observer } from 'mobx-react-lite';
import { useCompututaion, useVizStore } from '../store';
import DataTable from './dataTable';
import React, { useMemo } from 'react';
import { IComputationFunction, IVisFilter } from '../interfaces';
import { addFilterForQuery, addTransformForQuery, processExpression } from '../utils/workflow';
import { COUNT_FIELD_ID, MEA_KEY_ID, MEA_VAL_ID } from '../constants';
import { isNotEmpty } from '../utils';
import { Dialog, DialogContent } from './ui/dialog';
import { toJS } from "mobx";

const DataBoard = observer(function DataBoardModal({hideProfiling}: {hideProfiling?: boolean}) {
    const vizStore = useVizStore();
    const base = useCompututaion();
    const { showDataBoard, selectedMarkObject, currentVis } = vizStore;
    const plan = useMemo(() => planDatasets(currentVis), [currentVis]);
    const computation = useMemo(() => datasetComputation(plan, base), [plan, base]);
    const { config, encodings } = plan.chart;
    const viewFilters = encodings.filters;
    const allFields = useMemo(() => getAllFields(encodings), [encodings]);
    const filters = useMemo(() => {
        const mark = toJS(selectedMarkObject);
        const entries: [string, any][] = Object.entries(mark).filter(
            (x): x is [string, any] => ![MEA_KEY_ID, MEA_VAL_ID, COUNT_FIELD_ID].includes(x[0]) && isNotEmpty(x[1])
        );
        if (isNotEmpty(mark[MEA_KEY_ID]) && isNotEmpty(mark[MEA_VAL_ID])) {
            entries.push([mark[MEA_KEY_ID] as string, mark[MEA_VAL_ID]]);
        }
        return entries.map(([k, v]): IVisFilter => ({ fid: k, rule: { type: 'one of', value: [v] } }));
    }, [selectedMarkObject]);
    const computedFields = useMemo(() => allFields.filter((x) => x.fid !== COUNT_FIELD_ID && x.computed && x.expression && x.aggName !== 'expr'), [allFields]);

    const filteredComputation = useMemo((): IComputationFunction => {
        return (query) =>
            computation(
                addTransformForQuery(
                    addFilterForQuery(
                        query,
                        viewFilters
                            .map((f) => ({ fid: f.fid, rule: f.rule }))
                            .filter((x): x is IVisFilter => !!x.rule)
                            .concat(filters)
                    ),
                    computedFields.map((x) => ({
                        expression: processExpression(x.expression!, allFields, config),
                        key: x.fid!,
                    }))
                )
            );
    }, [computation, filters, computedFields, allFields, config, viewFilters]);

    const metas = useMemo(() => {
        return allFields.filter((x) => x.aggName !== 'expr').filter((x) => ![MEA_KEY_ID, MEA_VAL_ID, COUNT_FIELD_ID].includes(x.fid));
    }, [allFields]);

    return (
        <Dialog
            open={showDataBoard}
            onOpenChange={() => {
                vizStore.setShowDataBoard(false);
            }}
        >
            <DialogContent>
                <div className="mt-4">
                    <DataTable hideProfiling={hideProfiling} size={100} computation={filteredComputation} metas={metas} disableFilter displayOffset={config.timezoneDisplayOffset} />
                </div>
            </DialogContent>
        </Dialog>
    );
});

export default DataBoard;
