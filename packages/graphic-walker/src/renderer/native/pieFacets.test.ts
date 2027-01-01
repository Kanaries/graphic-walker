import { MEA_VAL_ID } from '../../constants';
import { exportFullRaw, importFull, importNow, performers, redo, undo } from '../../models/visSpecHistory';
import { chartToQuery } from '../../utils/workflow';
import { chartToWorksheet } from './adapter';
import { chart, dim, drawn, mea } from './testing';

const sales = mea('Sales'), cat = dim('Cat'), region = { ...dim('Region'), sort: 'descending' as const };
const rows = ['East', 'West'].flatMap((Region, i) => ['A', 'B', 'C'].map((Cat, j) => ({ Region, Cat, Sales: 10 * i + j + 1 })));
const stored = () => chart({ measures: [sales], dimensions: [region, cat], theta: [sales], color: [cat], columns: [region] }, { geoms: ['arc'] });

test.each([undefined, 'native', 'vega-lite'] as const)('pie imports ignore inactive axes with a saved renderer of %s', async renderer => {
    const c = stored();
    c.layout.renderer = renderer;
    c.encodings.rows = [mea(MEA_VAL_ID)];
    const before = JSON.stringify(c);
    const { plan, csv, marks, model } = await drawn(c, rows);
    expect(plan.rankings).toEqual([]);
    expect(plan.tasks[0].groupBy).toEqual(['Cat']);
    expect(csv).toEqual(['Cat,sum(Sales)\nA,12\nB,14\nC,16']);
    expect(marks).toHaveLength(3);
    expect(model.columns.leaves).toHaveLength(1);
    expect(JSON.stringify(chartToQuery(c).workflow)).not.toMatch(/Region|sort|fold/);
    expect(JSON.stringify(c)).toBe(before);
});

test('enabling pie facets is saved, undoable, and does not discard the previous shelves', async () => {
    const previous = importNow(stored());
    const enabled = performers.setLayout(previous, [['pieFacets', true]]);
    for (const state of [enabled, redo(undo(enabled)), importFull(exportFullRaw(enabled))]) {
        const { model, marks, csv } = await drawn(state.now, rows);
        expect(marks).toHaveLength(6);
        expect(model.columns.leaves).toHaveLength(2);
        expect(csv[0].split('\n')).toHaveLength(7);
        expect(JSON.stringify(chartToQuery(state.now).workflow)).toContain('Region');
    }
    const disabled = performers.setLayout(enabled, [['pieFacets', false]]);
    for (const state of [undo(enabled), disabled]) {
        expect((await drawn(state.now, rows)).marks).toHaveLength(3);
        expect(state.now.encodings.columns[0].fid).toBe('Region');
        const bar = performers.setConfig(state, 'geoms', ['bar']);
        expect(chartToWorksheet(bar.now).viewDimensions.map(f => f.fid)).toContain('Region');
    }
});

test('an old pie with only residual axes has no active encodings', () => {
    const c = chart({ columns: [region], rows: [sales] }, { geoms: ['arc'] });
    expect(chartToWorksheet(c)).toMatchObject({ empty: true, viewDimensions: [], viewMeasures: [] });
});

test.each(['ascending', 'descending'] as const)('a legacy pie limit still uses the %s toolbar sort without grouping by hidden shelves', async sort => {
    const c = stored();
    c.encodings.columns = [{ ...region, sort }];
    c.encodings.rows = [sales];
    c.config.limit = 2;
    const { marks, csv, sent, plan } = await drawn(c, rows);
    const selected = sort === 'ascending' ? ['A', 'B'] : ['C', 'B'];
    expect(plan.tasks[0].groupBy).toEqual(['Cat']);
    expect(marks.map(m => m.Cat)).toEqual(selected);
    expect(csv).toEqual(['Cat,sum(Sales)\n' + (sort === 'ascending' ? 'A,12\nB,14' : 'C,16\nB,14')]);
    expect(sent[0].workflow.at(-1)).toEqual({ type: 'sort', by: ['__ws_angle'], sort });
    const workflow = chartToQuery(c).workflow;
    expect(workflow.at(-1)).toEqual({ type: 'sort', by: ['Sales_sum'], sort });
    expect(JSON.stringify(workflow)).not.toContain('Region');
});
