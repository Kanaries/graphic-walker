import { MEA_KEY_ID, MEA_VAL_ID } from '../../constants';
import { exportFullRaw, importFull, importNow, Methods, performers, redo, resolveChart, undo } from '../../models/visSpecHistory';
import { chartToQuery } from '../../utils/workflow';
import { chartToWorksheet } from './adapter';
import { chart, dim, drawn, mea } from './testing';

const names = { ...dim(MEA_KEY_ID), name: 'Measure Names' };
const values = { ...mea(MEA_VAL_ID), name: 'Measure Values' };
const sales = mea('Sales'), cost = mea('Cost'), region = dim('Region');
const sources = ['Sales', 'Cost'];
const data = [{ Region: 'East', Sales: 10, Cost: 4 }, { Region: 'West', Sales: 20, Cost: 12 }];
const bar = () => chart({
    dimensions: [region, names], measures: [sales, cost, values], columns: [region, names], rows: [values],
}, { geoms: ['bar'], folds: sources });
const pie = () => {
    const c = bar();
    c.config.geoms = ['arc'];
    c.encodings.theta = [values];
    return c;
};

test.each(['native', 'vega-lite'] as const)('dropping Measure Values on Angle after switching a bar to %s pie adds an active key', async renderer => {
    const c = bar();
    c.layout.renderer = renderer;
    const before = performers.setConfig(importNow(c), 'geoms', ['arc']);
    const added = performers.addFoldField(before, 'measures', 2, 'theta', 0, 'angle', 1);
    expect(added.now.encodings.details).toEqual([names]);
    expect(added.now.encodings.columns).toEqual(c.encodings.columns);
    expect(undo(added).now).toEqual(before.now);
    expect(redo(undo(added)).now).toEqual(added.now);
    expect(importFull(exportFullRaw(added)).now).toEqual(added.now);
    expect(chartToQuery(added.now).workflow).toMatchObject([{ type: 'view', query: [{
        op: 'aggregate', groupBy: [], measures: [{ field: 'Sales' }, { field: 'Cost' }],
    }] }]);
    if (renderer === 'native') expect((await drawn(added.now, data)).marks).toHaveLength(2);
});

test.each(['facet', 'color', 'details'] as const)('a key already on an active %s is not duplicated', location => {
    const c = pie();
    c.encodings.theta = [];
    if (location === 'facet') c.layout.pieFacets = true;
    else c.encodings[location] = [names];
    const added = performers.addFoldField(importNow(c), 'measures', 2, 'theta', 0, 'angle', 1);
    expect(added.now.encodings.details).toEqual(c.encodings.details);
    expect(chartToWorksheet(added.now).spec?.fold?.fields.map(f => f.field)).toEqual(sources);
});

test('replacing a single-channel key with Measure Values adds a surviving key', () => {
    const c = bar();
    c.encodings.columns = [region];
    c.encodings.color = [names];
    const added = performers.addFoldField(importNow(c), 'measures', 2, 'color', 0, 'color', 1);
    expect(added.now.encodings.details).toEqual([names]);
    expect(added.now.encodings.color).toEqual([values]);
});

test('a hidden Shape key does not suppress pairing on a bar, or move a dropped detail', () => {
    const c = bar();
    c.encodings.rows = [];
    c.encodings.columns = [region];
    c.encodings.shape = [names];
    for (const to of ['rows', 'details'] as const) {
        const added = performers.addFoldField(importNow(c), 'measures', 2, to, 0, 'value', null);
        expect(added.now.encodings.details).toEqual(to === 'details' ? [values, names] : [names]);
        expect(added.now.encodings.shape).toEqual([names]);
        expect(chartToWorksheet(added.now).spec?.fold?.fields.map(f => f.field)).toEqual(sources);
    }
});

test.each([true, false])('old pie snapshots keep fold sources and ignore hidden axes, aggregate %s', async defaultAggregated => {
    const c = pie();
    c.config.defaultAggregated = defaultAggregated;
    c.encodings.columns = [{ ...region, dataset: 'unrelated' }, { ...names, sort: 'descending', name: 'Old header' }];
    const before = JSON.stringify(c);
    const { marks, csv, sent, plan } = await drawn(c, data);
    expect(marks).toHaveLength(defaultAggregated ? 2 : 4);
    expect(plan.tasks[0].groupBy).toEqual(defaultAggregated ? [MEA_KEY_ID] : [MEA_KEY_ID, MEA_VAL_ID]);
    const expectedQuery = defaultAggregated
        ? { op: 'aggregate', groupBy: [], measures: [{ field: 'Sales' }, { field: 'Cost' }] }
        : { op: 'raw', fields: sources };
    expect(sent[0].workflow).toMatchObject([{ type: 'view', query: [expectedQuery] }]);
    expect(csv[0]).toContain('Measure Names');
    expect(csv[0]).not.toMatch(/Region|Old header/);
    if (defaultAggregated) expect(csv[0].split('\n').slice(1)).toEqual(['sum(Sales),30', 'sum(Cost),16']);
    const query = chartToQuery(c);
    expect(JSON.stringify([sent, query])).not.toMatch(/Region|unrelated|gw_mea_/);
    for (const field of sources) expect(JSON.stringify(query.workflow)).toContain(field);
    expect(JSON.stringify(c)).toEqual(before);
});

test('a saved pie can omit virtual fields from its dataset metadata', async () => {
    const c = pie();
    c.encodings.dimensions = [region];
    c.encodings.measures = [sales, cost];
    c.encodings.columns = [{ ...names, sort: 'ascending', dataset: 'elsewhere' }];
    const { marks, csv, plan } = await drawn(c, data);
    expect(marks).toHaveLength(2);
    expect(plan.rankings).toEqual([]);
    expect(csv[0]).toContain('Measure Names');
    expect(JSON.stringify(chartToQuery(c))).not.toMatch(/elsewhere|gw_mea_|sort/);
});

test('the implicit key follows facet toggles without changing the stored shelves or the classic query', async () => {
    const c = pie();
    c.layout.renderer = undefined;
    c.encodings.rows = [names];
    c.encodings.columns = [values];
    const before = importNow(c);
    const enabled = performers.setLayout(before, [['pieFacets', true]]);
    const disabled = performers.setLayout(enabled, [['pieFacets', false]]);
    for (const state of [before, enabled, disabled]) {
        expect(state.now.encodings.details).toEqual([]);
        const { model, marks } = await drawn(state.now, data);
        expect(marks).toHaveLength(2);
        expect(model.rows.leaves).toHaveLength(state === enabled ? 2 : 1);
        expect(chartToWorksheet(state.now).viewDimensions.map(f => f.fid)).toEqual([MEA_KEY_ID]);
    }
    const classic = performers.setLayout(disabled, [['renderer', 'vega-lite']]);
    expect(JSON.stringify(chartToQuery(classic.now).workflow)).not.toMatch(/Sales|Cost/);
});

test('replaying a saved timeline keeps existing detail indexes intact', () => {
    const c = pie();
    c.encodings.details = [region];
    c.encodings.theta = [];
    const raw = JSON.stringify({ base: c, timeline: [
        [Methods.addFoldField, 'measures', 2, 'theta', 0, 'angle', 1],
        [Methods.removeField, 'details', 0],
    ] });
    for (const stored of [resolveChart(raw), importFull(raw).now]) {
        expect(stored.encodings.details).toEqual([]);
        expect(chartToWorksheet(stored).spec?.fold?.fields.map(f => f.field)).toEqual(sources);
    }
});

test('one-sided folds stay invalid and unused Size does not activate a hidden key', async () => {
    const c = pie();
    c.encodings.columns = [region];
    expect(chartToWorksheet(c).message?.key).toBe('fold_pair');
    c.encodings.color = [names];
    c.encodings.theta = [sales];
    expect(chartToWorksheet(c).message?.key).toBe('fold_pair');
    const unavailable = pie();
    unavailable.config.folds = ['Missing'];
    expect(chartToWorksheet(unavailable).message?.key).toBe('fold_empty');
    const stale = pie();
    stale.encodings.theta = [sales];
    stale.encodings.size = [values];
    const { marks, plan } = await drawn(stale, data);
    expect(plan.spec.fold).toBeUndefined();
    expect(marks).toHaveLength(1);
});
