import type { IMutField, IRow } from '../interfaces';
import { IColumnNotice, IColumnOptions, IColumnReading, readColumn } from '../lib/inferColumn';

export interface IImportedDataset {
    dataSource: IRow[];
    fields: IMutField[];
    /** what the user should know about a column before importing, by fid */
    notices: Record<string, IColumnNotice[]>;
}

interface IPathNode {
    /** some row holds a value here that is not a record */
    leaf: boolean;
    children: Map<string, IPathNode>;
    /** the most keys that one record here has */
    widest: number;
}

const newNode = (): IPathNode => ({ leaf: false, children: new Map(), widest: 0 });

/** An object with columns of its own. Told by its prototype, since a file may well have a column "constructor". */
function isRecord(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

const MAX_NESTED_KEYS = 100;

/**
 * Whether the keys of nested records are data themselves, like user ids: together the records have many keys, but each has
 * few of them. As columns they would be nearly empty, and there can be as many as rows.
 */
const isKeyedByData = (node: IPathNode) => node.children.size > MAX_NESTED_KEYS && node.children.size > node.widest * 4;

/** Where the cells of a column are within a row. */
export interface IColumnPlace {
    path: string[];
    /** Records in its cells stay whole, as JSON text. Otherwise their keys are columns of their own. */
    whole: boolean;
}

/**
 * Finds the columns, over all rows: a JSON export leaves out the keys a record has no value for,
 * so the first record alone does not tell. Nested objects are columns by their own keys.
 */
export class ColumnFinder {
    private readonly root = newNode();
    /** Goes up when a row may have changed the columns. */
    version = 0;

    add(rows: readonly unknown[]) {
        for (const row of rows) {
            // a row can also be a list of cells
            if (isRecord(row) || Array.isArray(row)) this.collect(this.root, row);
        }
    }

    private collect(node: IPathNode, object: object) {
        const keys = Object.keys(object);
        if (keys.length > node.widest) {
            node.widest = keys.length;
            this.version++;
        }
        for (const key of keys) {
            let child = node.children.get(key);
            if (!child) {
                node.children.set(key, (child = newNode()));
                this.version++;
            }
            const value = object[key];
            if (value === null || value === undefined) continue;
            if (isRecord(value)) this.collect(child, value);
            else if (!child.leaf) {
                child.leaf = true;
                this.version++;
            }
        }
    }

    get columns(): IColumnPlace[] {
        const columns: IColumnPlace[] = [];
        const list = (node: IPathNode, path: string[]) => {
            node.children.forEach((child, key) => {
                const childPath = path.concat(key);
                // An object that is missing in some rows is no column of its own.
                const whole = isKeyedByData(child);
                if (child.leaf || whole || child.children.size === 0) columns.push({ path: childPath, whole });
                if (!whole) list(child, childPath);
            });
        };
        list(this.root, []);
        return columns;
    }
}

export function columnPaths(rows: readonly unknown[]): string[][] {
    const finder = new ColumnFinder();
    finder.add(rows);
    return finder.columns.map(({ path }) => path);
}

function cellAt(row: unknown, path: string[]): unknown {
    let value: any = row;
    for (let i = 0; i < path.length; i++) {
        // Only a record's own keys count: a list has a "length" as well, but that is not in the file.
        if (!(isRecord(value) || (i === 0 && Array.isArray(value))) || !Object.prototype.hasOwnProperty.call(value, path[i])) return undefined;
        value = value[path[i]];
    }
    return value;
}

/** The cell of a row. A record in it is either split into columns of its own, or kept as JSON text. */
export function readCell(row: unknown, { path, whole }: IColumnPlace): unknown {
    const cell = cellAt(row, path);
    if (!isRecord(cell)) return cell;
    return whole ? JSON.stringify(cell) : undefined;
}

/** The cells of one column. */
function cellsOf(rows: readonly unknown[], path: string[]): unknown[] {
    const cells = rows.map((row) => cellAt(row, path));
    if (!cells.some(isRecord)) return cells;
    const node = newNode();
    for (const cell of cells) {
        if (!isRecord(cell)) continue;
        const keys = Object.keys(cell);
        node.widest = Math.max(node.widest, keys.length);
        for (const key of keys) node.children.set(key, node);
    }
    const whole = isKeyedByData(node);
    return cells.map((cell) => (isRecord(cell) ? (whole ? JSON.stringify(cell) : undefined) : cell));
}

export const nameOf = (path: string[]) => path[path.length - 1];

/** Names from a file can hold any character, so columns are stored under a safe id. */
export const fidOf = (index: number) => `gwc_${index}`;

export function fieldOf(path: string[], fid: string, { semanticType, analyticType, geoRole }: Pick<IColumnReading, 'semanticType' | 'analyticType' | 'geoRole'>, offset: number): IMutField {
    return {
        fid,
        key: fid,
        name: path.join('.'),
        basename: nameOf(path),
        semanticType,
        analyticType,
        path,
        offset: semanticType === 'temporal' ? offset : undefined,
        ...(geoRole ? { geoRole } : {}),
    };
}

/** The line break at the end of a CSV file reads as one more row, which has as many cells as the others when there is one column. */
export function dropBlankTail(rows: IRow[]): IRow[] {
    const cells = Object.values(rows[rows.length - 1] ?? {});
    return cells.length === 1 && cells[0] === '' ? rows.slice(0, -1) : rows;
}

/** Reads one column of the rows as they came from the file. */
export function importColumn(rows: readonly unknown[], path: string[], options: IColumnOptions = {}) {
    return readColumn(cellsOf(rows, path), nameOf(path), options);
}

export function transData(rows: readonly unknown[]): IImportedDataset {
    const paths = columnPaths(rows);
    const offset = new Date().getTimezoneOffset();
    const dataSource: IRow[] = rows.map(() => ({}));
    const fields: IMutField[] = [];
    const notices: IImportedDataset['notices'] = {};
    if (paths.length === 0) return { dataSource: [], fields, notices };
    paths.forEach((path, i) => {
        const fid = fidOf(i);
        const { values, notices: columnNotices, ...role } = importColumn(rows, path, { offset });
        for (let r = 0; r < values.length; r++) dataSource[r][fid] = values[r];
        fields.push(fieldOf(path, fid, role, offset));
        if (columnNotices.length > 0) notices[fid] = columnNotices;
    });
    return { dataSource, fields, notices };
}
