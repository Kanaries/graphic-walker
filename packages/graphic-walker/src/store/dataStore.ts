import { IAnalyticType, IColumnarDataset, IDataSource, IMutField, IRow, ISemanticType, IStoInfo, IStoInfoV2, IStoInfoV2SchemaUrl } from '../interfaces';
import { forwardVisualConfigs, visSpecDecoder } from '../utils/save';
import { uniqueId } from '../models/utils';
import { convertChart, exportFullRaw, fromFields, fromSnapshot } from '../models/visSpecHistory';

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

    // The persisted notebook format materializes the library default.
    // Remember which lists were synthesized here until the editor saves its own
    // list. A V2 file's explicit renderer must never be stripped on import.
    private readonly implicitRenderers = new WeakSet<string[]>();

    specsForEditor(metaId: string) {
        const specs = this.visDict[metaId];
        if (!this.implicitRenderers.has(specs)) return specs;
        return specs.map((raw) => {
            const snapshot = JSON.parse(raw);
            delete snapshot.base.layout.renderer;
            return JSON.stringify(snapshot);
        });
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
            for (const specs of Object.values(data.specDict)) this.implicitRenderers.delete(specs);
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
            this.visDict = data.specDict;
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
                    this.implicitRenderers.add(visDict[id]);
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
                    const key = encodeMeta(x.encodings.dimensions.concat(x.encodings.measures).filter((x) => !x.computed));
                    const store = visDict[key] || visDict[defaultId];
                    store.push(exportFullRaw(fromSnapshot(convertChart(visSpecDecoder(forwardVisualConfigs(x))))));
                });
            }
            this.metaDict = metaDict;
            this.visDict = visDict;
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
        if (!this.visDict[metaId]) {
            this.visDict[metaId] = [exportFullRaw(fromFields(fields, 'Chart 1'))];
            this.implicitRenderers.add(this.visDict[metaId]);
        }
        return metaId;
    }
}

function encodeMeta(
    m: {
        name?: string;
        analyticType: IAnalyticType;
        semanticType: ISemanticType;
    }[]
) {
    return m
        .map((x) => `${x.name}-${x.analyticType[0]}-${x.semanticType[0]}`)
        .sort()
        .join(',');
}
