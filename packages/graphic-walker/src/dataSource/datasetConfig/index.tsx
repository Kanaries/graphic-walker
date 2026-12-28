import React from 'react';
import DatasetTable from '../../components/dataTable/dataset';
import { observer } from 'mobx-react-lite';
import { useCompututaion, useVizStore } from '../../store';
import { toJS } from 'mobx';

const DatasetConfig = ({ hideProfiling, datasetNames }: { hideProfiling?: boolean; datasetNames?: Record<string, string> }) => {
    const vizStore = useVizStore();
    const computation = useCompututaion();
    const metas = toJS(vizStore.meta);

    return (
        <div className="relative">
            <DatasetTable
                size={100}
                datasetNames={datasetNames}
                metas={metas}
                computation={computation}
                displayOffset={vizStore.config.timezoneDisplayOffset}
                onMetaChange={(fid, fIndex, diffMeta) => {
                    vizStore.updateCurrentDatasetMetas(fid, diffMeta);
                }}
                hideProfiling={hideProfiling}
            />
        </div>
    );
};

export default observer(DatasetConfig);
