import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '../../locales/en-US.json';
import zh from '../../locales/zh-CN.json';
import ja from '../../locales/ja-JP.json';
import ExplainData from './index';

let mockSelection: Record<string, unknown>;
let mockOpen: boolean;
jest.mock('../../store', () => ({
    useCompututaion: () => async () => [],
    useVizStore: () => ({
        currentVis: {
            config: { geoms: ['bar'] },
            encodings: {
                dimensions: [{ fid: 'Imported', expression: { op: 'bin' } }],
                measures: [], filters: [],
                rows: [{ fid: 'Group' }, { fid: 'Band', expression: { op: 'bin' } }, { fid: 'Imported' }]
                    .map(field => ({ ...field, analyticType: 'dimension' })),
            },
        },
        showInsightBoard: mockOpen, selectedMarkObject: mockSelection,
    }),
}));
// Render the dialog's children in place instead of mounting its browser portal.
jest.mock('../ui/dialog', () => ({
    Dialog: ({ children }) => children,
    DialogContent: ({ children }) => children,
    DialogTitle: 'h2',
    DialogDescription: 'p',
}));
jest.mock('@/utils/colors', () => ({}));
jest.mock('vega-embed', () => jest.fn());

test.each([
    ['en-US', en, 'Color'],
    ['zh-CN', zh, '颜色'],
    ['ja-JP', ja, '色'],
] as const)('empty group values stay distinct from a selection without a group in %s', async (lng, translation, shelf) => {
    const i18n = createInstance();
    await i18n.init({ lng, resources: { [lng]: { translation } } });
    const render = (selection: Record<string, unknown>, open = true) => {
        mockOpen = open;
        mockSelection = selection;
        return renderToStaticMarkup(<I18nextProvider i18n={i18n}><ExplainData themeKey="vega" /></I18nextProvider>);
    };
    const message = render({});
    expect(message).toContain(translation.explain.title);
    expect(message).toContain(shelf);
    expect(message).not.toContain(translation.explain.loading);
    expect(message).not.toContain(translation.explain.empty);
    expect(message).not.toContain(translation.explain.detail.empty);
    // Raw marks can carry measure values without a grouping member.
    expect(render({ Sales: 10, Cost: 1 })).toBe(message);
    expect(render({ Group: undefined, Sales: 10 })).toBe(message);
    // A falsy member still identifies a real group.
    const empty = translation.data_table.empty_value;
    for (const [Group, label] of [
        [0, '0'], ['', '""'], [null, empty], [empty, JSON.stringify(empty)],
        [false, 'false'], [BigInt('9007199254740993'), '9007199254740993'],
    ] as const) {
        const dialog = render({ Group });
        expect(render({ Group, Sales: 10 })).toBe(dialog);
        expect(dialog).not.toContain(shelf);
        expect(dialog).toContain(`>${renderToStaticMarkup(<>{label}</>)}<`);
    }
    // Radix keeps the contents mounted during the close animation.
    for (const open of [true, false]) {
        expect(render({ Group: [1, 2], Band: [1, 2], Imported: [1, 2] }, open)).toContain('>[1,2] · 1 - 2 · 1 - 2<');
    }
});
