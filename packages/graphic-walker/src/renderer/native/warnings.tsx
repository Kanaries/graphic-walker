import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { WorksheetWarning } from '@kanaries/worksheet-renderer';
import type { IVisualLayout } from '../../interfaces';
import en from '../../locales/en-US.json';

const english = en.worksheet_warning;
const channels = en.constant.draggable_key;
type Channel = keyof typeof channels;
export interface ChartWarning {
    key: keyof typeof english.issues;
    field?: string;
    channel?: Channel | readonly Channel[];
    mark?: string;
    format?: keyof IVisualLayout['format'];
    value?: string;
    reason?: keyof typeof english.reasons;
    count?: number;
}

/** Independent logarithmic scales report per pane. The chart notice describes the whole axis. */
export function summarizeOmissions(warnings: readonly WorksheetWarning[]): WorksheetWarning[] {
    const totals = new Map<string, WorksheetWarning>();
    for (const warning of warnings) {
        const key = JSON.stringify([warning.code, warning.axis, warning.field, warning.label, warning.reason]);
        const previous = totals.get(key);
        if (previous) previous.count += warning.count;
        else totals.set(key, { ...warning });
    }
    return [...totals.values()];
}

export function omission({ code, axis, label, reason, count }: WorksheetWarning): ChartWarning {
    const channel = axis === 'x' ? 'columns' : axis === 'y' ? 'rows' : axis;
    if (code === 'axis-range-fallback') return { key: 'spacing', channel, field: label, count };
    if (code === 'axis-slots-omitted') return { key: 'slots', channel, field: label, count };
    if (code === 'axis-slots-export') return {
        key: 'export_limit', channel, field: label, count, value: reason === 'png-svg' ? 'PNG / SVG' : reason.toUpperCase(),
    };
    return { key: code === 'log-axis-omitted' ? 'log' : 'value', channel, field: label, reason, count };
}

export function warningText(t: TFunction, { key, channel: role, field, mark, format, value, reason, count }: ChartWarning) {
    const channel = (key: Channel) => t(`constant.draggable_key.${key}`, { defaultValue: channels[key] });
    const name = typeof role === 'string' ? channel(role) : role?.map(channel).join(', ');
    return t(`worksheet_warning.issues.${key}`, {
        defaultValue: english.issues[key],
        channel: key === 'scale' && field ? `${name} (${field})` : name,
        field,
        mark: mark && t(`constant.mark_type.${mark}`, { defaultValue: en.constant.mark_type[mark] ?? mark }),
        format: format && t(`config.${format}`, { defaultValue: en.config[format] }),
        value, n: count,
        reason: reason && t(`worksheet_warning.reasons.${reason}`, { defaultValue: english.reasons[reason] }),
        interpolation: { escapeValue: false },
    });
}

interface Props {
    pending?: boolean;
    onReturnFocus?: () => void;
    warnings: readonly ChartWarning[];
    onOpenChartSettings?: (restoreFocus: () => void) => void;
}

// Mount the live region before setting its contents so that assistive
// technology can announce notes that arrive with the first query.
function Announcement({ summary }: { summary: string }) {
    const [text, setText] = useState('');
    useEffect(() => setText(summary), [summary]);
    return <span role="status" aria-atomic="true" className="sr-only">{text}</span>;
}

/** A collapsible sibling of the worksheet. It reserves space instead of covering marks and scrollbars. */
export function ChartWarnings({ pending, warnings, onOpenChartSettings, onReturnFocus }: Props) {
    const panel = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        const node = panel.current;
        return () => {
            if (node?.matches(':focus-within')) onReturnFocus?.();
        };
    }, [onReturnFocus]);
    const [expanded, setExpanded] = useState(false);
    const id = useId();
    const { t } = useTranslation();
    if (!warnings.length) return null;
    const word = (key: 'title' | 'details' | 'less' | 'settings' | 'host') =>
        t(`worksheet_warning.${key}`, { defaultValue: english[key], n: warnings.length });
    const messages = warnings.map(warning => warningText(t, warning));
    // Only the counts computed from data depend on the pending query. Leave the
    // controls mounted and focusable, and reserve space for the old counts.
    const stale = (i: number) => pending && warnings[i].count !== undefined;
    return (
        <aside ref={panel} data-testid="worksheet-warnings" aria-label={word('title')} aria-busy={pending || undefined}
            className="mb-1 max-h-[45%] shrink-0 overflow-y-auto rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
            <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                <Announcement summary={pending ? '' : `${word('title')} ${messages[0]} ${word('details')}`} />
                <p className={`min-w-0 flex-1 basis-40 [overflow-wrap:anywhere] ${expanded ? '' : 'line-clamp-2'}`}>
                    <strong>{word('title')}</strong> <span style={stale(0) ? { visibility: 'hidden' } : undefined}>{messages[0]}</span>
                </p>
                <button type="button" className="shrink-0 rounded-sm underline underline-offset-2 focus-visible:outline" aria-expanded={expanded}
                    aria-controls={id} onClick={() => setExpanded(!expanded)}>
                    {word(expanded ? 'less' : 'details')}
                </button>
            </div>
            <div id={id} hidden={!expanded} className="mt-1 space-y-1 [overflow-wrap:anywhere]">
                {messages.length > 1 && (
                    <ul className="list-disc space-y-1 pl-4">
                        {messages.slice(1).map((text, i) => <li key={i} style={stale(i + 1) ? { visibility: 'hidden' } : undefined}>{text}</li>)}
                    </ul>
                )}
                {onOpenChartSettings ? (
                    <button type="button" className="rounded-sm font-medium underline underline-offset-2 focus-visible:outline" onClick={event => {
                        const trigger = event.currentTarget;
                        onOpenChartSettings(() => {
                            if (trigger.isConnected) trigger.focus({ preventScroll: true });
                            else onReturnFocus?.();
                        });
                    }}>
                        {word('settings')}
                    </button>
                ) : <p>{word('host')}</p>}
            </div>
        </aside>
    );
}
