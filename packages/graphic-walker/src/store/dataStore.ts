import { IAnalyticType, IColumnarDataset, IDataSource, IMutField, IRow, ISemanticType, IStoInfo, IStoInfoV2, IStoInfoV2SchemaUrl } from '../interfaces';
import { MEA_KEY_ID, MEA_VAL_ID } from '../constants';
import { forwardVisualConfigs, visSpecDecoder, withoutRenderer } from '../utils/save';
import { uniqueId } from '../models/utils';
import { convertChart, exportFullRaw, fromFields, fromSnapshot, type VisSpecWithHistory } from '../models/visSpecHistory';

/** A dataset that is not held as rows. It cannot be part of `exportData()`. */
export interface IStoredColumnarDataset {
    id: string;
    metaId: string;
    name: string;
    dataset: IColumnarDataset;
}

export type IStoredDataset = Required<IDataSource> | IStoredColumnarDataset;

export const isColumnar = (stored: IStoredDataset): stored is IStoredColumnarDataset => 'dataset' in stored;

export class DataStore {
    metaDict: Record<string, IMutField[]> = {};
    metaMap: Record<string, string> = {};
    visDict: Record<string, string[]> = {};
    dataSources: IStoredDataset[] = [];

    // Standalone migrations retain the canonical notebook format. A provider lets
    // the editor decide the renderer, even if the chart is exported before opening.
    constructor(private readonly options: { deferRenderer?: boolean } = {}) {}

    private initialSpec(history: VisSpecWithHistory) {
        return exportFullRaw(this.options.deferRenderer ? { ...history, base: withoutRenderer(history.base) } : history);
    }

    // The editor reads the first chart as soon as a dataset is selected.
    ensureSpecs(metaId: string) {
        const fields = this.metaDict[metaId];
        if (fields && !this.visDict[metaId]?.length) {
            this.visDict[metaId] = [this.initialSpec(fromFields(fields, 'Chart 1'))];
        }
        return this.visDict[metaId];
    }

    updateDatasetMetas(id: string, fid: string, diffMeta: Partial<IMutField>) {
        const field = this.metaDict[id].find((f) => f.fid === fid);
        if (field) {
            for (let mk in diffMeta) {
                field[mk] = diffMeta[mk];
            }
        }
    }

    /**
     * Replaces everything in the store.
     * @param columnar tables of `data.datasets` that were read into columns, by position
     * @returns the datasets in columns that were replaced. The caller has to dispose them.
     */
    importData(data: IStoInfo, columnar: (IColumnarDataset | undefined)[] = []): IColumnarDataset[] {
        if (!Array.isArray(data?.datasets)) {
            throw new Error('This is not a file exported by Graphic Walker.');
        }
        const replaced = this.dataSources;
        if (data.$schema === IStoInfoV2SchemaUrl) {
            const metaMap: Record<string, string> = {};
            Object.keys(data.metaDict).forEach((k) => {
                const meta = data.metaDict[k];
                metaMap[encodeMeta(meta)] = k;
            });
            this.dataSources = data.datasets.map((source, i) => {
                const dataset = columnar[i];
                return dataset ? { id: source.id, metaId: source.metaId, name: source.name, dataset } : source;
            });
            this.metaDict = data.metaDict;
            this.metaMap = metaMap;
            this.visDict = { ...data.specDict };
        } else {
            const metaDict: Record<string, IMutField[]> = {};
            const dsDict = Object.fromEntries(data.dataSources.map((x) => [x.id, x]));
            const dataSources: Required<IDataSource>[] = [];
            const metaMap: Record<string, string> = {};
            const visDict: Record<string, string[]> = {};
            data.datasets.forEach(({ dsId, id, name, rawFields }) => {
                const key = encodeMeta(rawFields);
                if (metaMap[key]) {
                    id = metaMap[key];
                } else {
                    metaMap[key] = id;
                    metaDict[id] = rawFields;
                    visDict[id] = [];
                }
                const ds = dsDict[dsId]!;
                dataSources.push({
                    data: ds.data,
                    id: dsId,
                    metaId: id,
                    name,
                });
            });
            const [defaultId] = Object.keys(metaDict);
            if (defaultId) {
                data.specList.forEach((x) => {
                    const fields = x.encodings.dimensions.concat(x.encodings.measures);
                    const key = encodeMeta(fields.filter((f) => !f.computed && f.fid !== MEA_KEY_ID && f.fid !== MEA_VAL_ID));
                    const store = visDict[metaMap[key] ?? defaultId];
                    store.push(this.initialSpec(fromSnapshot(convertChart(visSpecDecoder(forwardVisualConfigs(x))))));
                });
            }
            this.metaDict = metaDict;
            this.metaMap = metaMap;
            this.visDict = visDict;
            for (const id of Object.keys(metaDict)) this.ensureSpecs(id);
            this.dataSources = dataSources;
        }
        return replaced.filter(isColumnar).map((x) => x.dataset);
    }

    /** Everything but the datasets in columns. Their fields and charts are kept for when the same data is loaded again. */
    exportData(): IStoInfoV2 {
        return {
            $schema: IStoInfoV2SchemaUrl,
            datasets: this.dataSources.filter((x): x is Required<IDataSource> => !isColumnar(x)),
            metaDict: this.metaDict,
            specDict: this.visDict,
        };
    }

    addDataSource(data: { data: IRow[]; fields: IMutField[]; name: string }) {
        const id = uniqueId();
        this.dataSources.push({ data: data.data, id, metaId: this.registerMeta(data.fields), name: data.name });
        return id;
    }

    addDataset(data: { dataset: IColumnarDataset; fields: IMutField[]; name: string }) {
        const id = uniqueId();
        this.dataSources.push({ dataset: data.dataset, id, metaId: this.registerMeta(data.fields), name: data.name });
        return id;
    }

    /** Datasets with the same fields share their meta and their charts. */
    private registerMeta(fields: IMutField[]) {
        const metaKey = encodeMeta(fields);
        if (!this.metaMap[metaKey]) {
            this.metaMap[metaKey] = uniqueId();
        }
        const metaId = this.metaMap[metaKey];
        this.metaDict[metaId] = fields;
        this.ensureSpecs(metaId);
        return metaId;
    }
}

function encodeMeta(
    m: {
        fid: string;
        name?: string;
        analyticType: IAnalyticType;
        semanticType: ISemanticType;
    }[]
) {
    // Datasets can share a chart only when the same field ids refer to the
    // same columns. CSV imports assign ids by position, even after reordering.
    return JSON.stringify(m.map(x => JSON.stringify([x.fid, x.name ?? x.fid, x.analyticType, x.semanticType])).sort());
}
