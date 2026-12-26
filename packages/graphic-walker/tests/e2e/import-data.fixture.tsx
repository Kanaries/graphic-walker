import React from 'react';
import { createRoot } from 'react-dom/client';
import { GraphicWalker } from '../../src/root';
import { DataSourceSegmentComponent } from '../../src/dataSource';
import { createMemoryProvider } from '../../src/dataSourceProvider';
import type { IComputationFunction, IMutField } from '../../src/interfaces';
import type { VizSpecStore } from '../../src/store/visualSpecStore';

declare global {
    interface Window {
        /** the editor with the dataset in use, for steps that the mouse cannot do reliably */
        imported?: { meta: IMutField[]; computation: IComputationFunction; store: () => VizSpecStore | null };
    }
}

const provider = createMemoryProvider();

createRoot(document.getElementById('root')!).render(
    <DataSourceSegmentComponent provider={provider}>
        {(props) => {
            window.imported = { meta: props.meta, computation: props.computation, store: () => props.storeRef.current };
            return (
                <GraphicWalker storeRef={props.storeRef} computation={props.computation} fields={props.meta} onMetaChange={props.onMetaChange} hideProfiling={false} />
            );
        }}
    </DataSourceSegmentComponent>
);
