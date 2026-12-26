import { bigNumToString } from 'apache-arrow/util/bn';

interface ArrowTypeLike {
    scale?: number;
}

// Arrow values are recognised by what the library puts on their prototypes, never by
// `constructor.name`: minifiers rename classes, so a name check only works in development.
// `instanceof` is no substitute, because DuckDB-Wasm carries its own copy of Arrow.
const ARROW_BIG_NUM = Symbol.for('isArrowBigNum');

const isArrowBigNum = (value: any): boolean => value[ARROW_BIG_NUM] === true;

const isArrowVector = (value: any): value is Iterable<unknown> =>
    value[Symbol.isConcatSpreadable] === true && typeof value[Symbol.iterator] === 'function';

const numberOrExactString = (value: string): number | string => {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : value;
};

const scaledIntegerToDecimalString = (value: string, scale: number): string => {
    const sign = value.startsWith('-') ? '-' : '';
    const digits = sign ? value.slice(1) : value;
    const padded = digits.padStart(scale + 1, '0');
    return `${sign}${padded.slice(0, -scale)}.${padded.slice(-scale)}`;
};

export const arrowToJSON = (value: any, type?: ArrowTypeLike): any => {
    if (value === null || value === undefined) return value;
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
    if (Array.isArray(value)) return value.map((item) => arrowToJSON(item));

    if (typeof value === 'object') {
        if (isArrowVector(value)) {
            return Array.from(value).map((item) => arrowToJSON(item));
        }
        if (isArrowBigNum(value)) {
            const integer = bigNumToString(value);
            if (type?.scale) {
                const decimal = Number(integer) / 10 ** type.scale;
                return Number.isSafeInteger(Number(integer)) ? decimal : scaledIntegerToDecimalString(integer, type.scale);
            }
            return numberOrExactString(integer);
        }
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, arrowToJSON(item)]));
    }

    return value;
};

interface ArrowTableLike {
    schema?: { fields?: Array<{ name: string; type?: ArrowTypeLike }> };
    toArray(): Array<{ toJSON(): Record<string, unknown> }>;
}

export const transformData = (table: ArrowTableLike) => {
    const fieldTypes = new Map(table.schema?.fields?.map((field) => [field.name, field.type]) ?? []);
    return table
        .toArray()
        .map((row) => Object.fromEntries(Object.entries(row.toJSON()).map(([key, value]) => [key, arrowToJSON(value, fieldTypes.get(key))])));
};
