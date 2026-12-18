import type { IVisualLayout } from '../interfaces';

// D3 number specifiers with a restricted fill character and bounded width and precision.
const numberPattern = /^(?:[\w .,*+-]?[<>=^])?[+\-( ]?[$#]?0?\d{0,3},?(?:\.\d{1,2})?~?[bcdefgnoprsxX%]?$/;
// D3 time directives, localized words and common date/time separators.
const timePattern = /^(?:%[-_0]?[aAbBcdefgGHIjLmMpqQsSuUVwWxXyYZ%]|[\p{L}\p{M}\p{N} .,:/+_()–-])+$/u;

export function vegaFormats(format: IVisualLayout['format'] = {}) {
    const result: IVisualLayout['format'] = {};
    for (const key of ['numberFormat', 'normalizedNumberFormat', 'timeFormat'] as const) {
        const value = format[key];
        if (typeof value !== 'string' || !value || value.length > 128) continue;
        if ((key === 'timeFormat' ? timePattern : numberPattern).test(value)) result[key] = value;
    }
    return result;
}
