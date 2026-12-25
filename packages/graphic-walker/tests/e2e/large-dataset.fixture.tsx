import React from 'react';
import { createRoot } from 'react-dom/client';
// The editor and the queries on rows come from the published entry point.
import { createMemoryProvider, DataSourceSegmentComponent, getComputation, GraphicWalker } from '@kanaries/graphic-walker';
// The memory budget is no public option, so the test of the storage builds a client of its own.
import { EngineClient } from '../../src/computation/engine/client';
import { openFile } from '../../src/computation/engine/files';
import { createEngineWorker } from '../../src/services';
import type { IDataQueryPayload, IRow } from '../../src/interfaces';
import type { VizSpecStore } from '../../src/store/visualSpecStore';
import { emptyEncodings, emptyVisualConfig, emptyVisualLayout } from '../../src/utils/save';
import { saleOf, salesCsv } from './large-dataset.data';

export interface EngineComparison {
    /** What the queries give, as text, one query after the other. */
    rows: string[];
    auto: string[];
    /** Workers started for these queries. */
    workersForRows: number;
    workersForAuto: number;
}
export interface SpillReport {
    /** Chunks on disk while the dataset is open. */
    chunksOnDisk: number;
    rowCount: number;
    /** Rows that were read back and differ from the file, by number. */
    wrongRows: number[];
    checkedRows: number;
    unitsByRegion: Record<string, number>;
    databasesAfterwards: string[];
}
export interface LargeDatasetFixture {
    /** Draws the total of a measure for each value of a dimension as bars. Both are given by name. */
    drawBars(dimension: string, measure: string): void;
    workersStarted(): number;
    spillDatabases(): Promise<string[]>;
    compareEngines(rowCount: number, queries: IDataQueryPayload[]): Promise<EngineComparison>;
    spill(rowCount: number, budget: number): Promise<SpillReport>;
}
declare global {
    interface Window {
        large: LargeDatasetFixture;
    }
}

let workersStarted = 0;
window.Worker = class extends Worker {
    constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        workersStarted++;
    }
};

let editor: { readonly current: Pick<VizSpecStore, 'exportCode' | 'importCode'> | null } | undefined;

function drawBars(dimension: string, measure: string) {
    const store = editor?.current;
    if (!store) throw new Error('The editor is not mounted yet.');
    const [{ encodings }] = store.exportCode();
    const named = (name: string) => [...encodings.dimensions, ...encodings.measures].filter((field) => field.name === name);
    store.importCode([
        {
            visId: 'bars',
            name: 'Bars',
            encodings: { ...emptyEncodings, dimensions: encodings.dimensions, measures: encodings.measures, rows: named(measure), columns: named(dimension) },
            config: { ...emptyVisualConfig, geoms: ['bar'] },
            layout: { ...emptyVisualLayout, renderer: 'vega-lite', useSvg: true },
        },
    ]);
}

async function spillDatabases(): Promise<string[]> {
    const databases = await indexedDB.databases();
    return databases.flatMap(({ name }) => (name?.startsWith('graphic-walker-spill-') ? [name] : []));
}

function countChunks(database: string): Promise<number> {
    return new Promise((resolve, reject) => {
        const opening = indexedDB.open(database);
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
            const counting = opening.result.transaction('chunks').objectStore('chunks').count();
            counting.onerror = () => reject(counting.error);
            counting.onsuccess = () => {
                opening.result.close();
                resolve(counting.result);
            };
        };
    });
}

/** The same text for the same rows, whatever the order of their keys. A missing key counts as undefined. */
const textOf = (rows: IRow[]) => rows.map((row) => JSON.stringify(Object.fromEntries(Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1))))).join('\n');

async function compareEngines(rowCount: number, queries: IDataQueryPayload[]): Promise<EngineComparison> {
    const data: IRow[] = Array.from({ length: rowCount }, (_, row) => {
        const { Units, ...sale } = saleOf(row);
        // One row in ten has no units, in the three ways a value can be missing or odd.
        if (row % 30 === 0) return { ...sale, Units: null, at: new Date(row) };
        return row % 30 === 10 ? { ...sale, at: new Date(row) } : { ...sale, Units, at: new Date(row) };
    });
    const run = async (engine: 'rows' | 'auto') => {
        const compute = getComputation(data, { engine });
        const before = workersStarted;
        const results: string[] = [];
        for (const query of queries) results.push(textOf(await compute(query)));
        return { results, workers: workersStarted - before };
    };
    const [rows, auto] = [await run('rows'), await run('auto')];
    return { rows: rows.results, auto: auto.results, workersForRows: rows.workers, workersForAuto: auto.workers };
}

async function spill(rowCount: number, budget: number): Promise<SpillReport> {
    const before = new Set(await spillDatabases());
    const client = new EngineClient({ createWorker: createEngineWorker, budget });
    const dataset = await openFile(client, new Blob([salesCsv(rowCount)]), { format: 'csv' });
    const [database] = (await spillDatabases()).filter((name) => !before.has(name));
    const chunksOnDisk = database ? await countChunks(database) : 0;

    const names = dataset.meta.map(({ name }) => name!);
    const wrongRows: number[] = [];
    let checkedRows = 0;
    const pageSize = 20_000;
    for (let offset = 0; offset < rowCount; offset += pageSize) {
        const rows = await dataset.readRows(offset, pageSize);
        rows.forEach((row, i) => {
            const sale = saleOf(offset + i);
            if (!dataset.meta.every(({ fid }, column) => row[fid] === sale[names[column] as keyof typeof sale])) wrongRows.push(offset + i);
        });
        checkedRows += rows.length;
    }
    const fidOf = (name: string) => dataset.meta[names.indexOf(name)].fid;
    const totals = await dataset.computation({
        workflow: [
            { type: 'view', query: [{ op: 'aggregate', groupBy: [fidOf('Region')], measures: [{ field: fidOf('Units'), agg: 'sum', asFieldKey: 'total' }] }] },
        ],
    });
    dataset.dispose();
    const deadline = Date.now() + 5000;
    let left = await spillDatabases();
    while (left.includes(database) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        left = await spillDatabases();
    }
    return {
        chunksOnDisk,
        rowCount: dataset.rowCount,
        wrongRows,
        checkedRows,
        unitsByRegion: Object.fromEntries(totals.map((row) => [row[fidOf('Region')], row.total])),
        databasesAfterwards: left.filter((name) => !before.has(name)),
    };
}

window.large = { drawBars, workersStarted: () => workersStarted, spillDatabases, compareEngines, spill };

const provider = createMemoryProvider();

createRoot(document.getElementById('root')!).render(
    <DataSourceSegmentComponent provider={provider} appearance="light">
        {({ storeRef, computation, meta, onMetaChange, datasetName }) => {
            editor = storeRef;
            return (
                <div data-testid="editor" data-dataset={datasetName} data-fields={meta.map(({ name }) => name).join()} style={{ flex: 1, minHeight: 0 }}>
                    <GraphicWalker storeRef={storeRef} computation={computation} fields={meta} onMetaChange={onMetaChange} appearance="light" />
                </div>
            );
        }}
    </DataSourceSegmentComponent>,
);
