import type { Expr, ExprCall } from 'pgsql-ast-parser';
import { evaluateExpr, isAggregateCall, isRowCount } from '../../lib/sql';
import { encodeColumn } from './column';
import type { Frame } from './queryFrame';
import { constantVector, mapVector, ownValues, type IVector } from './queryVector';

/** In an expression `*` stands for the first column of the table, except in `count(*)`. */
const STAR = '*';

export interface IExprContent {
    /** The columns it names. `*` is not among them. */
    refs: string[];
    /** Those it reads in every row, whatever the values are: a `case` reads only what its conditions lead to. */
    unconditionalRefs: string[];
    /** Whether it reads the first column by the name `*`, which `count(*)` does not. */
    hasStar: boolean;
    hasAggregate: boolean;
}

export function contentOf(expr: Expr): IExprContent {
    const refs = new Set<string>();
    const unconditionalRefs = new Set<string>();
    const content = { hasStar: false, hasAggregate: false };
    const walk = (node: any, inCase: boolean) => {
        if (node === null || typeof node !== 'object') return;
        if (node.type === 'ref') {
            if (node.name === STAR) content.hasStar = true;
            else refs.add(node.name);
            if (node.name !== STAR && !inCase) unconditionalRefs.add(node.name);
            return;
        }
        if (node.type === 'call' && isAggregateCall(node)) content.hasAggregate = true;
        if (node.type === 'call' && isRowCount(node)) return;
        Object.values(node).forEach((child) => walk(child, inCase || node.type === 'case'));
    };
    walk(expr, false);
    return { ...content, refs: Array.from(refs), unconditionalRefs: Array.from(unconditionalRefs) };
}

/** The expression with `*` replaced by the column it stands for. */
export function resolveStar(expr: Expr, firstColumn: string): Expr {
    const replace = (node: any): any => {
        if (node === null || typeof node !== 'object') return node;
        if (Array.isArray(node)) return node.map(replace);
        if (node.type === 'ref') return node.name === STAR ? { ...node, name: firstColumn } : node;
        return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, replace(value)]));
    };
    return replace(expr);
}

const asVector = (result: any, length: number): IVector => (Array.isArray(result) ? encodeColumn(result) : constantVector(result, length));

/** Evaluates an expression without aggregate calls for every row of the frame. `columns` are the names it uses that exist. */
export async function evaluateRows(expr: Expr, columns: readonly string[], frame: Frame): Promise<IVector> {
    if (expr.type === 'ref' && columns.length === 1) return frame.column(columns[0]);
    if (columns.length === 0) {
        const result = evaluateExpr(expr, { '': [0] });
        return constantVector(Array.isArray(result) ? result[0] : result, frame.length);
    }
    if (columns.length === 1) {
        return mapVector(
            await frame.column(columns[0]),
            (values) => {
                const result = evaluateExpr(expr, { [columns[0]]: values });
                return Array.isArray(result) ? result : values.map(() => result);
            },
            false,
        );
    }
    const vectors = await frame.columns(columns);
    const result = evaluateExpr(expr, Object.fromEntries(columns.map((name, i) => [name, ownValues(vectors[i])])));
    return { ...asVector(result, frame.length), fresh: vectors.some((vector) => vector.fresh) };
}

export interface IAggregateCall {
    name: string;
    /** Evaluated for every row of the group. Null for `count(*)`, which needs none. */
    argument: Expr | null;
    /** Stands for the call in the expression around it: put the result here before evaluating that. */
    slot: { type: 'numeric'; value: any };
}

/**
 * Splits an expression over a group into its aggregate calls and what is computed from their results.
 * Returns null if it does not come down to that, as with a `case` around an aggregate or an aggregate inside another one.
 */
export function splitAggregates(expr: Expr): { outer: Expr; calls: IAggregateCall[] } | null {
    const calls: IAggregateCall[] = [];
    let splits = true;
    const split = (node: Expr): Expr => {
        switch (node.type) {
            case 'ref':
            case 'case':
                splits = false;
                return node;
            case 'binary':
                return { ...node, left: split(node.left), right: split(node.right) };
            case 'unary':
                return { ...node, operand: split(node.operand) };
            case 'call':
                return isAggregateCall(node) ? replaceCall(node) : { ...node, args: node.args.map(split) };
            default:
                return node;
        }
    };
    const replaceCall = (node: ExprCall): Expr => {
        const argument = isRowCount(node) ? null : node.args[0];
        if (argument !== null && !isPerRow(argument)) {
            splits = false;
            return node;
        }
        const slot = { type: 'numeric' as const, value: null };
        calls.push({ name: node.function.name, argument, slot });
        return slot as unknown as Expr;
    };
    const outer = split(expr);
    return splits ? { outer, calls } : null;
}

/** Whether an argument has a value for each row, which a constant does not. */
function isPerRow(argument: Expr | undefined): boolean {
    if (!argument) return false;
    const { refs, hasStar, hasAggregate } = contentOf(argument);
    return !hasAggregate && (refs.length > 0 || hasStar);
}

/** The expression around the aggregate calls, for one group whose results are in the slots. */
export function evaluateOuter(outer: Expr): any {
    const result = evaluateExpr(outer, []);
    if (Array.isArray(result)) throw new Error('An aggregate expression must give one value per group.');
    return result;
}
