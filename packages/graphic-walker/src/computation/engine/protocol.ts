import type { IDataQueryPayload } from '../../interfaces';
import type { IColumnChunk } from './column';
import type { IColumnChoices } from './tableBuilder';
import type { IIngestedTable, IQueryResult } from './types';

export type IFileFormat = 'csv' | 'json';

export interface IQueryLimits {
    maxResultCells?: number;
    maxFallbackCells?: number;
}

/** What the worker answers to each request. */
export interface IEngineAnswers {
    start: void;
    putRows: void;
    finishRows: void;
    openFile: IIngestedTable;
    openGWFile: { info: any; tables: IIngestedTable[] };
    query: IQueryResult;
}

export type IEngineRequest =
    | { type: 'start'; databaseName: string; budget?: number }
    | { type: 'putRows'; table: string; chunk: number; columns: { name: string; data: IColumnChunk }[] }
    | { type: 'finishRows'; table: string; columns: string[]; rowCount: number; chunkRows: number }
    | { type: 'openFile'; table: string; file: Blob; format: IFileFormat; encoding?: string; choices?: IColumnChoices }
    /** The table of dataset `i` gets the name `gwTableName(table, i)`. */
    | { type: 'openGWFile'; table: string; file: Blob }
    | { type: 'query'; table: string; payload: IDataQueryPayload; limits: IQueryLimits };

/** Requests are sent one at a time and answered once. `abort` and `release` may come at any time and get no answer. */
export type IEngineMessage = { type: 'request'; id: number; request: IEngineRequest } | { type: 'abort'; id: number } | { type: 'release'; table: string };

export type IEngineReply =
    | { type: 'progress'; id: number; done?: number }
    | { type: 'done'; id: number; answer: any }
    | { type: 'failed'; id: number; message: string; dataLost: boolean };

/** Releasing `table` frees the tables named after it as well. */
export function gwTableName(table: string, index: number | ''): string {
    return `${table}:${index}`;
}
