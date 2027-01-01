import { toJS } from 'mobx';
import { observer } from 'mobx-react-lite';
import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCompututaion, useVizStore } from '../store';
import { markSources } from '../store/storeStateLib';
import { datasetComputation, planDatasets } from '../utils/datasets';
import { detailFields, detailPlan, type DetailGroup, type DetailPlan } from './dataBoardQuery';
import DataTable from './dataTable';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';

const DataBoard = observer(function DataBoardModal({ hideProfiling }: { hideProfiling?: boolean }) {
    const { t } = useTranslation();
    const vizStore = useVizStore();
    const base = useCompututaion();
    const { showDataBoard, selectedMarkObject, currentVis } = vizStore;
    const plan = useMemo(() => planDatasets(currentVis), [currentVis]);
    const computation = useMemo(() => datasetComputation(plan, base), [plan, base]);
    const metas = useMemo(() => detailFields(plan.chart), [plan]);
    const details = useMemo(
        () => detailPlan(plan.chart, toJS(selectedMarkObject), computation, markSources.get(selectedMarkObject)),
        [plan, selectedMarkObject, computation]
    );
    const [loaded, setLoaded] = useState<{ plan: DetailPlan; groups: DetailGroup[] | null; index: number }>();
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (details.kind !== 'groups') return;
        let active = true;
        details.load().then(
            groups => { if (active) setLoaded({ plan: details, groups, index: 0 }); },
            () => { if (active) setLoaded({ plan: details, groups: null, index: 0 }); }
        );
        return () => { active = false; };
    }, [details, attempt]);

    const markKey = JSON.stringify(selectedMarkObject, (_, value) => typeof value === 'bigint' ? { bigint: String(value) } : value);

    function renderDetails() {
        if (details.kind === 'missing') return <p>{t('data_table.incomplete_group')}</p>;
        const table = (compute: typeof computation, index: number) => (
            <DataTable key={markKey + ':' + index} hideProfiling={hideProfiling} size={100} computation={compute}
                metas={metas} disableFilter displayOffset={plan.chart.config.timezoneDisplayOffset} />
        );
        if (details.kind === 'rows') return table(details.computation, 0);
        // A different selection must never display the previous box's rows, even while loading.
        if (loaded?.plan !== details) return <p role="status">{t('data_table.groups_loading')}</p>;
        const { groups, index } = loaded;
        if (!groups) return (
            <div role="alert">
                <p>{t('data_table.groups_failed')}</p>
                <Button className="mt-2" onClick={() => { setLoaded(undefined); setAttempt(n => n + 1); }}>
                    {t('chart_notice.retry')}
                </Button>
            </div>
        );
        if (!groups.length) return <p>{t(details.path ? 'data_table.incomplete_group' : 'data_table.no_matching_rows')}</p>;
        return <>
            {groups.length > 1 && (
                <div className="mb-3 space-y-2 text-sm">
                    <p>{t(details.path ? 'data_table.series_hint' : 'data_table.group_hint')}</p>
                    <label className="flex items-center gap-2">
                        {t('data_table.matching_group')}
                        <select className="min-w-0 rounded border bg-background px-2 py-1" value={index} title={groups[index].label}
                            onChange={event => setLoaded({ ...loaded, index: Number(event.target.value) })}>
                            {groups.map((group, i) => <option key={i} value={i}>{group.label}</option>)}
                        </select>
                    </label>
                </div>
            )}
            {table(groups[index].computation, index)}
        </>;
    }

    return (
        <Dialog open={showDataBoard} onOpenChange={() => vizStore.setShowDataBoard(false)}>
            <DialogContent>
                <DialogTitle className="sr-only">{t('App.labels.data_view')}</DialogTitle>
                <div className="mt-4 min-w-0">{renderDetails()}</div>
            </DialogContent>
        </Dialog>
    );
});

export default DataBoard;
