import { buildScene } from '../../../../worksheet-renderer/src/scene';
import type { IViewField } from '../../interfaces';
import { chartToWorksheet } from './adapter';
import { chart, dim, drawn, mea } from './testing';

const region = dim('Region');
const category = dim('Category');
const bin: IViewField = {
    ...dim('Bin'), semanticType: 'ordinal', computed: true,
    expression: { op: 'bin', as: 'Bin', num: 6, params: [{ type: 'field', value: 'Sales' }] },
};
const data = [
    { Region: 'East', Category: 'A', Sales: 0 },
    { Region: 'East', Category: 'A', Sales: 0 },
    { Region: 'West', Category: 'B', Sales: 60 },
];

for (const defaultAggregated of [true, false]) {
    const config = { geoms: ['area'], defaultAggregated };
    test(`areas retain categorical axes and the original query grain, aggregated = ${defaultAggregated}`, async () => {
        for (const shelves of [{ rows: [region] }, { columns: [region] }, { rows: [region], columns: [category] }]) {
            const c = chart(shelves, config);
            expect(chartToWorksheet(c).warnings).toEqual([{ key: 'area_axes' }]);
            const { model, sent, csv } = await drawn(c, data);
            expect(model.plan.spec.mark).toBe('area');
            expect(sent).toHaveLength(1);
            const query = sent[0].workflow.find(s => s.type === 'view');
            expect(query).toMatchObject({ query: [defaultAggregated ? { op: 'aggregate', measures: [] } : { op: 'raw' }] });
            const rows = shelves.rows && shelves.columns ? ['Region,Category', 'East,A', 'West,B'] : ['Region', 'East', 'West'];
            if (!defaultAggregated) rows.splice(1, 0, rows[1]);
            expect(csv).toEqual([rows.join('\n')]);
            const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
            expect(items.filter(i => i.kind === 'text').map(i => i.text)).toEqual(expect.arrayContaining(['East', 'West']));
            const body = items.filter(i => i.layer === 'body' && !i.under);
            expect(body.some(p => p.path || p.text)).toBe(false);
            const hits = body.filter(i => i.selection);
            expect(hits).toHaveLength(defaultAggregated ? 2 : 3);
            expect(hits.every(p => p.fill === 'transparent' && p.opacity === 0)).toBe(true);
            expect(hits[0].tooltip).toContain('Region: East');
            expect(hits[0].selection!.predicates).toContainEqual({ field: 'Region', value: 'East' });
        }
    });

    test(`filtered and limited categorical areas export only the returned rows, aggregated = ${defaultAggregated}`, async () => {
        const c = chart({
            columns: [category], details: [region],
            filters: [{ ...region, rule: { type: 'one of', value: ['West'] } }],
        }, { ...config, limit: 1 });
        const { sent, csv, marks } = await drawn(c, [...data, { Region: 'West', Category: 'C', Sales: 15 }]);
        expect(sent[0].limit).toBe(1);
        expect(csv).toEqual(['Category,Region\nB,West']);
        expect(marks).toHaveLength(1);
        expect(marks[0]).toMatchObject({ Region: 'West', Category: 'B' });
    });

    test(`a bin beside a category preserves the bin endpoints, channels and CSV, aggregated = ${defaultAggregated}`, async () => {
        for (const other of [[], [region]]) for (const horizontal of [true, false]) {
            const c = chart({ dimensions: [bin, region], measures: [mea('Sales')], rows: horizontal ? other : [bin], columns: horizontal ? [bin] : other,
                text: [mea('Sales')], color: [category] }, config);
            expect(chartToWorksheet(c).warnings).toEqual([{ key: 'area_axes' }]);
            const { model, csv } = await drawn(c, data);
            expect(horizontal ? model.panes[0].xDomain : model.panes[0].yDomain).toEqual([0, 60]);
            expect(csv[0]).toContain('0 – 10');
            expect(csv[0]).toContain('50 – 60');
            expect(csv[0]).toContain(defaultAggregated ? 'sum(Sales)' : 'Sales');
            const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
            const hits = items.filter(p => p.selection);
            expect(hits).toHaveLength(defaultAggregated ? 2 : 3);
            expect(hits[0].selection!.predicates).toContainEqual({ field: 'Bin', value: [0, 10] });
            expect(items.filter(p => p.layer === 'body' && !p.under && (p.path || p.text))).toEqual([]);
        }
    });
}

test('measures, continuous dates, two bins, and unpositioned encoding cells keep their own area behavior', () => {
    const date = { ...dim('Date'), semanticType: 'temporal' as const };
    for (const shelves of [{ rows: [mea('Sales')] }, { columns: [date] }, { columns: [bin], rows: [bin] }, { columns: [date], rows: [region] }, { color: [region] }]) {
        const { spec, warnings } = chartToWorksheet(chart(shelves, { geoms: ['area'] }));
        expect(spec?.mark).toBe('area');
        expect(warnings).toEqual([]);
        expect(spec).not.toHaveProperty('allowCategoricalArea');
    }
});
