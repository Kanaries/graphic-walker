import { buildScene } from '../../../../worksheet-renderer/src/scene';
import { chart, dim, drawn, mea } from './testing';

const education = dim('parental level of education'), lunch = dim('lunch');
const writing = mea('writing score'), reading = mea('reading score');
const shelves = { rows: [lunch, reading], columns: [education, writing], color: [lunch], dimensions: [education, lunch], measures: [writing, reading] };

// Actual rows from Students' Performance. The two reading scores of 78 belong to different students.
const studentsAt = (school: string, meal: string, x: number, scores: number[]) =>
    scores.map(y => ({ [education.fid]: school, [lunch.fid]: meal, [writing.fid]: x, [reading.fid]: y }));
const students = [
    ...studentsAt('some high school', 'standard', 78, [75, 88, 71, 87, 84, 78, 78, 82]),
    ...studentsAt('some high school', 'standard', 79, [79]),
    ...studentsAt('high school', 'standard', 78, [83, 77]),
    ...studentsAt("associate's degree", 'free/reduced', 73, [66, 78, 68, 71]),
];

test.each(['stack', 'none'] as const)('draws raw scores as vertical bars with stack = %s', async stack => {
    const { plan, model } = await drawn(chart(shelves, { geoms: ['bar'], defaultAggregated: false }, { stack }), students);
    expect(plan.tasks[0].payload.workflow).toContainEqual({ type: 'view', query: [{ op: 'raw', fields: expect.any(Array) }] });
    const marks = model.panes.flatMap(pane => pane.marks);
    const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const bars = items.filter(item => item.kind === 'rect' && item.selection);
    expect(bars).toHaveLength(students.length);
    const sameX = bars.filter(bar => bar.selection!.values[education.fid] === 'some high school' && bar.selection!.values[writing.fid] === 78);
    expect(sameX).toHaveLength(8);
    expect(new Set(sameX.map(bar => bar.x)).size).toBe(1);
    const grouped = marks.filter(mark => mark.record[education.fid] === 'some high school' && mark.record[writing.fid] === 78);
    if (stack === 'stack') {
        expect(grouped.map(mark => mark.end)).toEqual([75, 163, 234, 321, 405, 483, 561, 643]);
        expect(marks.find(mark => mark.record[writing.fid] === 79)?.stackTotal).toBe(79);
        expect(marks.find(mark => mark.record[education.fid] === 'high school')?.stackTotal).toBe(160);
        expect(marks.find(mark => mark.record[lunch.fid] === 'free/reduced')?.stackTotal).toBe(283);
        for (const bar of sameX) {
            expect(bar.tooltip).toContain(`reading score (record): ${bar.selection!.values[reading.fid]}`);
            expect(bar.tooltip).toContain('Sum of records at this position: 643');
        }
        expect(items.some(item => item.layer === 'rowHeader' && item.tooltip === 'Stacked reading score by writing score')).toBe(true);
        expect(sameX[1].y + sameX[1].height!).toBeCloseTo(sameX[0].y);
    } else {
        expect(grouped.map(mark => mark.end)).toEqual([88, 87, 84, 82, 78, 78, 75, 71]);
        expect(marks.every(mark => mark.start === 0 && mark.end === mark.record[reading.fid])).toBe(true);
        for (const bar of sameX) {
            expect(bar.y + bar.height!).toBeCloseTo(sameX[0].y + sameX[0].height!);
            expect(bar.tooltip).toContain(`reading score: ${bar.selection!.values[reading.fid]}`);
            expect(bar.tooltip).not.toContain('Sum of records');
        }
        expect(items.some(item => item.layer === 'rowHeader' && item.tooltip === 'reading score')).toBe(true);
    }
});

test('the same raw shelves in Auto draw points', async () => {
    const { model } = await drawn(chart(shelves, { geoms: ['auto'], defaultAggregated: false }), students);
    const scene = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    expect(scene.items.filter(item => item.kind === 'symbol' && item.selection)).toHaveLength(students.length);
});

test('aggregating the same scores gives one vertical bar per education and lunch pair', async () => {
    const { model, csv } = await drawn(chart(shelves, { geoms: ['bar'], defaultAggregated: true }), students);
    const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    const bars = items.filter(item => item.kind === 'rect' && item.selection);
    expect(bars).toHaveLength(3);
    const school = bars.find(bar => bar.selection!.values[education.fid] === 'some high school')!;
    expect(school.selection!.values).toMatchObject({ __ws_columnm0: 703, __ws_rowm0: 722 });
    expect(school.tooltip).toContain('sum(reading score): 722');
    expect(school.tooltip).toContain('sum(writing score): 703');
    expect(school.tooltip).not.toContain('record');
    expect(csv).toEqual([[
        'lunch,parental level of education,sum(reading score),sum(writing score)',
        'standard,some high school,722,703',
        'standard,high school,160,156',
        "free/reduced,associate's degree,283,292",
    ].join('\n')]);
});

test('both faceted shelves can order their members by the opposite aggregate without exporting ranking totals', async () => {
    const sorted = {
        ...shelves,
        rows: [{ ...lunch, sort: 'descending' as const }, reading],
        columns: [{ ...education, sort: 'ascending' as const }, writing],
    };
    const { model, plan, csv } = await drawn(chart(sorted, { geoms: ['bar'], defaultAggregated: true }), students);
    expect(plan.rankings.map(rank => rank.by.field)).toEqual([writing.fid, reading.fid]);
    expect(model.rows.leaves.map(leaf => leaf.path[0].value)).toEqual(['standard', 'free/reduced']);
    expect(model.columns.leaves.map(leaf => leaf.path[0].value)).toEqual(['high school', "associate's degree", 'some high school']);
    expect(csv).toHaveLength(1);
    expect(csv[0].split('\n')).toHaveLength(4);
});

test.each(['nominal', 'ordinal'] as const)('%s fields used as a distinct count or mean give numeric bar axes on either shelf', async semanticType => {
    const group = dim('Group'), total = mea('Amount');
    for (const agg of ['distinctCount', 'mean']) {
        const value = { ...mea('Value', agg), semanticType };
        const records = [
            { Group: 'A', Value: agg === 'mean' ? 2 : 'low', Amount: 3 },
            { Group: 'A', Value: agg === 'mean' ? 6 : 'high', Amount: 5 },
            { Group: 'B', Value: agg === 'mean' ? 3 : 'low', Amount: 7 },
        ];
        for (const transpose of [false, true]) {
            const [x, y] = transpose ? [total, value] : [value, total];
            const { model, csv } = await drawn(chart({
                rows: [y], columns: [x], color: [group], measures: [value, total], dimensions: [group],
            }, { geoms: ['bar'], defaultAggregated: true }), records);
            const { items } = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
            const marks = items.filter(item => item.kind === 'rect' && item.selection);
            expect(marks).toHaveLength(2);
            const a = marks.find(mark => mark.selection!.values.Group === 'A')!;
            const result = agg === 'mean' ? 4 : 2;
            expect(a.width).toBe(5);
            expect(a.selection!.values).toMatchObject({ __ws_columnm0: transpose ? 8 : result, __ws_rowm0: transpose ? result : 8 });
            expect(a.tooltip).toContain(`${agg}(Value): ${result}`);
            expect(csv[0].split('\n')[1]).toBe(transpose ? `A,${result},8` : `A,8,${result}`);
        }
    }
});
