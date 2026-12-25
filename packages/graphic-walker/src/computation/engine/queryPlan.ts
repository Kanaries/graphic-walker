import type { Expr } from 'pgsql-ast-parser';
import type { IDataQueryWorkflowStep, IFieldTransform, IFilterRule, IVisFilter, IViewQuery } from '../../interfaces';
import { parseSQLExpr } from '../../lib/sql';
import { contentOf } from './queryExpr';
import type { ILive, IRowStep } from './queryFrame';
import { filterStep, transformStep } from './queryTransform';

type IViewOp<T extends IViewQuery['op']> = { type: T; query: Extract<IViewQuery, { op: T }> };

/** A workflow taken apart into single operations. `step` tells which transforms belong together. */
export type IOp =
    | { type: 'filter'; fid: string; rule: IFilterRule | null }
    | { type: 'transform'; transform: IFieldTransform; step: number }
    | { type: 'sort'; by: string[]; sort: 'ascending' | 'descending' }
    | IViewOp<'aggregate'>
    | IViewOp<'fold'>
    | IViewOp<'bin'>
    | IViewOp<'raw'>;

const VIEW_OPS = ['aggregate', 'fold', 'bin', 'raw'];

export function toOps(workflow: readonly IDataQueryWorkflowStep[]): IOp[] {
    return workflow.flatMap((step, index): IOp[] => {
        switch (step.type) {
            case 'filter':
                return step.filters.map(({ fid, rule }) => ({ type: 'filter', fid, rule }));
            case 'transform':
                return step.transform.map((transform) => ({ type: 'transform', transform, step: index }));
            case 'view':
                return step.query.filter(({ op }) => VIEW_OPS.includes(op)).map((query) => ({ type: query.op, query }) as IOp);
            case 'sort':
                return [{ type: 'sort', by: step.by, sort: step.sort }];
            default:
                return [];
        }
    });
}

export function toWorkflowSteps(ops: readonly IOp[]): IDataQueryWorkflowStep[] {
    const result: IDataQueryWorkflowStep[] = [];
    let openStep = -1;
    for (const op of ops) {
        const last = result[result.length - 1];
        if (op.type === 'transform' && op.step === openStep && last?.type === 'transform') last.transform.push(op.transform);
        else if (op.type === 'transform') result.push({ type: 'transform', transform: [op.transform] });
        else if (op.type === 'filter') result.push({ type: 'filter', filters: [{ fid: op.fid, rule: op.rule } as IVisFilter] });
        else if (op.type === 'sort') result.push(op);
        else result.push({ type: 'view', query: [op.query] });
        openStep = op.type === 'transform' ? op.step : -1;
    }
    return result;
}

export interface IRowsPlan {
    /** What can be done row by row before anything else. */
    steps: IRowStep[];
    /** The operation each step comes from. */
    origins: IOp[];
    /** All operations covered by the steps, including those that need none. */
    done: IOp[];
    /** The operations from the first one that needs more than one row at a time. */
    rest: IOp[];
    /** The columns after the steps, in the order the keys of a row object would have. */
    columns: string[];
}

/** Object keys that look like integers come first, whatever the order they were added in. */
const inKeyOrder = (names: Iterable<string>) => Object.keys(Object.fromEntries(Array.from(names, (name) => [name, true])));

/** The step for an operation, 'nothing' if it leaves the table as it is, or null if it does not go row by row. */
function toStep(op: IOp, columns: ReadonlySet<string>): IRowStep | 'nothing' | null {
    if (op.type === 'filter') return filterStep(op.fid, op.rule);
    if (op.type === 'transform') return transformStep(op.transform.expression, columns);
    return op.type === 'raw' ? 'nothing' : null;
}

/** Takes operations up to the first that does not go row by row, or up to `stopAt`. */
export function planRows(ops: readonly IOp[], sourceColumns: readonly string[], stopAt?: IOp): IRowsPlan {
    const steps: IRowStep[] = [];
    const origins: IOp[] = [];
    const columns = new Set(sourceColumns);
    let count = 0;
    for (; count < ops.length && ops[count] !== stopAt; count++) {
        const step = toStep(ops[count], columns);
        if (!step) break;
        if (step === 'nothing') continue;
        steps.push(step);
        origins.push(ops[count]);
        if (step.as !== undefined) columns.add(step.as);
    }
    return { steps, origins, done: ops.slice(0, count), rest: ops.slice(count), columns: inKeyOrder(columns) };
}

/**
 * The columns a query shows, or null for all of them. A raw view lists them, yet steps after it may still read others,
 * so the list applies to the end result only. Columns made after the raw view are shown as well.
 */
export function shownColumns(ops: readonly IOp[]): string[] | null {
    let shown: Set<string> | null = null;
    for (const op of ops) {
        if (op.type === 'aggregate') shown = null;
        else if (op.type === 'raw' && !op.query.fields.includes('*')) shown = new Set(op.query.fields);
        else if (op.type === 'transform') shown?.add(op.transform.expression.as);
        else if (op.type === 'bin') shown?.add(op.query.newBinCol);
        else if (op.type === 'fold') shown?.add(op.query.newFoldKeyCol).add(op.query.newFoldValueCol);
    }
    return shown && Array.from(shown);
}

/** Collects what operations read, going backwards through them. */
class Reads {
    names: Set<string> | null;
    firstColumn = false;

    constructor(shown: readonly string[] | null) {
        this.names = shown && new Set(shown);
    }

    add(...names: string[]) {
        names.forEach((name) => this.names?.add(name));
    }

    addExpr(sql: string) {
        const expr = tryParse(sql);
        if (!expr) return;
        const { refs, hasStar } = contentOf(expr);
        this.add(...refs);
        this.firstColumn ||= hasStar;
    }

    /** Before an operation that may change which column is the first one. */
    unsettle() {
        if (this.firstColumn) this.names = null;
    }

    addAll() {
        this.names = null;
    }
}

/** The parsed expression, or null if it cannot be parsed. Running it reports the error, and only if there are rows to run it on. */
export function tryParse(sql: string): Expr | null {
    try {
        return parseSQLExpr(sql);
    } catch {
        return null;
    }
}

function addTransformReads(reads: Reads, { expression: { op, params } }: IFieldTransform) {
    if (op === 'paint' || params.some(({ type }) => type === 'expression' || type === 'constant')) return reads.addAll();
    for (const param of params) {
        if (param.type === 'field') reads.add(param.value);
        else if (param.type === 'sql') reads.addExpr(param.value);
    }
}

/** The columns that must be there for the operations to run, or null for all. May name columns that do not exist. */
export function columnsRead(ops: readonly IOp[], columns: readonly string[], shown: readonly string[] | null): ILive {
    let reads = new Reads(shown);
    for (let i = ops.length - 1; i >= 0; i--) {
        const op = ops[i];
        if (op.type === 'filter') reads.add(op.fid);
        else if (op.type === 'sort') reads.add(...op.by);
        else if (op.type === 'transform') {
            reads.unsettle();
            addTransformReads(reads, op.transform);
        } else if (op.type === 'bin') reads.add(op.query.binBy);
        else if (op.type === 'fold') {
            reads.unsettle();
            reads.add(...op.query.foldBy);
        } else if (op.type === 'aggregate') {
            reads = new Reads(op.query.groupBy);
            for (const { agg, field } of op.query.measures) {
                if (agg === 'expr') reads.addExpr(field);
                else reads.add(field);
            }
        }
    }
    if (reads.firstColumn && columns.length > 0) reads.add(columns[0]);
    return reads.names;
}
