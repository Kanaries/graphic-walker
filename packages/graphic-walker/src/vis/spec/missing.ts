import { IRow } from '../../interfaces';
import { encodeFid } from './encode';

/** The color of a mark whose value on a continuous color channel is missing. */
export const NO_DATA_COLOR = '#808080';

/** Vega-Lite's own width for a bar that is not sized by a band or a field. */
const NO_DATA_BAR_SIZE = 5;

const isContinuous = (channel: any) => channel.type === 'quantitative' || channel.type === 'temporal';
const isDiscrete = (channel: any) => channel.type === 'nominal' || channel.type === 'ordinal';
const missingTest = (field: string) => ({ field, valid: false });

/** Vega-Lite writes a missing number as 0 and a missing date as 1970. A text mark without a value is empty instead. */
export function addMissingTextEncode(encoding: { [key: string]: any }) {
    const { text } = encoding;
    if (text && (text.bin || isContinuous(text))) {
        text.condition = { test: missingTest(text.field), value: '' };
    }
}

/**
 * Vega-Lite filters out the rows that miss a value on a continuous channel, and a category that only has such rows leaves the axis with them.
 * Returns whether to turn that filter off for a bar chart of categories, and in that case gives the bars without a color, opacity or size a fixed one.
 */
export function keepBarsWithoutValue(encoding: { [key: string]: any }, dataSource: readonly IRow[], defaultOpacity: number): boolean {
    const { x, y, color, opacity, size } = encoding;
    if (!x || !y || x.bin || y.bin) return false;
    if (!(isDiscrete(x) && y.type === 'quantitative') && !(isDiscrete(y) && x.type === 'quantitative')) return false;

    const styles = [
        { channel: color, value: NO_DATA_COLOR },
        { channel: opacity, value: defaultOpacity },
        { channel: size, value: NO_DATA_BAR_SIZE },
    ].filter(({ channel }) => channel && (channel.bin || isContinuous(channel)));

    const keys = Object.keys(dataSource[0] ?? {});
    let hasMissing = false;
    for (const channel of [isDiscrete(x) ? y : x, ...styles.map((style) => style.channel)]) {
        const key = keys.find((k) => encodeFid(k) === channel.field.replace('[0]', ''));
        if (key === undefined) return false;
        for (const row of dataSource) {
            const value = row[key];
            if (value === null) {
                hasMissing = true;
            } else if (channel.type === 'quantitative' && !channel.bin && !Number.isFinite(Number(value ?? NaN))) {
                // the filter also protects the stack and the axis from NaN and Infinity
                return false;
            }
        }
    }
    if (!hasMissing) return false;
    for (const { channel, value } of styles) {
        channel.condition = { test: missingTest(channel.field), value };
    }
    return true;
}
