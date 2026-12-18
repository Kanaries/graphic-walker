import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { highlightField } from '../highlightField';
import { sqlHighlighter } from './sqlHighlighter';

const Field = highlightField(sqlHighlighter(['price', 'a+b', 'span']));

test('renders literal text alongside highlighted SQL tokens', () => {
    const html = renderToStaticMarkup(<Field value={"SUM(price) < a+b AND '<region>A & B'"} />);
    expect(html).toContain('&lt;region&gt;A &amp; B');
    expect(html).not.toContain('<region>');
    expect(html).toContain('>SUM</span>(<span');
    expect(html).toContain('>price</span>) &lt; ');
    expect(html).toContain('>a+b</span>');
    expect(html).toContain('>AND</span>');
});

test('loads and clears the editable text without changing literal characters', () => {
    const editor = { textContent: '' };
    for (const value of ['<price> & cost', '']) {
        const field = Field({ value });
        const editable = field.props.children.find((child) => child?.props.contentEditable);
        editable.props.ref(editor);
        expect(editor.textContent).toBe(value);
    }
});
