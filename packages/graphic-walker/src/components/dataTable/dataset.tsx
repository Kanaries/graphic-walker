import React, { useMemo, useState } from 'react';
import { DEFAULT_DATASET } from '../../constants';
import type { IComputationFunction, ITableSpecProps } from '../../interfaces';
import { getFieldIdentifier } from '../../utils';
import DataTable from './index';

function scope(fn: IComputationFunction, dataset?: string): IComputationFunction {
    return dataset === undefined ? fn : (query) => fn({ ...query, datasets: [dataset] });
}

/** Each tab is a source table. Sorting, filters and pagination belong to that source. */
const DatasetTable = React.forwardRef<React.ComponentRef<typeof DataTable>, React.ComponentPropsWithoutRef<typeof DataTable> & {
    datasetNames?: Record<string, string>;
}>(function DatasetTable({ datasetNames, metas, computation, profilingComputation, onMetaChange, ...rest }, ref) {
    const ids = Array.from(new Set(metas.map((f) => f.dataset ?? DEFAULT_DATASET)));
    const [selected, select] = useState<string>();
    const active = selected && ids.includes(selected) ? selected : ids[0];
    const fields = ids.length > 1 ? metas.filter((f) => (f.dataset ?? DEFAULT_DATASET) === active) : metas;
    const dataset = fields[0]?.dataset;
    const scoped = useMemo(() => scope(computation, dataset), [computation, dataset]);
    const profiles = useMemo<ITableSpecProps['profilingComputation']>(() => {
        if (!profilingComputation) return undefined;
        return Array.isArray(profilingComputation) ? profilingComputation.map((fn) => scope(fn, dataset)) : scope(profilingComputation, dataset);
    }, [profilingComputation, dataset]);
    return (
        <>
            {ids.length > 1 && (
                <select className="mb-2 rounded border bg-background px-2 py-1 text-sm" aria-label="Dataset" value={active} onChange={(e) => select(e.target.value)}>
                    {ids.map((id) => <option key={id} value={id}>{datasetNames?.[id] || id}</option>)}
                </select>
            )}
            <DataTable {...rest} key={active} ref={ref} metas={fields} computation={scoped} profilingComputation={profiles}
                onMetaChange={onMetaChange && ((_, index, diff) => onMetaChange(getFieldIdentifier(fields[index]), index, diff))} />
        </>
    );
});

export default DatasetTable;
