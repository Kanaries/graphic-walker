import type { IRow, IViewField } from '../../interfaces';
import { getTestComputation as getComputation } from './testUtils';
import { explainMarkAll } from './engine';
import { contributingDimExplainer } from './explainers/contributingDim';
import { contributingMeasureExplainer } from './explainers/contributingMeasure';
import type { IExplainContext, IExplanation, IExplanationType } from './types';

/**
 * Golden tests for the model-based explainers (B/C class), run through real
 * workflow-DSL execution. 12 marks (months); planted signals:
 *  - `traffic` (hidden measure): row-level 2×sales + jitter → per-mark means
 *    track the target tightly
 *  - `channel` (hidden dimension): online share rises with month, and online
 *    rows sell for +60 → composition predicts the target
 * Noise controls that must NEVER fire:
 *  - `noise_mea`: cycling values, uncorrelated with sales
 *  - `noise_dim`: identical composition in every mark
 */

const field = (fid: string, analyticType: 'dimension' | 'measure', semanticType: 'nominal' | 'quantitative', aggName?: string): IViewField =>
    ({ fid, name: fid, analyticType, semanticType, aggName } as unknown as IViewField);

const MONTH = field('month', 'dimension', 'nominal');
const CHANNEL = field('channel', 'dimension', 'nominal');
const NOISE_DIM = field('noise_dim', 'dimension', 'nominal');
const SALES = field('sales', 'measure', 'quantitative', 'mean');
const TRAFFIC = field('traffic', 'measure', 'quantitative', 'sum');
const NOISE_MEA = field('noise_mea', 'measure', 'quantitative', 'sum');

const ALL_FIELDS = [MONTH, CHANNEL, NOISE_DIM, SALES, TRAFFIC, NOISE_MEA];
const ROWS_PER_MONTH = 30;

function makeDataset(planted: boolean): IRow[] {
    const rows: IRow[] = [];
    for (let m = 0; m < 12; m++) {
        const onlineShare = planted ? 0.2 + 0.05 * m : 0.4;
        for (let i = 0; i < ROWS_PER_MONTH; i++) {
            const online = i < ROWS_PER_MONTH * onlineShare;
            const sales = planted ? 40 + (online ? 60 : 0) + (i % 5) : 50 + (i % 20);
            rows.push({
                month: `M${String(m + 1).padStart(2, '0')}`,
                channel: online ? 'online' : 'offline',
                noise_dim: `n${i % 5}`,
                sales,
                traffic: planted ? 2 * sales + (i % 3) : 17 + ((i * 13 + m * 7) % 23),
                noise_mea: (i * 11 + m * 3) % 19,
            });
        }
    }
    return rows;
}

function makeContext(mark: string): IExplainContext {
    return {
        allFields: ALL_FIELDS,
        viewDimensions: [MONTH],
        viewMeasures: [SALES],
        viewFilters: [],
        selectedMark: { month: mark },
    };
}

const EXPLAINERS = [contributingDimExplainer, contributingMeasureExplainer];

describe('golden: model-based explainers find planted structure', () => {
    const computation = getComputation(makeDataset(true));

    it('contributing measure: hidden `traffic` predicts mean sales across marks', async () => {
        const results = await explainMarkAll(makeContext('M12'), computation, EXPLAINERS);
        const cm = results.find((r) => r.explainer === 'contributing-measure')!;
        expect(cm.status).toBe('ok');
        const traffic = cm.explanations.find((e) => e.field.fid === 'traffic');
        expect(traffic).toBeDefined();
        expect(['strong', 'moderate']).toContain(traffic!.strength);
        // noise measure must not appear
        expect(cm.explanations.map((e) => e.field.fid)).not.toContain('noise_mea');
    });

    it('contributing dimension: hidden `channel` composition predicts mean sales', async () => {
        const results = await explainMarkAll(makeContext('M12'), computation, EXPLAINERS);
        const cd = results.find((r) => r.explainer === 'contributing-dimension')!;
        expect(cd.status).toBe('ok');
        const channel = cd.explanations.find((e) => e.field.fid === 'channel');
        expect(channel).toBeDefined();
        expect(['strong', 'moderate']).toContain(channel!.strength);
        expect(cd.explanations.map((e) => e.field.fid)).not.toContain('noise_dim');
    });

    it.each(['integer objects', 'milliseconds'])('scores %s and distinguishes nested integer categories from text', async kind => {
        const id = BigInt('9007199254740992');
        const member = (month: number) => {
            if (kind === 'milliseconds') return new Date(month);
            const key = id + BigInt((month - 1) % 6);
            return { key: month > 6 ? key : `${key}n` };
        };
        const rows = makeDataset(true).map(row => ({
            ...row,
            month: member(Number(row.month.slice(1))),
            channel: { id: row.channel === 'online' ? id : `${id}n` },
        }));
        const ctx = { ...makeContext('M12'), selectedMark: { month: member(12) } };
        const results = await explainMarkAll(ctx, getComputation(rows), EXPLAINERS);
        expect(results.map(result => result.status)).toEqual(['ok', 'ok']);
        expect(results.flatMap(result => result.explanations.map(explanation => explanation.field.fid))).toEqual(
            expect.arrayContaining(['channel', 'traffic'])
        );
    });

    it('results are deterministic across runs (fixed-seed permutation tests)', async () => {
        const run1 = await explainMarkAll(makeContext('M06'), computation, EXPLAINERS);
        const run2 = await explainMarkAll(makeContext('M06'), computation, EXPLAINERS);
        const scores = (rs: typeof run1) => rs.flatMap((r) => r.explanations.map((e) => [e.field.fid, e.score]));
        expect(scores(run1)).toEqual(scores(run2));
    });
});

describe('golden: clean data produces zero model-based explanations', () => {
    const computation = getComputation(makeDataset(false));

    it.each(['M01', 'M06', 'M12'])('mark %s: nothing fires on structureless data', async (mark) => {
        const results = await explainMarkAll(makeContext(mark), computation, EXPLAINERS);
        for (const result of results) {
            expect(result.status).toBe('ok');
            expect(result.explanations).toHaveLength(0);
        }
    });
});

describe('golden: missing values in model-based explainers', () => {
    const monthIndex = (row: IRow) => Number(String(row.month).slice(1)) - 1;

    /** planted data where the later months miss more of `fid`, on top of the complete rows */
    const withBlanks = (fid: string): IRow[] =>
        makeDataset(true).flatMap((row, i) => (i % 12 < monthIndex(row) ? [row, { ...row, [fid]: null }] : [row]));

    const run = async (rows: IRow[], ctx: IExplainContext) => {
        const results = await explainMarkAll(ctx, getComputation(rows), EXPLAINERS);
        expect(results.map((r) => r.status)).toEqual(['ok', 'ok']);
        return (type: IExplanationType, fid: string) => results.find((r) => r.explainer === type)!.explanations.find((e) => e.field.fid === fid);
    };

    const points = (explanation: IExplanation | undefined) =>
        (explanation!.evidence.chartSpec!.data as { values: { x: number; y: number; group: string }[] }).values;

    const meanPerMonth = (rows: IRow[], fid: string) => {
        const byMonth = new Map<string, number[]>();
        for (const row of rows) {
            if (row[fid] !== null) byMonth.set(row.month, [...(byMonth.get(row.month) ?? []), row[fid]]);
        }
        return [...byMonth.values()].map((values) => values.reduce((a, b) => a + b, 0) / values.length);
    };

    const expectClose = (actual: number[], expected: number[]) => {
        expect(actual).toHaveLength(expected.length);
        actual.forEach((v, i) => expect(v).toBeCloseTo(expected[i], 8));
    };

    it('the target is the mean the chart shows, not the sum over all records', async () => {
        const rows = withBlanks('sales');
        const find = await run(rows, makeContext('M12'));
        const expected = meanPerMonth(rows, 'sales');
        expectClose(points(find('contributing-measure', 'traffic')).map((p) => p.y), expected);
        expectClose(points(find('contributing-dimension', 'channel')).map((p) => p.y), expected);
    });

    it.each(['mean', 'sum'])('a mark without a target value is left out (%s)', async (aggName) => {
        const rows = makeDataset(true).map((row) => (row.month === 'M03' ? { ...row, sales: null } : row));
        const ctx = { ...makeContext('M12'), viewMeasures: [{ ...SALES, aggName }] };
        const find = await run(rows, ctx);
        for (const explanation of [find('contributing-measure', 'traffic'), find('contributing-dimension', 'channel')]) {
            expect(points(explanation)).toHaveLength(11);
            expect(points(explanation).every((p) => p.y > 0)).toBe(true);
        }
        const blankMark = await run(rows, { ...ctx, selectedMark: { month: 'M03' } });
        expect(blankMark('contributing-measure', 'traffic')).toBeUndefined();
        expect(blankMark('contributing-dimension', 'channel')).toBeUndefined();
    });

    it('a candidate measure is compared by its real means, and only where it has one', async () => {
        const rows = withBlanks('traffic').map((row) => (row.month === 'M03' ? { ...row, traffic: null } : row));
        const find = await run(rows, makeContext('M12'));
        expectClose(points(find('contributing-measure', 'traffic')).map((p) => p.x), meanPerMonth(rows, 'traffic'));
    });

    it('missingness of a measure is not a value effect', async () => {
        // about 10 wherever present; the share of blanks follows the target
        const rows = makeDataset(true).map((row, i) => ({ ...row, noise_mea: i % 30 < 2 * monthIndex(row) ? null : 9 + (i % 3) }));
        const find = await run(rows, makeContext('M12'));
        expect(find('contributing-measure', 'noise_mea')).toBeUndefined();
    });

    it.each(['nominal', 'quantitative'] as const)('missingness of a %s dimension is not a category', async (semanticType) => {
        const HIDDEN = field('hidden', 'dimension', semanticType);
        const rows = makeDataset(true).flatMap((row, i) => {
            const complete = { ...row, hidden: i % 2 };
            return i % 30 < 2 * monthIndex(row) ? [complete, { ...row, hidden: null }] : [complete];
        });
        const find = await run(rows, { ...makeContext('M12'), allFields: [...ALL_FIELDS, HIDDEN] });
        expect(find('contributing-dimension', 'hidden')).toBeUndefined();
    });
});

describe('golden: guardrails for model-based explainers', () => {
    it('too few marks (< 8) → no model explanations', async () => {
        const rows = makeDataset(true).filter((r) => ['M01', 'M02', 'M03', 'M04'].includes(r.month as string));
        const results = await explainMarkAll(makeContext('M01'), getComputation(rows), EXPLAINERS);
        for (const result of results) {
            expect(result.explanations).toHaveLength(0);
        }
    });

    it('non-derivable target aggregation (median) → skipped with reason', async () => {
        const MEDIAN_SALES = { ...SALES, aggName: 'median' } as unknown as IViewField;
        const ctx = { ...makeContext('M12'), viewMeasures: [MEDIAN_SALES] };
        const results = await explainMarkAll(ctx, getComputation(makeDataset(true)), EXPLAINERS);
        for (const result of results) {
            expect(result.status).toBe('skipped');
            expect(result.reason).toBe('explain.skip.noDerivableTarget');
        }
    });
});
