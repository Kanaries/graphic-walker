import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '../../locales/en-US.json';
import zh from '../../locales/zh-CN.json';
import ja from '../../locales/ja-JP.json';
import ExplainData from './index';

let mockSelection: Record<string, unknown>;
jest.mock('../../store', () => ({
    useCompututaion: () => async () => [],
    useVizStore: () => ({
        allFields: [], viewDimensions: [{ fid: 'Group' }], viewMeasures: [], viewFilters: [],
        config: {}, showInsightBoard: true, selectedMarkObject: mockSelection,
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
] as const)('a selection without a group offers a recovery step in %s', async (lng, translation, shelf) => {
    const i18n = createInstance();
    await i18n.init({ lng, resources: { [lng]: { translation } } });
    const render = (selection: Record<string, unknown>) => {
        mockSelection = selection;
        return renderToStaticMarkup(<I18nextProvider i18n={i18n}><ExplainData themeKey="vega" /></I18nextProvider>);
    };
    const message = render({});
    expect(message).toContain(translation.explain.title);
    expect(message).toContain(shelf);
    expect(message).not.toContain(translation.explain.loading);
    expect(message).not.toContain(translation.explain.empty);
    expect(message).not.toContain(translation.explain.detail.empty);
    // A zero, blank string or null still identifies a real group.
    for (const Group of [0, '', null]) expect(render({ Group })).not.toContain(shelf);
});
