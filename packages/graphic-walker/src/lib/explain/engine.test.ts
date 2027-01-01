import { isMarkRow, markFilters } from './queries';
import { baseFeatures, markKeyOf } from './explainers/modelCommon';
import type { IDataQueryPayload, IRow, IViewField } from '../../interfaces';
import { explainMarkAll, explainMark } from './engine';
import type { IExplainContext, IExplainer } from './types';

const CTX = { allFields: [], viewDimensions: [], viewMeasures: [], viewFilters: [], selectedMark: {} } as unknown as IExplainContext;

const PAYLOAD_A: IDataQueryPayload = { workflow: [{ type: 'view', query: [{ op: 'raw', fields: ['a'] }] }] };
// structurally identical to A but constructed separately (different key order paths)
const PAYLOAD_A_CLONE: IDataQueryPayload = JSON.parse(JSON.stringify(PAYLOAD_A));
const PAYLOAD_B: IDataQueryPayload = { workflow: [{ type: 'view', query: [{ op: 'raw', fields: ['b'] }] }] };

function makeExplainer(type: string, payloads: IDataQueryPayload[], opts?: { applicable?: boolean; analyzeDelay?: number; throwOnAnalyze?: boolean }): IExplainer {
    return {
        type: type as IExplainer['type'],
        isApplicable: () => ({ applicable: opts?.applicable ?? true, reason: 'test.reason' }),
        plan: () => payloads,
        analyze: (_ctx, results) => {
            if (opts?.throwOnAnalyze) throw new Error('analyze boom');
            return results.map((rows, i) => ({
                type: type as IExplainer['type'],
                score: rows.length + i,
                strength: 'weak' as const,
                field: { fid: 'f', name: 'f', analyticType: 'dimension', semanticType: 'nominal' } as never,
                descriptionKey: 'test',
                descriptionParams: {},
                evidence: {},
            }));
        },
    };
}

describe('explain engine', () => {
    it('dedupes structurally identical payloads across explainers', async () => {
        const calls: IDataQueryPayload[] = [];
        const computation = async (payload: IDataQueryPayload): Promise<IRow[]> => {
            calls.push(payload);
            return [{ x: 1 }];
        };
        const e1 = makeExplainer('unique-mark', [PAYLOAD_A, PAYLOAD_B]);
        const e2 = makeExplainer('contributing-dimension', [PAYLOAD_A_CLONE]);
        const results = await explainMarkAll(CTX, computation, [e1, e2]);
        expect(calls).toHaveLength(2); // A executed once, B once
        expect(results.every((r) => r.status === 'ok')).toBe(true);
    });

    it('deduplicates BigInt mark filters without losing a bit or sharing a cache entry with text', async () => {
        const make = (value: unknown): IDataQueryPayload => ({
            workflow: [{ type: 'filter', filters: [{ fid: 'id', rule: { type: 'one of', value: [value] } }] }, ...PAYLOAD_A.workflow],
        });
        const values = [BigInt('9007199254740992'), BigInt('9007199254740993'), '9007199254740993', 'bigint:9007199254740993', new Date(0), new Date(1)];
        const calls: IDataQueryPayload[] = [];
        const results = await explainMarkAll(CTX, async payload => {
            calls.push(payload);
            return [{ x: 1 }];
        }, [makeExplainer('unique-mark', [...values, ...values].map(make))]);
        expect(results[0].status).toBe('ok');
        expect(calls).toEqual(values.map(make));
    });

    it('matches marks consistently across queries without conflating milliseconds, typed IDs or bins with text', () => {
        const viewDimensions = [{ fid: 'id' } as IViewField];
        for (const [id, different] of [
            [new Date(1), new Date(2)],
            [BigInt('9007199254740993'), '9007199254740993'],
            [[10, 20], '10,20'],
            [null, 'null'],
        ] as const) {
            const ctx = { ...CTX, viewDimensions, selectedMark: { id } };
            expect(markFilters(ctx)[0].rule).toEqual({ type: 'one of', value: [id] });
            expect(isMarkRow({ id: different }, ctx)).toBe(false);
            expect(markKeyOf({ id }, ctx)).not.toEqual(markKeyOf({ id: different }, ctx));
        }
        const ctx = { ...CTX, viewDimensions, selectedMark: { id: new Date(1) } };
        expect(isMarkRow({ id: new Date(1) }, ctx)).toBe(true);
        expect(isMarkRow({ id: '10' }, { ...ctx, selectedMark: { id: 10 } })).toBe(true);
        expect(markKeyOf({ id: 10 }, ctx)).toEqual(markKeyOf({ id: '10' }, ctx));
    });

    it('does not invent per-second categories for distinct millisecond marks in the base model', () => {
        const ctx = { ...CTX, viewDimensions: [{ fid: 'id' } as IViewField] };
        const rows = Array.from({ length: 12 }, (_, i) => ({ id: new Date(Math.floor(i / 3) * 1000 + i % 3) }));
        const features = baseFeatures(ctx, { rows, selectedIndex: 0, y: rows.map((_, i) => i) });
        expect(features).toEqual(rows.map(() => []));
    });

    it('respects the concurrency cap', async () => {
        let active = 0;
        let maxActive = 0;
        const computation = async (): Promise<IRow[]> => {
            active++;
            maxActive = Math.max(maxActive, active);
            await new Promise((r) => setTimeout(r, 10));
            active--;
            return [];
        };
        const payloads = Array.from({ length: 8 }, (_, i) => ({
            workflow: [{ type: 'view' as const, query: [{ op: 'raw' as const, fields: [`f${i}`] }] }],
        }));
        const explainer = makeExplainer('unique-mark', payloads);
        await explainMarkAll(CTX, computation, [explainer], { concurrency: 2 });
        expect(maxActive).toBeLessThanOrEqual(2);
    });

    it('yields skipped results for inapplicable explainers without querying', async () => {
        const computation = jest.fn(async (): Promise<IRow[]> => []);
        const explainer = makeExplainer('extreme-value', [PAYLOAD_A], { applicable: false });
        const results = await explainMarkAll(CTX, computation, [explainer]);
        expect(results[0].status).toBe('skipped');
        expect(results[0].reason).toBe('test.reason');
        expect(computation).not.toHaveBeenCalled();
    });

    it('isolates explainer errors: one failure does not poison the rest', async () => {
        const computation = async (): Promise<IRow[]> => [{ x: 1 }];
        const bad = makeExplainer('extreme-value', [PAYLOAD_A], { throwOnAnalyze: true });
        const good = makeExplainer('unique-mark', [PAYLOAD_B]);
        const results = await explainMarkAll(CTX, computation, [bad, good]);
        const byType = Object.fromEntries(results.map((r) => [r.explainer, r]));
        expect(byType['extreme-value'].status).toBe('error');
        expect(byType['extreme-value'].reason).toContain('analyze boom');
        expect(byType['unique-mark'].status).toBe('ok');
        expect(byType['unique-mark'].explanations).toHaveLength(1);
    });

    it('skips a candidate whose query fails and still analyzes the others', async () => {
        const computation = async (payload: IDataQueryPayload): Promise<IRow[]> => {
            if (JSON.stringify(payload) === JSON.stringify(PAYLOAD_A)) throw new Error('too many groups');
            return [{ x: 1 }];
        };
        const analyze = jest.fn((_ctx: IExplainContext, results: IRow[][]) => makeExplainer('unique-mark', []).analyze(_ctx, results.filter((rows) => rows.length > 0)));
        const explainer: IExplainer = { ...makeExplainer('unique-mark', [PAYLOAD_A, PAYLOAD_B]), analyze };
        const [result] = await explainMarkAll(CTX, computation, [explainer]);
        expect(analyze).toHaveBeenCalledWith(CTX, [[], [{ x: 1 }]]);
        expect(result.status).toBe('ok');
        expect(result.explanations).toHaveLength(1);
    });

    it('reports a failed query when the explainer found nothing', async () => {
        const computation = async (): Promise<IRow[]> => {
            throw new Error('too many groups');
        };
        const explainer: IExplainer = { ...makeExplainer('extreme-value', [PAYLOAD_A, PAYLOAD_B]), analyze: () => [] };
        const [result] = await explainMarkAll(CTX, computation, [explainer]);
        expect(result).toEqual({ explainer: 'extreme-value', status: 'error', reason: 'too many groups', explanations: [] });
    });

    it('streams results in completion order, not registration order', async () => {
        const computation = async (payload: IDataQueryPayload): Promise<IRow[]> => {
            const isSlow = JSON.stringify(payload).includes('slow');
            await new Promise((r) => setTimeout(r, isSlow ? 50 : 5));
            return [];
        };
        const slow = makeExplainer('contributing-measure', [{ workflow: [{ type: 'view', query: [{ op: 'raw', fields: ['slow'] }] }] }]);
        const fast = makeExplainer('unique-mark', [{ workflow: [{ type: 'view', query: [{ op: 'raw', fields: ['fast'] }] }] }]);
        const order: string[] = [];
        for await (const result of explainMark(CTX, computation, [slow, fast])) {
            order.push(result.explainer);
        }
        expect(order).toEqual(['unique-mark', 'contributing-measure']);
    });
});
