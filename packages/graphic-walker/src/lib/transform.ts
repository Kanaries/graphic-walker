import { IFieldTransform, IRow } from '../interfaces';
import { dataframe2Dataset, dataset2DataFrame, execExpression } from './execExp';

export async function transformData(data: IRow[], trans: IFieldTransform[]) {
    // without a row there is no telling the columns, and nothing to compute
    if (data.length === 0) return data;
    let df = dataset2DataFrame(data);
    // Pass the length separately because rows of empty objects produce no columns.
    for (let i = 0; i < trans.length; i++) {
        const field = trans[i];
        df = await execExpression(field.expression, df, data.length);
    }
    return dataframe2Dataset(df);
}
