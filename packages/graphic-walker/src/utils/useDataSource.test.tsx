import React, { useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { IMutField, IRow } from '../interfaces';
import { useDataSource } from './useDataSource';

jest.mock('../computation/clientComputation', () => ({ getComputation: () => async () => [] }));

type IProps = Parameters<typeof useDataSource>[0];

/** What the hook gives for one set of props after the other in the same component. */
function renderInTurn(...steps: (() => IProps)[]) {
    const results: ReturnType<typeof useDataSource>[] = [];
    function Host() {
        const [step, setStep] = useState(0);
        results.push(useDataSource(steps[step]()));
        if (step + 1 < steps.length) setStep(step + 1);
        return null;
    }
    renderToStaticMarkup(<Host />);
    return results;
}

const newFields = (): IMutField[] => [
    { fid: 'a', semanticType: 'quantitative', analyticType: 'measure' },
    { fid: 'b', semanticType: 'nominal', analyticType: 'dimension' },
];
const makeRows = (count: number): IRow[] => Array.from({ length: count }, (_, i) => ({ a: i, b: `${i}` }));
const fields = newFields();
const onMetaChange = () => {};

describe.each([false, true])('useDataSource with fieldKeyGuard %s', (fieldKeyGuard) => {
    const changes: [string, () => Partial<IProps>][] = [
        ['fields', () => ({ fields: newFields() })],
        ['onMetaChange', () => ({ onMetaChange: () => {} })],
    ];

    test.each(changes)('few rows are queried again with a new `%s`', (_, change) => {
        const props = { data: makeRows(10), fields, onMetaChange, fieldKeyGuard };
        const [first, same, changed] = renderInTurn(
            () => props,
            () => ({ ...props }),
            () => ({ ...props, ...change() }),
        );
        expect(same.computation).toBe(first.computation);
        expect(changed.computation).not.toBe(first.computation);
    });

    test.each(changes)('many rows are queried again with a new `%s` only if they changed', (_, change) => {
        const data = makeRows(100_000);
        const props = { data, fields, onMetaChange, fieldKeyGuard };
        const [first, unchanged, edited] = renderInTurn(
            () => props,
            () => ({ ...props, ...change() }),
            () => {
                data.push({ a: -1, b: 'new' });
                return { ...props, ...change() };
            },
        );
        expect(unchanged.computation).toBe(first.computation);
        expect(edited.computation).not.toBe(first.computation);
    });

    test('fields stay the same when only the callback changes', () => {
        const props = { data: makeRows(10), fields, fieldKeyGuard };
        const [first, changed] = renderInTurn(
            () => ({ ...props, onMetaChange }),
            () => ({ ...props, onMetaChange: () => {} }),
        );
        expect(changed.safeMetas).toBe(first.safeMetas);
    });

    test('fields may be missing or null', () => {
        for (const missing of [undefined, null]) {
            expect(renderInTurn(() => ({ data: [], fields: missing, fieldKeyGuard }))[0].safeMetas).toEqual([]);
        }
    });
});
