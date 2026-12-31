import type { Pair } from './compare';
import { DATE_TIME_DRILL_LEVELS, DATE_TIME_FEATURE_LEVELS } from '../../packages/graphic-walker/src/constants';
import { GLOBAL_CONFIG } from '../../packages/graphic-walker/src/config';

// These are acceptance conditions, not snapshots of the current deficiencies.
// A broken baseline or a missing fixture must not turn a regression green.
type Check = (pair: Pair) => boolean;
const rows: Check = (r) => r.sameRows === true;
const count: Check = (r) => rows(r) && r.vega.items === r.native.items && !!r.native.items;
const normalized: Check = (r) => rows(r) && r.vega.domains.y[1] === 1 && r.native.domains[0].y[1] === 1;
const independent =
    (axis: 'x' | 'y'): Check =>
    (r) =>
        rows(r) && new Set(r.native.domains.map((d) => d[axis][1])).size === 2;
const values = (r: Pair, property: 'size' | 'opacity', side: 'native' | 'vega') =>
    (r[side].sample ?? []).map((m) => m[property] ?? (property === 'opacity' ? 1 : NaN)).sort((a, b) => a - b);
const sameScale =
    (property: 'size' | 'opacity'): Check =>
    (r) =>
        count(r) && values(r, property, 'vega').every((v, i) => Math.abs(v - values(r, property, 'native')[i]) < 1e-6);
// Compare normalized positions rather than pixel sizes or palette choices.
const spacing =
    (property: 'size' | 'opacity'): Check =>
    (r) => {
        const position = ([a, b, c]: number[]) => (b - a) / (c - a);
        return count(r) && Math.abs(position(values(r, property, 'vega')) - position(values(r, property, 'native'))) < 0.01;
    };
const labels: Check = (r) => count(r) && r.vega.sample!.every((m) => m.text && r.native.sample?.some((other) => other.text === m.text));
const knownChecks: Record<string, Check> = {
    'axes/bar/agg/Cat/Sales': count,
    'axes/point/raw/Sales/Cost': count,
    'raw-duplicate': count,
    'row-count': count,
    filter: count,
    having: count,
    'computed/agg': count,
    ratio: rows,
    'sort-limit': count,
    'sort-raw': count,
    'multi-agg': count,
    'escaped-field': count,
    'format-share': normalized,
    'time-offset': (r) => count(r) && !!r.native.tooltips?.some((t) => t.includes('2024-01-01 08:00')),
    'fold/color/agg': count,
    'fold/color/raw': count,
    'fold/axis/agg': rows,
    'text-only/agg': (r) => count(r) && r.native.sample?.[0].text === '75',
    'axes/bar/agg/Sales/Cost': count,
    'axes/bar/agg/Cat/Region': count,
    'raw-date-bar': count,
    'date-area/raw': rows,
    'raw-area': rows,
    'box-numeric': rows,
    'numeric-string/raw': (r) => r.native.items === 7,
    'raw-wrong-value': (r) => r.native.items === 6,
    'date-invalid': (r) => r.native.items === 3,
    'log-negative': count,
    'angle/agg': count,
    'mixed-sign': count,
    'sort-limit-x': rows,
    'sort-limit-date': rows,
    'sort-tie': rows,
    'sort-color': rows,
    'text-stale': count,
    'arc-stale': count,
    'auto-stale': rows,
    'channel/point/agg/shape/Weight': (r) => rows(r) && new Set(r.native.sample?.map((m) => m.shape)).size === 3,
    'box-groups': (r) => rows(r) && new Set(r.native.tooltips?.filter((t) => t.includes('Median:'))).size === 2,
    'details/agg': (r) => rows(r) && !!r.native.tooltips?.some((t) => t.includes('sum(Cost): 10')) && !!r.native.csv?.[0].includes('sum(Cost)'),
    'radius/agg': (r) => rows(r) && new Set(r.native.sample?.map((m) => m.path?.match(/A([\d.]+),/)?.[1]).filter(Boolean)).size === 3,
    'stack/line/normalize/Sales': normalized,
    'stack/point/normalize/Sales': normalized,
    'stack/tick/normalize/Sales': normalized,
    'independent/y': independent('y'),
    'sparse-facet-y': independent('y'),
    'sparse-facet-x': independent('x'),
    'scale-time': (r) => rows(r) && r.native.domains[0].x[0] === Date.UTC(2023, 9, 1) && r.native.domains[0].x[1] === Date.UTC(2024, 6, 1),
    'opacity-range': (r) => count(r) && r.native.sample!.every((i) => (i.opacity ?? 1) <= 0.4),
    'missing/empty-date': (r) => r.vega.items === 3 && r.native.items === 3,
    'limit-with-details': rows,
    'date-raw-horizontal': count,
    'date-raw-exact': count,
    'raw-quantity-area': rows,
    'raw-number-bar': count,
    'date-raw-aggregate': count,
    'fold/size/agg': count,
    'fold/size/raw': count,
    'fold/axis/raw': rows,
    'radius-only/agg': count,
    'no-axis/point/agg': count,
    paint: (r) =>
        count(r) && ['#ee1166', '#02abce'].every((color) => r.vega.sample?.some((m) => m.fill === color) && r.native.sample?.some((m) => m.fill === color)),
    'trail/agg': (r) =>
        rows(r) && r.vega.mark === 'trail' && (r.native.mark === 'trail' || new Set(r.native.sample?.filter((m) => m.path).map((m) => m.strokeWidth)).size > 1),
    'format-number': labels,
    'format-dates': labels,
    'format-percent': normalized,
    'size-pair': sameScale('size'),
    'opacity-pair': sameScale('opacity'),
    'quantitative/opacity': spacing('opacity'),
    'quantitative/size': spacing('size'),
    'temporal/opacity': spacing('opacity'),
    'temporal/size': spacing('size'),
    'repeat/bar/agg': count,
    'matrix/agg': count,
    'filter-two': count,
    'filter-computed': count,
    'filter-not-in': count,
    'filter-time': count,
    'filter-regexp': count,
    'filter-repeat': count,
    'sparse-bin': (r) => {
        const [a, b, c] = (r.native.sample ?? []).map((m) => m.x).sort((a, b) => a - b);
        // Occupied bins start at 0, 20, 50. An ordinal band axis loses the empty intervals.
        return count(r) && Math.abs((c - b) / (b - a) - 1.5) < 0.05;
    },
};

const checks: Record<string, Check> = { ...knownChecks };
for (const agg of [...GLOBAL_CONFIG.AGGREGATOR_LIST, 'distinctCount']) checks['aggregate/' + agg] = count;
for (const unit of DATE_TIME_DRILL_LEVELS) checks['drill/' + unit] = count;
for (const unit of DATE_TIME_FEATURE_LEVELS) checks['feature/' + unit] = count;
for (const name of ['partial', 'special', 'full', 'sparse', 'storage-old', 'storage-v2', 'vl-bar', 'vl-line', 'vl-point', 'vl-arc'])
    checks['saved/' + name] = count;

export function check(results: Pair[]) {
    const byId = new Map(results.map((pair) => [pair.id, pair]));
    const failures: string[] = [];
    for (const [id, matches] of Object.entries(checks)) {
        const pair = byId.get(id);
        if (!pair || pair.vega.state !== 'drawn') throw new Error('Missing Vega baseline for ' + id);
        if (pair.native.state !== 'drawn' || !matches(pair)) failures.push(id);
    }
    return { total: Object.keys(checks).length, failures, passed: Object.keys(checks).filter((id) => !failures.includes(id)) };
}
