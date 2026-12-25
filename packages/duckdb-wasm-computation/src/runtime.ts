export function createInitializer(setup: () => Promise<void>): () => Promise<void> {
    let initialization: Promise<void> | undefined;

    return () => {
        if (!initialization) {
            initialization = setup().catch((error) => {
                initialization = undefined;
                throw error;
            });
        }
        return initialization;
    };
}

export function createListenerRegistry<T extends (...args: any[]) => void>() {
    const listeners = new Set<T>();

    return {
        add(listener: T) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        emit(...args: Parameters<T>) {
            listeners.forEach((listener) => listener(...args));
        },
    };
}

interface ConnectionLike {
    query(sql: string): Promise<unknown>;
    close(): Promise<void>;
}

interface DatabaseLike {
    dropFile(fileName: string): Promise<unknown>;
}

export interface JSONColumnType {
    sqlType: string;
    nullable?: boolean;
    valueType?: JSONColumnType;
    fields?: JSONColumn[];
}

export type JSONColumn = JSONColumnType & { name: string };

export interface JSONTableOptions {
    name: string;
    shape?: string;
    columnsFlat?: JSONColumn[];
}

interface JSONTableConnection extends ConnectionLike {
    insertJSONFromPath(fileName: string, options: JSONTableOptions): Promise<unknown>;
}

interface JSONTableDatabase extends DatabaseLike {
    registerFileText(fileName: string, content: string): Promise<unknown>;
}

const quoteIdentifier = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`;

interface ColumnContent {
    kinds: Set<'bool' | 'number' | 'text' | 'list' | 'object'>;
    /** Whether a number is not an integer that both a double and a BIGINT hold exactly. */
    inexact: boolean;
    /** The sum of the numbers without their signs. DuckDB sums a BIGINT column to a HUGEINT, which past 2^53 no longer arrives as a number. */
    magnitude: number;
    items?: ColumnContent;
    fields: Map<string, ColumnContent>;
}

const createContent = (): ColumnContent => ({ kinds: new Set(), inexact: false, magnitude: 0, fields: new Map() });

/** Records what JSON.stringify writes for the value; what it drops or writes as null leaves no trace. */
function addValue(content: ColumnContent, input: any): void {
    const value = typeof input?.toJSON === 'function' ? input.toJSON() : input;
    if (value === null || value === undefined) return;
    if (typeof value === 'string') {
        content.kinds.add('text');
    } else if (typeof value === 'boolean') {
        content.kinds.add('bool');
    } else if (typeof value === 'number') {
        if (!Number.isFinite(value)) return;
        content.kinds.add('number');
        if (!Number.isSafeInteger(value)) content.inexact = true;
        content.magnitude += Math.abs(value);
    } else if (Array.isArray(value)) {
        content.kinds.add('list');
        const items = (content.items ??= createContent());
        value.forEach((item) => addValue(items, item));
    } else if (typeof value === 'object') {
        content.kinds.add('object');
        addFields(content.fields, value);
    }
}

function addFields(fields: Map<string, ColumnContent>, row: object): void {
    for (const [name, value] of Object.entries(row)) {
        let content = fields.get(name);
        if (!content) {
            content = createContent();
            fields.set(name, content);
        }
        addValue(content, value);
    }
}

function toNestedType(content: ColumnContent): JSONColumnType {
    // Inside lists and objects, every number is a double, the type that DuckDB detects there.
    return content.kinds.size === 1 && content.kinds.has('number') ? { sqlType: 'double', nullable: true } : toColumnType(content, 'utf8');
}

function toColumnType(content: ColumnContent, emptyType: string): JSONColumnType {
    const { kinds, inexact, magnitude, items, fields } = content;
    if (kinds.size === 0) return { sqlType: emptyType, nullable: true };
    if (kinds.size === 1) {
        if (kinds.has('bool')) return { sqlType: 'bool', nullable: true };
        if (kinds.has('number')) return { sqlType: inexact || magnitude > Number.MAX_SAFE_INTEGER ? 'double' : 'int64', nullable: true };
        if (kinds.has('list')) return { sqlType: 'list', nullable: true, valueType: toNestedType(items!) };
        if (kinds.has('object') && fields.size > 0) {
            return { sqlType: 'struct', nullable: true, fields: Array.from(fields, ([name, field]) => ({ name, ...toNestedType(field) })) };
        }
    }
    // Text takes any value, so a column of mixed kinds loads as well: other values become their JSON text.
    return { sqlType: 'utf8', nullable: true };
}

const hasUnnamedField = ({ items, fields }: ColumnContent): boolean =>
    fields.has('') || (!!items && hasUnnamedField(items)) || Array.from(fields.values()).some(hasUnnamedField);

/**
 * The columns of a JSON table, from all of its rows. DuckDB detects types from the first rows only: a text column that
 * starts with many nulls is taken for a timestamp and fails to load, and 'YYYY-MM-DD' text turns into a timestamp.
 * Returns undefined when the types have to be detected: there is no column, or one has no name, which a schema cannot hold.
 */
export function getJSONColumns(data: unknown): JSONColumn[] | undefined {
    if (!Array.isArray(data)) return undefined;
    const table = createContent();
    for (const row of data) {
        if (typeof row !== 'object' || row === null || Array.isArray(row)) return undefined;
        addFields(table.fields, row);
    }
    if (table.fields.size === 0 || hasUnnamedField(table)) return undefined;
    // An all-null column is an integer one, so that numeric aggregates and date operators accept it.
    return Array.from(table.fields, ([name, content]) => ({ name, ...toColumnType(content, 'int64') }));
}

export async function cleanupComputation(connection: ConnectionLike, database: DatabaseLike, fileName: string, tableName: string): Promise<void> {
    let firstError: unknown;
    for (const cleanup of [
        () => connection.query(`DROP TABLE IF EXISTS ${quoteIdentifier(tableName)}`),
        () => connection.close(),
        () => database.dropFile(fileName),
    ]) {
        try {
            await cleanup();
        } catch (error) {
            firstError ??= error;
        }
    }
    if (firstError) throw firstError;
}

export async function loadJSONTable(
    connection: JSONTableConnection,
    database: JSONTableDatabase,
    fileName: string,
    tableName: string,
    data: unknown,
    closeConnectionOnFailure: boolean,
): Promise<void> {
    try {
        await database.registerFileText(fileName, JSON.stringify(data));
        const columnsFlat = getJSONColumns(data);
        await connection.insertJSONFromPath(fileName, columnsFlat ? { name: tableName, shape: 'row-array', columnsFlat } : { name: tableName });
    } catch (error) {
        const cleanupSteps: Array<() => Promise<unknown>> = [() => connection.query(`DROP TABLE IF EXISTS ${quoteIdentifier(tableName)}`)];
        if (closeConnectionOnFailure) cleanupSteps.push(() => connection.close());
        cleanupSteps.push(() => database.dropFile(fileName));
        for (const cleanup of cleanupSteps) {
            await cleanup().catch(() => undefined);
        }
        throw error;
    }
}
