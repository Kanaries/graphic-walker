import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { chart, dim, drawn, mea } from './testing';

const data = [2, 7, 4, 3, 2, 5].map((Cost, i) => ({
    Cost, Cat: 'ABCABC'[i], Region: i < 3 ? 'East' : 'West', ID: 'Obs' + i, Sales: [1, 2, 4][i % 3], Weight: i + 1,
    Date: '2024-0' + (1 + i % 3) + '-01',
}));

for (const mark of ['line', 'area', 'trail'] as const) for (const defaultAggregated of [true, false]) {
    describe(`${mark}, aggregated = ${defaultAggregated}`, () => {
        for (const axis of [mea('Sales'), dim('Cat'), { ...dim('Date'), semanticType: 'temporal' as const }]) {
            test.each([true, false])(`an observation ID on Details keeps the ${axis.fid} path intact, color = %s`, async color => {
                const c = chart({
                    columns: [axis], rows: [mea('Cost')], details: [dim('ID'), mea('Weight')],
                    color: color ? [dim('Region')] : [],
                }, { geoms: [mark], defaultAggregated });
                const { model, marks, csv, sent } = await drawn(c, data);
                expect(sent).toHaveLength(1);
                expect(marks).toHaveLength(6);
                const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
                const paths = items.filter(p => p.layer === 'body' && !p.under && p.kind === (mark === 'line' ? 'path' : 'shape'));
                expect(paths).toHaveLength(color ? 2 : 1);
                for (const p of paths) expect(p.path).toContain('L');
                const selected = items.filter(p => p.selection);
                expect(selected).toHaveLength(6);
                for (const row of data) {
                    const target = selected.find(p => p.selection!.values.ID === row.ID)!;
                    expect(target.selection!.predicates).toContainEqual({ field: 'ID', value: row.ID });
                    expect(target.tooltip).toContain('ID: ' + row.ID);
                    expect(target.tooltip).toContain((defaultAggregated ? 'sum(Weight)' : 'Weight') + ': ' + row.Weight);
                    expect(csv[0]).toContain(row.ID);
                }
                expect(csv[0].split('\n')).toHaveLength(7);
            });
        }
    });
}

test('a path can rank tied totals by an aggregate on Details', async () => {
    const c = chart({ columns: [{ ...dim('Cat'), sort: 'descending' }], rows: [mea('Cost')], details: [mea('Weight')] },
        { geoms: ['line'], limit: 2 });
    const { sent, marks } = await drawn(c, data.map(r => ({ ...r, Cost: 1 })));
    expect(sent[0].workflow.at(-1)).toEqual({ type: 'sort', by: ['__ws_rowm0', '__ws_detail0'], sort: 'descending' });
    expect(marks.map(record => record.Cat)).toEqual(['C', 'B']);
});

test.each(['area', 'line', 'trail'] as const)('%s can still split paths without assigning a color', async mark => {
    const c = chart({ columns: [dim('Cat')], rows: [mea('Cost')], details: [dim('Region')] },
        { geoms: [mark] }, { splitPathsByDetails: true });
    const { model, csv } = await drawn(c, data);
    const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const paths = items.filter(p => p.layer === 'body' && !p.under && p.kind === (mark === 'line' ? 'path' : 'shape'));
    expect(paths).toHaveLength(2);
    expect(csv[0].split('\n')).toHaveLength(7);
});

test('an aggregate on Details retains its CSV position before Size', async () => {
    const c = chart({ columns: [dim('Cat')], rows: [mea('Cost')], details: [dim('Region'), mea('Weight')], size: [mea('Sales')] },
        { geoms: ['line'] });
    const { csv } = await drawn(c, data);
    expect(csv[0].split('\n')[0]).toBe('Cat,Region,sum(Cost),sum(Weight),sum(Sales)');
});
