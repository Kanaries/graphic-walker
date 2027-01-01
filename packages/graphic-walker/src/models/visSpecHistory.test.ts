jest.mock('nanoid', () => ({ nanoid: () => 'mock-id' }));

import type { IMutField, IViewField } from '../interfaces';
import { toWorkflow } from '../utils/workflow';
import { exportFullRaw, fillChart, fromFields, fromSnapshot, importFull, importNow, Methods, newChart, performers, redo, resolveChart, undo } from './visSpecHistory';

const FIELDS: IMutField[] = [
    { fid: 'city', semanticType: 'nominal', analyticType: 'dimension' },
    { fid: 'year', semanticType: 'ordinal', analyticType: 'dimension' },
    { fid: 'active', semanticType: 'nominal', analyticType: 'dimension' },
    { fid: 'lat', semanticType: 'quantitative', analyticType: 'dimension', geoRole: 'latitude' },
    { fid: 'date', semanticType: 'temporal', analyticType: 'dimension' },
    { fid: 'lng', semanticType: 'quantitative', analyticType: 'measure', geoRole: 'longitude' },
    { fid: 'sales', semanticType: 'quantitative', analyticType: 'measure' },
];
const indexOf = (fid: string) => FIELDS.findIndex((f) => f.fid === fid);
const start = () => fromFields(FIELDS, 'Chart');
const moveToMeasures = (fid: string) => performers.moveField(start(), 'dimensions', indexOf(fid), 'measures', 0, Infinity);

test('public import helpers still work as Array.map callbacks', () => {
    const raw = exportFullRaw(start());
    const charts = [raw, raw].map(importFull).map((history) => history.now);
    for (const imported of [charts.map(importNow), charts.map(fillChart).map(fromSnapshot)]) {
        expect(imported.map((history) => history.now.layout.renderer)).toEqual(['native', 'native']);
    }
});

describe('newChart', () => {
    test('copies the geo role, and adds no key to fields without one', () => {
        const { dimensions, measures } = newChart(FIELDS, 'Chart').encodings;
        const find = (fields: IViewField[], fid: string) => fields.find((f) => f.fid === fid)!;
        expect(find(dimensions, 'lat').geoRole).toBe('latitude');
        expect(find(measures, 'lng').geoRole).toBe('longitude');
        expect(find(dimensions, 'city')).not.toHaveProperty('geoRole');
        expect(find(measures, 'sales')).not.toHaveProperty('geoRole');
    });
});

describe('moving a dimension to the measures', () => {
    test.each([
        ['year', 'sum'],
        ['lat', 'sum'],
        ['active', 'count'],
        ['date', undefined],
    ])('%s gets the aggregator %s', (fid, aggName) => {
        const [field] = moveToMeasures(fid).now.encodings.measures;
        expect(field).toMatchObject({ fid, analyticType: 'measure' });
        expect(field.aggName).toBe(aggName);
    });

    test('the chart queries aggregated values', () => {
        const moved = moveToMeasures('year');
        const withCity = performers.cloneField(moved, 'dimensions', 0, 'columns', 0, 'a', null);
        const { encodings } = performers.cloneField(withCity, 'measures', 0, 'rows', 0, 'b', null).now;
        const workflow = toWorkflow([], [...encodings.dimensions, ...encodings.measures], encodings.columns, encodings.rows, true, 'none');
        expect(workflow).toEqual([
            { type: 'view', query: [expect.objectContaining({ op: 'aggregate', groupBy: ['city'], measures: [expect.objectContaining({ field: 'year', agg: 'sum' })] })] },
        ]);
    });

    test('an aggregator that was already chosen stays', () => {
        const mean = performers.setFieldAggregator(moveToMeasures('year'), 'measures', 0, 'mean');
        const back = performers.moveField(mean, 'measures', 0, 'dimensions', 0, Infinity);
        expect(performers.moveField(back, 'dimensions', 0, 'measures', 0, Infinity).now.encodings.measures[0].aggName).toBe('mean');
    });

    test('a bin gets no aggregator', () => {
        const binned = performers.createBinlogField(start(), 'measures', 1, 'bin', 'bin_sales', 10);
        const index = binned.now.encodings.dimensions.findIndex((f) => f.fid === 'bin_sales');
        expect(performers.moveField(binned, 'dimensions', index, 'measures', 0, Infinity).now.encodings.measures[0]).not.toHaveProperty('aggName');
    });

    test('is a single step that survives undo, redo and export', () => {
        const moved = moveToMeasures('year');
        expect(moved.timeline).toHaveLength(1);
        expect(undo(moved).now).toEqual(moved.base);
        expect(redo(undo(moved)).now).toEqual(moved.now);
        expect(importFull(exportFullRaw(moved)).now).toEqual(moved.now);
    });

    test('a timeline saved without an aggregator replays without one', () => {
        const saved = JSON.stringify({ base: newChart(FIELDS, 'Chart'), timeline: [[Methods.moveField, 'dimensions', indexOf('year'), 'measures', 0, null]] });
        for (const chart of [resolveChart(saved), importFull(saved).now]) {
            expect(chart.encodings.measures[0]).toMatchObject({ fid: 'year', analyticType: 'measure' });
            expect(chart.encodings.measures[0]).not.toHaveProperty('aggName');
        }
    });
});
