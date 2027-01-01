import { useEffect } from 'react';
import type { ISpecProps } from '../interfaces';
import { VegaliteMapper } from '../lib/vl2gw';
import { newChart } from '../models/visSpecHistory';
import { withoutRenderer } from '../utils/save';
import { renderSpec, type VizSpecStore } from './visualSpecStore';

export function useSpecProps(store: VizSpecStore, { spec, chart, vlSpec }: ISpecProps) {
    useEffect(() => {
        if (spec) {
            const { name, visId } = store.currentVis;
            store.replaceNow(withoutRenderer(renderSpec(spec, store.meta, name ?? 'Chart 1', visId)));
        }
    }, [spec, store]);

    useEffect(() => {
        if (chart) store.importCode(chart);
    }, [chart, store]);

    useEffect(() => {
        if (vlSpec) {
            const { name, visId } = store.currentVis;
            const { dimensions, measures } = newChart(store.meta, '').encodings;
            store.replaceNow(withoutRenderer(VegaliteMapper(vlSpec, [...dimensions, ...measures], visId, name ?? 'Chart 1')));
        }
    }, [vlSpec, store]);
}
