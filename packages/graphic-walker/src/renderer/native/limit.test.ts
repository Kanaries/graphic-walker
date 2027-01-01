import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { resultKey } from '../../../../worksheet-renderer/src/types';
import type { IViewField } from '../../interfaces';
import { chart, dim, drawn, mea } from './testing';

// The first two groups in the source are wrong for both the highest and the lowest two totals.
const sales = [[1, 10], [4, 9], [2, 8], [1, 26], [2, 15], [4, 7]].map(([X, Sales]) => ({ X, Date: `2024-0${X}-01`, Sales }));

describe.each(['rows', 'columns'] as const)('limited continuous dimension on %s', (shelf) => {
    const across = shelf === 'rows' ? 'columns' : 'rows';
    for (const field of ['Date', 'X'] as const) {
        test.each(['ascending', 'descending'] as const)(`${field} selects the first two totals in %s order`, async (sort) => {
            const date = field === 'Date';
            const dimension: IViewField = { ...dim(field), semanticType: date ? 'temporal' : 'quantitative', sort };
            const c = chart({ [shelf]: [dimension], [across]: [mea('Sales')] }, { geoms: [date ? 'line' : 'bar'], limit: 2 });
            const { plan, sent, model, csv } = await drawn(c, sales);
            const key = resultKey(plan.tasks[0].measures[0]);
            expect(plan.rankings).toEqual([]);
            expect(sent).toEqual([{
                limit: 2,
                workflow: [
                    { type: 'view', query: [{ op: 'aggregate', groupBy: [field], measures: [{ field: 'Sales', agg: 'sum', asFieldKey: key }] }] },
                    { type: 'sort', by: [key], sort },
                ],
            }]);
            const first = sort === 'ascending' ? [date ? '2024-04-01' : 4, 16] : [date ? '2024-01-01' : 1, 36];
            const second = [date ? '2024-02-01' : 2, 23];
            expect(csv).toEqual([`${field},sum(Sales)\n${first.join(',')}\n${second.join(',')}`]);

            // Marks follow the continuous scale left to right or bottom to top, regardless of query order.
            const scene = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
            const marks = scene.items.filter((item) => item.selection).sort((a, b) => shelf === 'columns' ? a.x - b.x : b.y - a.y);
            expect(marks.map(({ selection }) => [selection!.values[field], selection!.values[key]])).toEqual(
                sort === 'ascending' ? [second, first] : [first, second]
            );
        });
    }
});

test('a continuous sort only orders raw records when a limit is set', async () => {
    const x: IViewField = { ...dim('X'), semanticType: 'quantitative', sort: 'descending' };
    const shelves = { columns: [x], rows: [mea('Sales')] };
    const all = await drawn(chart(shelves, { defaultAggregated: false }), sales);
    expect(all.sent.map(({ workflow }) => workflow.map((step) => step.type))).toEqual([['view']]);
    expect(all.marks).toHaveLength(sales.length);
    const limited = await drawn(chart(shelves, { defaultAggregated: false, limit: 2 }), sales);
    expect(limited.sent[0].workflow[1]).toEqual({ type: 'sort', by: ['Sales'], sort: 'descending' });
    expect(limited.csv).toEqual(['Sales,X\n26,1\n15,2']);
});

test('a sorted header still orders members independently of the continuous axis limit', async () => {
    const region: IViewField = { ...dim('Region'), sort: 'descending' };
    const x: IViewField = { ...dim('X'), semanticType: 'quantitative', sort: 'ascending' };
    const data = sales.map((row) => ({ ...row, Region: row.X === 2 ? 'East' : 'West' }));
    const { plan, sent, model, csv } = await drawn(chart({ columns: [region, x], rows: [mea('Sales')] }, { limit: 2 }), data);
    expect(plan.rankings.map(({ instanceId }) => plan.spec.instances[instanceId].field)).toEqual(['Region']);
    expect(sent.map(({ limit }) => limit)).toEqual([2, undefined]);
    expect(model.columns.leaves.map((leaf) => leaf.path[0].value)).toEqual(['West', 'East']);
    expect(csv).toEqual(['Region,X,sum(Sales)\nWest,4,16\nEast,2,23']);
});
