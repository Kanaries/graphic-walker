import { isNotEmpty } from '../../../utils';
import { categoryLabel } from '../format';
import { EXPLAIN_COUNT_KEY, complementaryDimensions, markLevelQuery } from '../queries';
import { standardize } from '../stats/ridge';
import {
    MIN_SCORE,
    PERMUTATION_P_THRESHOLD,
    baseFeatures,
    buildMarksTable,
    markKeyOf,
    marksQuery,
    modelStrength,
    scatterSpec,
    scoreCandidate,
    seedFromString,
    targetMeasure,
} from './modelCommon';
import type { IExplainer, IExplanation } from '../types';

/**
 * B-class explainer: contributing dimensions.
 *
 * Does the composition of an unvisualized dimension (per-mark shares of its
 * top values) help predict the target measure across marks? Shares the
 * per-candidate markLevelQuery with the unique-mark explainer, and the marks
 * query behind the target values with the contributing-measure explainer —
 * the engine dedupes, so each runs once.
 *
 * SCORING-FROZEN for the executor agent (see docs/explain-data-worklog.md §1).
 */

const MAX_RESULTS = 5;
const MAX_RATE_FEATURES = 6;

export const contributingDimExplainer: IExplainer = {
    type: 'contributing-dimension',

    isApplicable(ctx) {
        if (Object.keys(ctx.selectedMark).length === 0 || ctx.viewDimensions.length === 0) {
            return { applicable: false, reason: 'explain.skip.noMark' };
        }
        if (!targetMeasure(ctx)) {
            return { applicable: false, reason: 'explain.skip.noDerivableTarget' };
        }
        if (complementaryDimensions(ctx).length === 0) {
            return { applicable: false, reason: 'explain.skip.noCandidates' };
        }
        return { applicable: true };
    },

    plan(ctx) {
        // identical payloads to the contributing-measure and unique-mark explainers → engine-level dedup
        return [marksQuery(ctx), ...complementaryDimensions(ctx).map((candidate) => markLevelQuery(ctx, candidate).payload)];
    },

    analyze(ctx, [markRows, ...results]) {
        if (!markRows || markRows.length === 0) return [];
        const target = targetMeasure(ctx)!;
        const candidates = complementaryDimensions(ctx);
        const explanations: IExplanation[] = [];

        candidates.forEach((candidate, index) => {
            const rows = results[index];
            if (!rows || rows.length === 0) return;
            const { candidateKey } = markLevelQuery(ctx, candidate);

            // row counts per category, over all marks and within each mark
            // (categoryLabel formats bin [lo, hi] tuples — raw float precision
            // must not reach the UI). Rows without a category are not part of
            // the composition, neither as a category nor in the totals.
            const globalCounts = new Map<string, number>();
            const compositions = new Map<string, { total: number; byCategory: Map<string, number> }>();
            for (const row of rows) {
                const rowCount = Number(row[EXPLAIN_COUNT_KEY]) || 0;
                if (!isNotEmpty(row[candidateKey]) || rowCount <= 0) continue;
                const cat = categoryLabel(row[candidateKey]);
                globalCounts.set(cat, (globalCounts.get(cat) ?? 0) + rowCount);
                const markKey = markKeyOf(row, ctx);
                let composition = compositions.get(markKey);
                if (!composition) {
                    composition = { total: 0, byCategory: new Map() };
                    compositions.set(markKey, composition);
                }
                composition.total += rowCount;
                composition.byCategory.set(cat, (composition.byCategory.get(cat) ?? 0) + rowCount);
            }
            const table = buildMarksTable(ctx, markRows, target, (row) => compositions.has(markKeyOf(row, ctx)));
            if (!table) return;
            const baseX = baseFeatures(ctx, table);
            const nTrain = table.rows.length - 1;
            const maxFeatures = Math.min(MAX_RATE_FEATURES, Math.max(1, Math.floor(nTrain / 4)));
            const topCategories = [...globalCounts.entries()]
                .sort((a, b) => b[1] - a[1])
                .slice(0, maxFeatures + 1) // +1: the last share is redundant (sums to ~1), drop it below
                .map(([cat]) => cat)
                .slice(0, Math.max(1, Math.min(maxFeatures, globalCounts.size - 1)));
            if (topCategories.length === 0) return;

            // per-mark rate of each top category
            const markCompositions = table.rows.map((row) => compositions.get(markKeyOf(row, ctx))!);
            const rateCols = topCategories.map((cat) => markCompositions.map(({ total, byCategory }) => (byCategory.get(cat) ?? 0) / total));
            if (rateCols.every((col) => new Set(col).size < 2)) return; // composition constant across marks
            const zCols = rateCols.map(standardize);
            const candX = table.rows.map((_, r) => zCols.map((col) => col[r]));

            const scored = scoreCandidate(baseX, candX, table.y, table.selectedIndex, seedFromString(`dim:${candidate.fid}`));
            if (!scored || scored.score < MIN_SCORE || scored.pValue >= PERMUTATION_P_THRESHOLD) return;

            // most associated category: largest |correlation-ish| via rate column vs y (on standardized cols)
            const zy = standardize(table.y);
            let bestCat = 0;
            let bestAbs = -1;
            zCols.forEach((col, c) => {
                const corr = Math.abs(col.reduce((acc, v, i) => acc + v * zy[i], 0) / col.length);
                if (corr > bestAbs) {
                    bestAbs = corr;
                    bestCat = c;
                }
            });

            explanations.push({
                type: 'contributing-dimension',
                score: scored.score,
                strength: modelStrength(scored.score),
                field: candidate,
                measure: target,
                descriptionKey: 'explain.contributingDimension.desc',
                descriptionParams: {
                    dimension: candidate.name ?? candidate.fid,
                    target: target.name ?? target.fid,
                    topCategory: topCategories[bestCat],
                    cvGainPercent: Math.round(Math.max(0, scored.fitGain) * 1000) / 10,
                },
                evidence: {
                    chartSpec: scatterSpec(
                        rateCols[bestCat],
                        table.y,
                        table.selectedIndex,
                        `share of "${topCategories[bestCat]}" in ${candidate.name ?? candidate.fid}`,
                        `${target.aggName ?? 'sum'} ${target.name ?? target.fid}`
                    ),
                },
            });
        });

        return explanations.sort((a, b) => b.score - a.score).slice(0, MAX_RESULTS);
    },
};
