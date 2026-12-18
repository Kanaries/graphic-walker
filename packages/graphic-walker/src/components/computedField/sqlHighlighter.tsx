import React from 'react';
import { aggFuncs, reservedKeywords, sqlFunctions } from '../../lib/sql';

export function sqlHighlighter(names: string[]) {
    const fields = names.filter(Boolean).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const patterns = [
        ["'[^']*'?", 'text-green-700 dark:text-green-600'],
        [String.raw`\b(?:${Array.from(aggFuncs).join('|')})(?=\s*\()`, 'text-amber-700 dark:text-amber-600'],
        [String.raw`\b(?:${Array.from(sqlFunctions).join('|')})(?=\s*\()`, 'text-yellow-700 dark:text-yellow-600'],
        [String.raw`\b(?:${Array.from(reservedKeywords).join('|')})\b`, 'text-fuchsia-700 dark:text-fuchsia-600'],
    ];
    if (fields.length) patterns.push([String.raw`\b(?:${fields.join('|')})\b`, 'text-blue-700 dark:text-blue-600']);

    const tokens = new RegExp(patterns.map(([pattern]) => `(${pattern})`).join('|'), 'gi');
    return (sql: string) => {
        const nodes: React.ReactNode[] = [];
        let offset = 0;
        for (const match of sql.matchAll(tokens)) {
            const index = match.index!;
            const kind = match.slice(1).findIndex((group) => group !== undefined);
            nodes.push(sql.slice(offset, index), <span key={index} className={patterns[kind][1]}>{match[0]}</span>);
            offset = index + match[0].length;
        }
        nodes.push(sql.slice(offset));
        return nodes;
    };
}
