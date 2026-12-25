import { makeAutoObservable, observable, runInAction, toJS } from 'mobx';
import { IColumnarDataset, IDataSetInfo, IDataSourceProvider, IMutField, IRow } from '../interfaces';
import { importColumn, transData } from '../dataSource/utils';
import type { IColumnNotice, IColumnOptions } from '../lib/inferColumn';
import type { IDateOrder } from '../lib/parseCell';

type IColumnChoice = Pick<IColumnOptions, 'semanticType' | 'dateOrder'>;

export class CommonStore {
    public tmpDSName: string = '';
    public tmpDSRawFields: IMutField[] = [];
    public tmpDataSource: IRow[] = [];
    /** what the user should know about a field before importing, by fid */
    public tmpDSNotices: Record<string, IColumnNotice[]> = {};
    /** how often the values of a field were read again, by fid */
    public tmpDSReads: Record<string, number> = {};
    private tmpDateOrders: Record<string, IDateOrder | undefined> = {};
    /** the rows as they came from the file, so that a field can be read again as another type */
    private tmpRawRows: readonly IRow[] = [];
    /** Set instead of `tmpDataSource` when the file was too large to read into rows. Owned by this store until it is committed. */
    public tmpDataset: IColumnarDataset | null = null;
    /** The large file is being read again because the user chose another type for a field. `done` is the share read so far, 0 to 1. */
    public tmpRereading: { fid: string; done: number } | null = null;
    /** Why the large file could not be read again. */
    public tmpReadError: string | null = null;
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
        makeAutoObservable<CommonStore, 'loading' | 'tmpRawRows'>(this, {
            tmpDataSource: observable.ref,
            tmpRawRows: observable.ref,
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
        this.tmpRereading = null;
    }
    /** Stops a file that is still being read and frees the dataset that was not committed. */
    public releaseTempDataset() {
        this.cancelLoading();
        if (!this.tmpDataset) return;
        this.tmpDataset.dispose();
        this.tmpDataset = null;
        this.tmpDSRawFields = [];
        this.tmpDSNotices = {};
    }
    public initTempDS() {
        this.releaseTempDataset();
        this.tmpDSName = 'New Dataset';
        this.tmpDSRawFields = [];
        this.setTempRows([], {}, []);
    }
    /** Values, notices and raw rows go together. Nothing of the data before is left. */
    private setTempRows(rows: IRow[], notices: Record<string, IColumnNotice[]>, rawRows: readonly IRow[]) {
        this.tmpDataSource = rows;
        this.tmpDSNotices = notices;
        this.tmpRawRows = rawRows;
        this.tmpDSReads = {};
        this.tmpDateOrders = {};
        this.tmpReadError = null;
    }
    public updateTempFields(fields: IMutField[]) {
        this.tmpDSRawFields = fields;
    }

    public updateTempDatasetMetas(fid: string, diffMeta: Partial<IMutField>) {
        const field = this.tmpDSRawFields.find((f) => f.fid === fid);
        if (field) {
            const { semanticType, ...others } = diffMeta;
            if (semanticType && semanticType !== field.semanticType) {
                this.readTempField(fid, { semanticType });
            }
            Object.assign(field, others);
        }
    }

    /** Reads the cells of one field again from the file, for a type or an order of day and month that the user chose. */
    public readTempField(fid: string, options: IColumnChoice) {
        const field = this.tmpDSRawFields.find((f) => f.fid === fid);
        if (!field) return;
        const dateOrder = options.dateOrder ?? this.tmpDateOrders[fid];
        if (this.tmpDataset) {
            void this.readDatasetField(this.tmpDataset, field, { ...options, dateOrder });
            return;
        }
        const offset = new Date().getTimezoneOffset();
        const path = toJS(field.path) ?? [fid];
        const { values, notices, ...role } = importColumn(this.tmpRawRows, path, { ...options, dateOrder, offset });
        this.tmpDataSource = this.tmpDataSource.map((row, i) => ({ ...row, [fid]: values[i] }));
        this.applyRead(field, { ...role, offset: role.semanticType === 'temporal' ? offset : undefined }, notices, dateOrder);
    }

    private applyRead(
        field: IMutField,
        { semanticType, analyticType, geoRole, offset }: Pick<IMutField, 'semanticType' | 'analyticType' | 'geoRole' | 'offset'>,
        notices: IColumnNotice[],
        dateOrder: IDateOrder | undefined
    ) {
        const { fid } = field;
        Object.assign(field, { semanticType, analyticType, geoRole, offset });
        this.tmpDateOrders[fid] = dateOrder;
        this.tmpDSNotices = { ...this.tmpDSNotices, [fid]: notices };
        this.tmpDSReads = { ...this.tmpDSReads, [fid]: (this.tmpDSReads[fid] ?? 0) + 1 };
    }

    /** The text of a large file is not kept, so its file is read again. The dataset at hand stays until the new one is there. */
    private async readDatasetField(dataset: IColumnarDataset, field: IMutField, choice: IColumnChoice) {
        const { fid } = field;
        if (!dataset.readAs) {
            if (choice.semanticType) field.semanticType = choice.semanticType;
            return;
        }
        const signal = this.startLoading();
        this.tmpRereading = { fid, done: 0 };
        this.tmpReadError = null;
        const onProgress = (done: number) =>
            runInAction(() => {
                if (!signal.aborted) this.tmpRereading = { fid, done };
            });
        try {
            const next = await dataset.readAs({ [fid]: choice }, { signal, onProgress });
            if (signal.aborted) {
                next.dispose();
                return;
            }
            runInAction(() => {
                this.loading = null;
                this.tmpRereading = null;
                this.tmpDataset = next;
                const read = next.meta.find((f) => f.fid === fid);
                if (read) this.applyRead(field, read, next.notices?.[fid] ?? [], choice.dateOrder);
            });
            dataset.dispose();
        } catch (error) {
            if (signal.aborted) return;
            runInAction(() => {
                this.loading = null;
                this.tmpRereading = null;
                this.tmpReadError = error instanceof Error ? error.message : String(error);
            });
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
            this.updateTempDatasetMetas(fieldKey, { semanticType });
        }
    }

    public updateTempName(name: string) {
        this.tmpDSName = name;
    }

    public updateTempDS(rawData: IRow[]) {
        const result = transData(rawData);
        this.releaseTempDataset();
        this.setTempRows(result.dataSource, result.notices, rawData);
        this.tmpDSRawFields = result.fields;
    }

    /** Shows a dataset in columns. The store disposes it unless it is committed. */
    public updateTempDataset(dataset: IColumnarDataset, name: string) {
        // This file has been read to the end: its signal must not fire any more.
        this.loading = null;
        this.releaseTempDataset();
        this.setTempRows([], dataset.notices ?? {}, []);
        this.tmpDataset = dataset;
        this.tmpDSRawFields = dataset.meta.map((field) => ({ ...field }));
        this.tmpDSName = name;
    }

    /**
     * update temp dataset (standard) with dataset info
     * @param dataset
     */
    public updateTempSTDDS(dataset: IDataSetInfo) {
        this.releaseTempDataset();
        // The types are given, but the cells can still be text: "22" for an age, "" for a missing one.
        const offset = new Date().getTimezoneOffset();
        const rows: IRow[] = dataset.dataSource.map((row) => ({ ...row }));
        const notices: Record<string, IColumnNotice[]> = {};
        this.tmpDSRawFields = dataset.rawFields.map((field) => {
            const { fid, semanticType } = field;
            const { values, notices: fieldNotices } = importColumn(dataset.dataSource, [fid], { semanticType, offset });
            values.forEach((value, i) => (rows[i][fid] = value));
            notices[fid] = fieldNotices;
            return semanticType === 'temporal' ? { ...field, offset: field.offset ?? offset } : field;
        });
        this.setTempRows(rows, notices, dataset.dataSource);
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
