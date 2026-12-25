import type { IMutField, IRow } from '../interfaces';
import { IColumnNotice, IColumnOptions, readColumn } from '../lib/inferColumn';
import { isPlainObject } from '../utils/is-plain-object';

export interface IImportedDataset {
    dataSource: IRow[];
    fields: IMutField[];
    /** what the user should know about a column before importing, by fid */
    notices: Record<string, IColumnNotice>;
}

interface IPathNode {
    /** some row holds a value here that is not an object */
    leaf: boolean;
    children: Map<string, IPathNode>;
}

const newNode = (): IPathNode => ({ leaf: false, children: new Map() });

/**
 * The paths of all columns, over all rows: a JSON export leaves out the keys a record has no value for,
 * so the first record alone does not tell. Nested objects are columns by their own keys.
 */
export function columnPaths(rows: readonly unknown[]): string[][] {
    const root = newNode();
    const collect = (node: IPathNode, object: object) => {
        for (const key of Object.keys(object)) {
            let child = node.children.get(key);
            if (!child) node.children.set(key, (child = newNode()));
            const value = object[key];
            if (value === null || value === undefined) continue;
            if (typeof value === 'object' && isPlainObject(value)) collect(child, value);
            else child.leaf = true;
        }
    };
    for (const row of rows) {
        if (isPlainObject(row)) collect(root, row as object);
    }
    const paths: string[][] = [];
    const list = (node: IPathNode, path: string[]) => {
        node.children.forEach((child, key) => {
            const childPath = path.concat(key);
            // An object that is missing in some rows is no column of its own.
            if (child.leaf || child.children.size === 0) paths.push(childPath);
            list(child, childPath);
        });
    };
    list(root, []);
    return paths;
}

function cellAt(row: unknown, path: string[]): unknown {
    let value: any = row;
    for (const key of path) {
        if (value === null || value === undefined) return undefined;
        value = value[key];
    }
    // The keys of a nested object are columns themselves.
    return typeof value === 'object' && isPlainObject(value) ? undefined : value;
}

const nameOf = (path: string[]) => path[path.length - 1];

/** The line break at the end of a CSV file reads as one more row, which has as many cells as the others when there is one column. */
export function dropBlankTail(rows: IRow[]): IRow[] {
    let end = rows.length;
    while (end > 0) {
        const cells = Object.values(rows[end - 1]);
        if (cells.length !== 1 || cells[0] !== '') break;
        end--;
    }
    return end === rows.length ? rows : rows.slice(0, end);
}

/** Reads one column of the rows as they came from the file. */
export function importColumn(rows: readonly unknown[], path: string[], options: IColumnOptions = {}) {
    return readColumn(
        rows.map((row) => cellAt(row, path)),
        nameOf(path),
        options
    );
}

export function transData(rows: readonly unknown[]): IImportedDataset {
    const paths = columnPaths(rows);
    const offset = new Date().getTimezoneOffset();
    const dataSource: IRow[] = rows.map(() => ({}));
    const fields: IMutField[] = [];
    const notices: IImportedDataset['notices'] = {};
    if (paths.length === 0) return { dataSource: [], fields, notices };
    paths.forEach((path, i) => {
        // Names from a file can hold any character, so columns are stored under a safe id.
        const fid = `gwc_${i}`;
        const { values, semanticType, analyticType, geoRole, notice } = importColumn(rows, path, { offset });
        for (let r = 0; r < values.length; r++) dataSource[r][fid] = values[r];
        fields.push({
            fid,
            key: fid,
            name: path.join('.'),
            basename: nameOf(path),
            semanticType,
            analyticType,
            path,
            offset: semanticType === 'temporal' ? offset : undefined,
            ...(geoRole ? { geoRole } : {}),
        });
        if (notice) notices[fid] = notice;
    });
    return { dataSource, fields, notices };
}
