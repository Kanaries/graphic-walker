import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Example } from './cases';
import type { IMutField, IRow, TerseSpec } from '../../packages/graphic-walker/src/interfaces';
import { normalize } from '../../packages/graphic-walker/src/models/normalize';

// Optional local fixtures. This reads only the named public demos and never downloads or uploads data.
export function demos(): Example[] {
    const result: Example[] = [];
    const directory = process.env.GW_DEMO_DIR ?? 'packages/graphic-walker/public/datasets';
    function dataset(name: string) {
        const { fields, dataSource }: { fields: IMutField[]; dataSource: IRow[] } = JSON.parse(
            readFileSync(join(directory, 'ds-' + name + '-service.json'), 'utf8')
        );
        return (label: string, spec: TerseSpec | Record<string, unknown>) => {
            const chart = normalize(
                spec,
                fields.map((f) => ({ ...f, name: f.name || f.fid }))
            );
            chart.layout.renderer = 'native';
            result.push({ id: name + '/' + label, data: dataSource, chart });
        };
    }

    const students = dataset('students');
    for (const name of ['student-chart', 'student-chart-filter']) {
        students(name, JSON.parse(readFileSync('packages/playground/src/examples/specs/' + name + '.json', 'utf8'))[0]);
    }
    for (const aggregate of [false, true]) {
        students(aggregate ? 'agg-bars' : 'raw-bars', {
            mark: 'bar',
            aggregate,
            x: ['parental level of education', 'writing score'],
            y: ['lunch', 'reading score'],
            color: 'lunch',
        });
    }
    // Car-sales examples from the playground, including the grammar's escape hatches.
    const car = dataset('carsales');
    const price = { mark: 'bar', x: 'Manufacturer', y: 'mean(Price_in_thousands)' };
    car('basic', { ...price, color: 'Vehicle_type' });
    car('computed', {
        ...price,
        y: { field: 'Power_to_weight', aggregate: 'mean', sort: 'descending' },
        computed: [{ name: 'Power_to_weight', expr: '"Horsepower" / "Curb_weight"' }],
        filters: [{ field: 'Vehicle_type', oneOf: ['Passenger'] }],
        limit: 10,
    });
    car('year', { mark: 'line', x: { field: 'Latest_Launch', timeUnit: 'year' }, y: 'sum(Sales_in_thousands)', color: 'Vehicle_type' });
    car('scatter', { mark: 'point', x: 'Horsepower', y: 'Price_in_thousands', color: 'Vehicle_type', aggregate: false });
    car('count', { mark: 'bar', x: 'fid:col_0_64', y: 'count()' });
    car('bin', { mark: 'bar', x: 'FE_bin', y: 'count()', computed: [{ name: 'FE_bin', bin: { field: 'Fuel_efficiency' } }] });
    car('log', { ...price, y: 'mean(log_sales)', computed: [{ name: 'log_sales', log: { field: 'Sales_in_thousands', base: 10 } }] });
    car('pie', { mark: 'arc', theta: 'sum(Sales_in_thousands)', color: 'Vehicle_type' });
    car('repeat', { ...price, y: [price.y, 'mean(Horsepower)'] });
    car('filter', {
        ...price,
        filters: [
            { field: 'Vehicle_type', notIn: ['Car'] },
            { field: 'Price_in_thousands', range: [20, 40] },
            { field: 'Latest_Launch', timeRange: [1262304000000, 1325376000000] },
        ],
    });
    car('stack', { ...price, y: 'sum(Sales_in_thousands)', color: 'Vehicle_type', stack: 'normalize' });
    car('month', { mark: 'line', x: { field: 'Latest_Launch', timeUnit: 'month' }, y: 'sum(Sales_in_thousands)' });
    car('actions', { ...price, layout: { showActions: true } });
    dataset('cars')('box', { mark: 'boxplot', x: 'Origin', y: 'Horsepower', aggregate: false });
    dataset('collage')('region', { mark: 'bar', x: 'Region', y: 'median(AverageCost)', color: 'FundingModel' });
    dataset('titanic')('survival', { mark: 'rect', x: 'Pclass', y: 'Sex', color: 'mean(Survived)' });
    dataset('btcgold')('series', { mark: 'line', x: 'Date', y: ['mean(BitcoinPrice)', 'mean(GoldPrice)'] });
    dataset('bikesharing')('heat', { mark: 'rect', x: 'hour', y: 'dayofweek', color: 'sum(count)' });
    dataset('earthquake')('time', { mark: 'line', x: { field: 'Date', timeUnit: 'year' }, y: 'max(Magnitude)' });
    dataset('kelper')('score', { mark: 'point', x: 'mean(koi_period)', y: 'mean(koi_score)', color: 'koi_disposition' });
    return result;
}
