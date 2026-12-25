import { makeAutoObservable, observable, toJS } from 'mobx';
import { IDataSetInfo, IDataSourceProvider, IMutField, IRow } from '../interfaces';
import { importColumn, transData } from '../dataSource/utils';
import type { IColumnNotice, IColumnOptions } from '../lib/inferColumn';
import type { IDateOrder } from '../lib/parseCell';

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
    public showDSPanel: boolean = false;
    public provider: IDataSourceProvider;
    private onCommitDS: (datasetId: string) => void;
    public displayOffset: number | undefined;
    constructor(provider: IDataSourceProvider, onCommitDS: (datasetId: string) => void, config: {displayOffset?: number}) {
        this.provider = provider;
        this.onCommitDS = onCommitDS;
        this.displayOffset = config.displayOffset;
        makeAutoObservable<CommonStore, 'tmpRawRows'>(this, {
            tmpDataSource: observable.ref,
            tmpRawRows: observable.ref,
        });
    }
    public setShowDSPanel(show: boolean) {
        this.showDSPanel = show;
    }
    public initTempDS() {
        this.tmpDSName = 'New Dataset';
        this.tmpDSRawFields = [];
        this.tmpDataSource = [];
        this.tmpDSNotices = {};
        this.tmpDSReads = {};
        this.tmpDateOrders = {};
        this.tmpRawRows = [];
    }
    public updateTempFields(fields: IMutField[]) {
        this.tmpDSRawFields = fields;
    }

    public updateTempDatasetMetas(fid: string, diffMeta: Partial<IMutField>) {
        const field = this.tmpDSRawFields.find((f) => f.fid === fid);
        if (field) {
            if (diffMeta.semanticType && diffMeta.semanticType !== field.semanticType) {
                this.readTempField(fid, { semanticType: diffMeta.semanticType });
            }
            for (let mk in diffMeta) {
                field[mk] = diffMeta[mk];
            }
        }
    }

    /** Reads the cells of one field again from the file, for a type or an order of day and month that the user chose. */
    public readTempField(fid: string, options: Pick<IColumnOptions, 'semanticType' | 'dateOrder'>) {
        const field = this.tmpDSRawFields.find((f) => f.fid === fid);
        if (!field) return;
        const offset = new Date().getTimezoneOffset();
        const dateOrder = (this.tmpDateOrders[fid] = options.dateOrder ?? this.tmpDateOrders[fid]);
        const path = toJS(field.path) ?? [fid];
        const { values, semanticType, analyticType, geoRole, notices } = importColumn(this.tmpRawRows, path, { ...options, dateOrder, offset });
        this.tmpDataSource = this.tmpDataSource.map((row, i) => ({ ...row, [fid]: values[i] }));
        Object.assign(field, { semanticType, analyticType, geoRole, offset: semanticType === 'temporal' ? offset : undefined });
        this.tmpDSNotices = { ...this.tmpDSNotices, [fid]: notices };
        this.tmpDSReads = { ...this.tmpDSReads, [fid]: (this.tmpDSReads[fid] ?? 0) + 1 };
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
        this.tmpDataSource = result.dataSource;
        this.tmpDSRawFields = result.fields;
        this.tmpDSNotices = result.notices;
        this.tmpRawRows = rawData;
    }
    /**
     * update temp dataset (standard) with dataset info
     * @param dataset
     */
    public updateTempSTDDS(dataset: IDataSetInfo) {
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
        this.tmpDataSource = rows;
        this.tmpDSNotices = notices;
        this.tmpRawRows = dataset.dataSource;
        this.tmpDSName = dataset.name;
    }

    public commitTempDS() {
        const { tmpDSName, tmpDSRawFields, tmpDataSource } = this;
        this.provider.addDataSource(toJS(tmpDataSource), toJS(tmpDSRawFields), tmpDSName).then(this.onCommitDS);
        this.setShowDSPanel(false);
        this.initTempDS();
    }

    public startDSBuildingTask() {
        this.initTempDS();
        this.showDSPanel = true;
    }

    public setDisplayOffset(displayOffset?: number) {
        this.displayOffset = displayOffset;
    }
}
