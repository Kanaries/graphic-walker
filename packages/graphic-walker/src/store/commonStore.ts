import { makeAutoObservable, observable, runInAction, toJS } from 'mobx';
import { IColumnarDataset, IDataSetInfo, IDataSourceProvider, IMutField, IRow } from '../interfaces';
import { transData } from '../dataSource/utils';

export class CommonStore {
    public tmpDSName: string = '';
    public tmpDSRawFields: IMutField[] = [];
    public tmpDataSource: IRow[] = [];
    /** Set instead of `tmpDataSource` when the file was too large to read into rows. Owned by this store until it is committed. */
    public tmpDataset: IColumnarDataset | null = null;
    /** Why the last dataset could not be handed to the provider. */
    public commitError: string | null = null;
    public showDSPanel: boolean = false;
    public provider: IDataSourceProvider;
    private onCommitDS: (datasetId: string) => void;
    private loading: AbortController | null = null;
    public displayOffset: number | undefined;
    constructor(provider: IDataSourceProvider, onCommitDS: (datasetId: string) => void, config: {displayOffset?: number}) {
        this.provider = provider;
        this.onCommitDS = onCommitDS;
        this.displayOffset = config.displayOffset;
        makeAutoObservable<CommonStore, 'loading'>(this, {
            tmpDataSource: observable.ref,
            tmpDataset: observable.ref,
            // A copy made by mobx would no longer be the object the host passed in.
            provider: observable.ref,
            loading: false,
        });
    }
    public get tmpRowCount() {
        return this.tmpDataset ? this.tmpDataset.rowCount : this.tmpDataSource.length;
    }
    public setShowDSPanel(show: boolean) {
        this.showDSPanel = show;
        if (!show) this.releaseTempDataset();
    }
    /** Starts reading a file and gives up on the one before. A reader must drop its result once the signal is aborted. */
    public startLoading(): AbortSignal {
        this.cancelLoading();
        const loading = new AbortController();
        this.loading = loading;
        return loading.signal;
    }
    public cancelLoading() {
        this.loading?.abort();
        this.loading = null;
    }
    /** Stops a file that is still being read and frees the dataset that was not committed. */
    public releaseTempDataset() {
        this.cancelLoading();
        if (!this.tmpDataset) return;
        this.tmpDataset.dispose();
        this.tmpDataset = null;
        this.tmpDSRawFields = [];
    }
    public initTempDS() {
        this.releaseTempDataset();
        this.tmpDSName = 'New Dataset';
        this.tmpDSRawFields = [];
        this.tmpDataSource = [];
    }
    public updateTempFields(fields: IMutField[]) {
        this.tmpDSRawFields = fields;
    }

    public updateTempDatasetMetas(fid: string, diffMeta: Partial<IMutField>) {
        const field = this.tmpDSRawFields.find((f) => f.fid === fid);
        if (field) {
            for (let mk in diffMeta) {
                field[mk] = diffMeta[mk];
            }
        }
    }

    public updateTempFieldAnalyticType(fieldKey: string, analyticType: IMutField['analyticType']) {
        const field = this.tmpDSRawFields.find((f) => f.fid === fieldKey);
        if (field) {
            field.analyticType = analyticType;
        }
    }

    public updateTempFieldSemanticType(fieldKey: string, semanticType: IMutField['semanticType']) {
        const field = this.tmpDSRawFields.find((f) => f.fid === fieldKey);
        if (field) {
            field.semanticType = semanticType;
        }
    }

    public updateTempName(name: string) {
        this.tmpDSName = name;
    }

    public updateTempDS(rawData: IRow[]) {
        const result = transData(rawData);
        this.releaseTempDataset();
        this.tmpDataSource = result.dataSource;
        this.tmpDSRawFields = result.fields;
    }

    /** Shows a dataset in columns. The store disposes it unless it is committed. */
    public updateTempDataset(dataset: IColumnarDataset, name: string) {
        // This file has been read to the end: its signal must not fire any more.
        this.loading = null;
        this.releaseTempDataset();
        this.tmpDataSource = [];
        this.tmpDataset = dataset;
        this.tmpDSRawFields = dataset.meta.slice();
        this.tmpDSName = name;
    }

    /**
     * update temp dataset (standard) with dataset info
     * @param dataset
     */
    public updateTempSTDDS(dataset: IDataSetInfo) {
        this.releaseTempDataset();
        this.tmpDataSource = dataset.dataSource;
        this.tmpDSRawFields = dataset.rawFields;
        this.tmpDSName = dataset.name;
    }

    public async commitTempDS() {
        const { tmpDSName, tmpDSRawFields, tmpDataSource, tmpDataset, provider } = this;
        const meta = toJS(tmpDSRawFields);
        // From here on the provider owns the dataset, so resetting the dialog must not free it.
        this.tmpDataset = null;
        this.commitError = null;
        this.setShowDSPanel(false);
        this.initTempDS();
        let datasetId: string;
        try {
            datasetId = tmpDataset
                ? await provider.addDataset!(tmpDataset, meta, tmpDSName)
                : await provider.addDataSource(tmpDataSource, meta, tmpDSName);
        } catch (error) {
            tmpDataset?.dispose();
            runInAction(() => {
                this.commitError = error instanceof Error ? error.message : String(error);
            });
            return;
        }
        this.onCommitDS(datasetId);
    }

    public clearCommitError() {
        this.commitError = null;
    }

    public startDSBuildingTask() {
        this.initTempDS();
        this.clearCommitError();
        this.showDSPanel = true;
    }

    public setDisplayOffset(displayOffset?: number) {
        this.displayOffset = displayOffset;
    }
}
