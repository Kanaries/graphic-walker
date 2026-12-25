import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { IField } from '../../interfaces';
import MetricTable from './metricTable';

test.each(['', '.2f'])('a cell without a value reads like a missing cell, number format "%s"', (numberFormat) => {
    const sales: IField = { fid: 'sales', name: 'Sales', analyticType: 'measure', semanticType: 'quantitative', aggName: 'sum' };
    const html = renderToStaticMarkup(
        <table>
            <MetricTable
                matrix={[[{ sales_sum: null }, {}, null, { sales_sum: 0 }]]}
                rowHeaders={[[]]}
                meaInRows={[]}
                meaInColumns={[sales]}
                defaultAggregated
                numberFormat={numberFormat}
            />
        </table>
    );
    expect([...html.matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((match) => match[1])).toEqual(['--', '--', '--', numberFormat ? '0.00' : '0']);
});
