import { IExpParameter, IExpression, IPaintMap, IPaintMapV2, IRow } from '../interfaces';
import { isNotEmpty } from '../utils';
import { binValues } from './op/bin';
import dateTimeDrill from './op/dateTimeDrill';
import dateTimeFeature from './op/dateTimeFeature';
import { calcPaintMap, calcPaintMapV2 } from './paint';
import { expr } from './sql';

export interface IDataFrame {
    [key: string]: any[];
}

export async function execExpression(exp: IExpression, dataFrame: IDataFrame, rowCount?: number): Promise<IDataFrame> {
    const { op, params, num } = exp;
    const len = rowCount ?? dataFrame[Object.keys(dataFrame)[0]]?.length ?? 0;
    // A profile can refer to a field absent from every selected row. Keep those rows without adding a phantom input column.
    const source = params[0];
    if (op === 'bin' && params.length === 1 && source.type === 'field' && !Object.prototype.hasOwnProperty.call(dataFrame, source.value)) {
        return { ...dataFrame, [exp.as]: new Array(len).fill(null) };
    }
    const subFrame: IDataFrame = { ...dataFrame };
    for (let param of params) {
        switch (param.type) {
            case 'field':
                subFrame[param.value] = dataFrame[param.value];
                break;
            case 'constant':
                subFrame[param.value] = new Array(len).fill(param.value);
                break;
            case 'expression':
                let f = await execExpression(param.value, dataFrame, len);
                Object.keys(f).forEach((key) => {
                    subFrame[key] = f[key];
                });
                break;
            case 'value':
            default:
                break;
        }
    }
    switch (op) {
        case 'one':
            return one(exp.as, params, subFrame);
        case 'log':
            return log(exp.as, params, subFrame, num);
        case 'log2':
            return log(exp.as, params, subFrame, 2);
        case 'log10':
            return log(exp.as, params, subFrame, 10);
        case 'binCount':
            return binCount(exp.as, params, subFrame, num);
        case 'bin':
            return bin(exp.as, params, subFrame, num);
        case 'dateTimeDrill':
            return dateTimeDrill(exp.as, params, subFrame);
        case 'dateTimeFeature':
            return dateTimeFeature(exp.as, params, subFrame);
        case 'paint':
            return await paint(exp.as, params, subFrame);
        case 'expr':
            return execSQL(exp.as, params, subFrame);
        default:
            return subFrame;
    }
}

function bin(resKey: string, params: IExpParameter[], data: IDataFrame, binSize: number | undefined = 10): IDataFrame {
    const { value: fieldKey } = params[0];
    return {
        ...data,
        [resKey]: binValues(data[fieldKey], binSize),
    };
}

function binCount(resKey: string, params: IExpParameter[], data: IDataFrame, binSize: number | undefined = 10): IDataFrame {
    const { value: fieldKey } = params[0];
    const fieldValues = data[fieldKey] as (number | null | undefined)[];

    // Only the values that are present are ranked; a missing value is in no bucket.
    const ranked = fieldValues.flatMap((val, index) => (isNotEmpty(val) ? [{ val, index }] : [])).sort((a, b) => a.val - b.val);
    const groupSize = ranked.length / binSize;
    const newValues: (number | null)[] = new Array(fieldValues.length).fill(null);
    ranked.forEach((item, orderIndex) => {
        let bIndex = Math.floor(orderIndex / groupSize);
        if (bIndex === binSize) bIndex = binSize - 1;
        newValues[item.index] = bIndex + 1;
    });
    return {
        ...data,
        [resKey]: newValues,
    };
}

function log(resKey: string, params: IExpParameter[], data: IDataFrame, baseNum: number | undefined = 10): IDataFrame {
    const { value: fieldKey } = params[0];
    const fieldValues = data[fieldKey];
    const newField = fieldValues.map((v: number | null | undefined) => (isNotEmpty(v) ? Math.log(v) / Math.log(baseNum) : null));
    return {
        ...data,
        [resKey]: newField,
    };
}

function one(resKey: string, params: IExpParameter[], data: IDataFrame): IDataFrame {
    // const { value: fieldKey } = params[0];
    if (Object.keys(data).length === 0) return data;
    const len = data[Object.keys(data)[0]].length;
    const newField = new Array(len).fill(1);
    return {
        ...data,
        [resKey]: newField,
    };
}

async function paint(resKey: string, params: IExpParameter[], data: IDataFrame): Promise<IDataFrame> {
    const param = params.find((x) => x.type === 'newmap');
    if (!param) {
        const oldParam = params.find((x) => x.type === 'map');
        if (!oldParam) return data;
        const map: IPaintMap = oldParam.value;
        return {
            ...data,
            [resKey]: await calcPaintMap(data[map.x], data[map.y], map),
        };
    }
    const map: IPaintMapV2 = param.value;
    return {
        ...data,
        [resKey]: await calcPaintMapV2(dataframe2Dataset(data), map),
    };
}

function execSQL(resKey: string, params: IExpParameter[], data: IDataFrame): IDataFrame {
    const param = params.find((x) => x.type === 'sql');
    if (!param) return data;
    const result = expr(param.value, data);
    if (result instanceof Array) {
        return {
            ...data,
            [resKey]: result,
        };
    } else {
        const firstKey = Object.keys(data)[0];
        if (!firstKey) return data;
        return {
            ...data,
            [resKey]: new Array(data[firstKey].length).fill(result),
        };
    }
}

/** The columns are the keys of all rows, in the order they first appear. A row without a key gets `undefined` there. */
export function dataset2DataFrame(dataset: IRow[]): IDataFrame {
    const dataFrame: IDataFrame = {};
    if (dataset.length === 0) return dataFrame;
    const keys = new Set<string>();
    for (const row of dataset) {
        for (const key of Object.keys(row)) keys.add(key);
    }
    keys.forEach((k) => {
        dataFrame[k] = dataset.map((row) => row[k]);
    });
    return dataFrame;
}

export function dataframe2Dataset(dataFrame: IDataFrame): IRow[] {
    const cols = Object.keys(dataFrame);
    if (cols.length === 0) return [];
    const dataset: IRow[] = [];
    const len = dataFrame[Object.keys(dataFrame)[0]].length;
    for (let i = 0; i < len; i++) {
        const row: IRow = {};
        cols.forEach((k) => {
            row[k] = dataFrame[k][i];
        });
        dataset.push(row);
    }
    return dataset;
}
