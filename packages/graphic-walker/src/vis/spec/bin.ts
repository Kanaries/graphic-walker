import { IRow } from '@/interfaces';

export function addBinStep(encoding: { [key: string]: any }, dataSource: readonly IRow[]) {
    Object.keys(encoding).forEach((c) => {
        if (!encoding[c].bin) return;
        const key = encoding[c].field.replace('[0]', '');
        const data = dataSource.find((row) => row[key])?.[key];
        if (data) {
            encoding[c].bin.step = data[1] - data[0];
        }
    });
    return encoding;
}
