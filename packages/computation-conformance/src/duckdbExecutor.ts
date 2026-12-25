import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { IDataQueryPayload, IRow } from '../../graphic-walker/src/interfaces';
import { loadJSONTable, type JSONTableOptions } from '../../duckdb-wasm-computation/src/runtime';

export interface DuckDBExecuteOptions {
    emptySchema?: Record<string, 'DOUBLE' | 'VARCHAR' | 'BOOLEAN' | 'BIGINT'>;
}

const TABLE_NAME = 'gw_conf_table';

/** What the browser package hands to DuckDB for these rows, for the runner to replay in its own process. */
async function captureTable(data: IRow[]) {
    const table = { fileName: `${TABLE_NAME}.json`, content: '', insertOptions: { name: TABLE_NAME } as JSONTableOptions };
    await loadJSONTable(
        {
            insertJSONFromPath: async (_, options) => {
                table.insertOptions = options;
            },
            query: async () => undefined,
            close: async () => undefined,
        },
        {
            registerFileText: async (_, content) => {
                table.content = content;
            },
            dropFile: async () => undefined,
        },
        table.fileName,
        TABLE_NAME,
        data,
        false,
    );
    return table;
}

export async function executeDuckDB(data: IRow[], payload: IDataQueryPayload, options: DuckDBExecuteOptions = {}): Promise<{ rows: IRow[]; sql: string }> {
    const runner = path.resolve(__dirname, 'duckdbRunner.mjs');
    const stdout = execFileSync(process.execPath, [runner], {
        input: JSON.stringify({
            tableName: TABLE_NAME,
            table: data.length === 0 && options.emptySchema ? undefined : await captureTable(data),
            payload,
            options,
        }),
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
    });
    return JSON.parse(stdout);
}
