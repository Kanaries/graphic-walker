import { normalize } from '../../packages/graphic-walker/src/models/normalize';
import modern from '../../packages/graphic-walker/tests/fixtures/spec-compat/chart-current-complex.input.json';
import partial from '../../packages/graphic-walker/tests/fixtures/spec-compat/partial-minimal.input.json';
import special from '../../packages/graphic-walker/tests/fixtures/spec-compat/special-chars.input.json';
import old from '../../packages/graphic-walker/tests/fixtures/spec-compat/stoinfo-old.input.json';
import storage from '../../packages/graphic-walker/tests/fixtures/spec-compat/stoinfo-v2.input.json';
import full from '../../packages/graphic-walker/tests/fixtures/spec-compat/visspec-old-full.input.json';
import sparse from '../../packages/graphic-walker/tests/fixtures/spec-compat/visspec-old-sparse.input.json';
import type { Example } from './cases';
import type { IMutField } from '../../packages/graphic-walker/src/interfaces';

// Reuse saved chart inputs from the compatibility suite. Only the two storage fixtures ship rows.
export function saved(): Example[] {
    const data = [
        { region: 'East', order_date: '2024-01-01', segment: 'Retail', sales: 10, profit: 2 },
        { region: 'West', order_date: '2024-01-01', segment: 'Trade', sales: 15, profit: -3 },
        { region: 'West', order_date: '2024-02-01', segment: 'Retail', sales: 28, profit: 7 },
        { region: 'East', order_date: '2024-02-01', segment: 'Trade', sales: 32, profit: 8 },
    ];
    const values = old.dataSources[0].data;
    const cases: Example[] = [];
    function add(id: string, input: Record<string, unknown>, rows: Example['data'], meta?: IMutField[]) {
        const chart = normalize(structuredClone(input), meta);
        chart.layout.renderer = 'native';
        cases.push({ id: 'saved/' + id, chart, data: rows });
    }
    add('modern', modern, data);
    add('full', full, data);
    add('sparse', sparse, values);
    add('partial', partial, values);
    add(
        'special',
        special,
        ['$1.00', "a'b\\c", 'third'].map((v, i) => ({ 'Price (USD)': v, '销售额 "净"': i + 1 }))
    );
    add('storage-old', old.specList[0], values);
    add('storage-v2', JSON.parse(storage.specDict['meta-sales'][0]).base, storage.datasets[0].data);

    // Compare the same projected IChart. Unsupported pieces of input Vega-Lite grammar are out of scope.
    const meta = [...modern.encodings.dimensions] as IMutField[];
    meta.push(...(modern.encodings.measures.slice(0, 2) as IMutField[]));
    const x = { field: 'Region', type: 'nominal' };
    const y = { field: 'Sales', type: 'quantitative', aggregate: 'sum' };
    add('vl-bar', { mark: 'bar', encoding: { x, y } }, data, meta);
    add('vl-line', { mark: 'line', encoding: { x: { field: 'Order Date', type: 'temporal' }, y, color: x } }, data, meta);
    add('vl-point', { mark: 'point', encoding: { x: { field: 'Profit', type: 'quantitative' }, y, color: x } }, data, meta);
    add('vl-arc', { mark: 'arc', encoding: { theta: y, color: x } }, data, meta);
    return cases;
}
