import { formatValue, replacer } from 'vega-tooltip';
import { memberReplacer } from '../../utils';

/** Format structured cells before Vega Tooltip tries to stringify them. Retain
 * Vega's depth and cycle guards, HTML escaping and special title/image fields. */
export const formatVegaTooltip: typeof formatValue = (value, sanitize, maxDepth) => {
    const encode = memberReplacer();
    const cell = (item: unknown) => {
        if (item === null || typeof item !== 'object') return item;
        const limit = replacer(maxDepth);
        return JSON.stringify(item, function (key, entry) {
            return limit.call(this, key, encode.call(this, key, entry));
        });
    };

    if (Array.isArray(value)) {
        // Vega also stringifies primitive list entries, unlike table cells.
        value = value.map((item, index) => cell(encode.call(value, String(index), item)));
    } else if (value && typeof value === 'object') {
        let cells = value;
        for (const key of Object.keys(value)) {
            const item = value[key];
            if (key === 'title' || key === 'image' || item === null || typeof item !== 'object') continue;
            if (cells === value) cells = { ...value };
            // A present object can serialize to undefined. Vega skips a missing field but prints this result.
            cells[key] = String(cell(item));
        }
        value = cells;
    }
    return formatValue(value, sanitize, maxDepth);
};
