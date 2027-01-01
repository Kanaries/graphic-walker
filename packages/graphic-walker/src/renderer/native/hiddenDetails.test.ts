import { MEA_KEY_ID } from '../../constants';
import { chartToWorksheet } from './adapter';
import { calc, chart, dim, drawn, mea } from './testing';

const data = [
    { Cat: 'A', Region: 'East', Sales: 30 },
    { Cat: 'A', Region: 'West', Sales: 6 },
    { Cat: 'B', Region: 'East', Sales: 8 },
    { Cat: 'B', Region: 'West', Sales: 15 },
    { Cat: 'C', Region: 'East', Sales: 16 },
];

test('switching to text stops hidden details from splitting marks, queries and CSV without deleting them', async () => {
    const stored = chart({ columns: [dim('Cat')], text: [mea('Sales')], details: [dim('Region')] }, { geoms: ['text'] });
    const original = JSON.stringify(stored);
    const text = await drawn(stored, data);
    expect(text.plan.tasks[0].groupBy).toEqual(['Cat']);
    expect(text.marks).toHaveLength(3);
    expect(text.csv).toEqual(['Cat,sum(Sales)\nA,36\nB,23\nC,16']);
    expect(JSON.stringify(text.sent)).not.toContain('Region');
    expect(JSON.stringify(stored)).toEqual(original);

    const point = await drawn({ ...stored, config: { ...stored.config, geoms: ['point'] } }, data);
    expect(point.plan.tasks[0].groupBy).toEqual(['Cat', 'Region']);
    expect(point.marks).toHaveLength(5);
    expect(point.csv[0]).toContain('Region');
});

test('stale details do not enter raw rows or trigger irrelevant expression or fold checks', async () => {
    const stored = chart({
        columns: [dim('Cat')], text: [mea('Sales')],
        details: [dim('Region'), dim(MEA_KEY_ID), calc('hidden', 'Hidden', 'sum(Sales)', 'aggregate')],
    }, { geoms: ['text'], defaultAggregated: false });
    const adapted = chartToWorksheet(stored);
    expect(adapted.notes).toEqual([]);
    expect(adapted.error).toBeUndefined();
    expect(adapted.viewDimensions.map(f => f.fid)).toEqual(['Cat']);
    const text = await drawn(stored, data);
    expect(text.marks).toHaveLength(data.length);
    expect(text.csv[0].split('\n')[0]).toEqual('Cat,Sales');
});

test('a text mark ignores a stale measure and aggregate dimension on Details', async () => {
    const latest = { ...calc('latest', 'Latest', 'max(Region)', 'aggregate'), analyticType: 'dimension' as const };
    const stored = chart({
        columns: [dim('Cat')], text: [mea('Sales')], details: [mea('Cost'), latest],
    }, { geoms: ['text'] });
    const text = await drawn(stored, data);
    expect(text.csv).toEqual(['Cat,sum(Sales)\nA,36\nB,23\nC,16']);
    expect(JSON.stringify(text.sent)).not.toMatch(/latest|Cost/);
    expect(stored.encodings.details).toHaveLength(2);
});
