import { autoMark } from '../../vis/spec/mark';
import { chartToWorksheet } from './adapter';
import { chart, dim as category, mea } from './testing';

const dim = (id: string, semanticType: ReturnType<typeof category>['semanticType'] = 'nominal') => ({ ...category(id), semanticType });
const fields = [undefined, dim('Cat'), dim('Rank', 'ordinal'), dim('X', 'quantitative'), dim('Date', 'temporal'), mea('Sales')];

test.each([true, false])('automatic marks use the terminal semantic types in either orientation, aggregated = %s', defaultAggregated => {
    for (const x of fields) for (const y of fields) {
        if (!x && !y) continue;
        const stored = chart({ columns: x ? [x] : [], rows: y ? [y] : [] }, { geoms: ['auto'], defaultAggregated });
        const original = JSON.stringify(stored);
        const expected = autoMark([x, y].flatMap(f => f ? [f.semanticType] : []), defaultAggregated);
        expect(chartToWorksheet(stored).spec?.mark).toBe(expected);
        expect(JSON.stringify(stored)).toBe(original);
    }
});

test('headers and hidden text cannot change an automatic scatter or leak into its fields', () => {
    const { spec, viewMeasures } = chartToWorksheet(chart({
        columns: [dim('Region'), dim('X', 'quantitative')], rows: [dim('Category'), mea('Sales')], text: [mea('Cost')],
    }));
    expect(spec!.mark).toBe('point');
    expect(spec!.text).toBeUndefined();
    expect(viewMeasures.map(f => f.fid)).toEqual(['Sales']);
});

test('an explicit mark always wins and the automatic chooser does not affect explicit channels', () => {
    const fields = { columns: [dim('Cat')], rows: [dim('Region')], text: [mea('Cost')] };
    expect(chartToWorksheet(chart(fields, { geoms: ['text'] })).spec).toMatchObject({ mark: 'text', text: 'text' });
    expect(chartToWorksheet(chart(fields, { geoms: ['rect'] })).spec!.mark).toBe('rect');
});
