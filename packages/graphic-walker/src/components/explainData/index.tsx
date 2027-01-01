import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { toJS } from 'mobx';
import { useCompututaion, useVizStore } from '../../store';
import { getAllFields, getViewEncodingFields } from '../../store/storeStateLib';
import { datasetComputation, planDatasets } from '../../utils/datasets';
import { useTranslation } from 'react-i18next';
import embed from 'vega-embed';
import { VegaGlobalConfig, IThemeKey, IRow } from '../../interfaces';
import { builtInThemes } from '../../vis/theme';
import {
    candidateTruncation,
    DEFAULT_CANDIDATE_LIMIT,
    defaultExplainers,
    explainMark,
    type IExplainContext,
    type IExplainerResult,
    type IExplanation,
    type IExplanationType,
} from '../../lib/explain';
import { formatCell, formatSelectedMember } from '../../lib/explain/format';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';
import { Button } from '../ui/button';
import { themeContext } from '@/store/theme';
import { cn } from '@/utils';

const EXPLANATION_ORDER: IExplanationType[] = ['extreme-value', 'contributing-dimension', 'contributing-measure', 'unique-mark'];

const TYPE_KEY: Record<IExplanationType, string> = {
    'extreme-value': 'extremeValue',
    'contributing-dimension': 'contributingDimension',
    'contributing-measure': 'contributingMeasure',
    'unique-mark': 'uniqueMark',
};

const STRENGTH_CLASS: Record<IExplanation['strength'], string> = {
    strong: 'bg-primary text-primary-foreground',
    moderate: 'bg-accent text-accent-foreground',
    weak: 'bg-muted text-muted-foreground',
};

const STRENGTH_ORDER: Record<IExplanation['strength'], number> = {
    strong: 0,
    moderate: 1,
    weak: 2,
};

type ExplanationListItem = {
    id: string;
    type: IExplanationType;
    explanation: IExplanation;
};

type ExplanationSection = {
    type: IExplanationType;
    items: ExplanationListItem[];
};

function fieldName(field: IExplanation['field'] | IExplanation['measure']): string {
    return field?.name ?? field?.fid ?? '';
}

function explanationTitle(explanation: IExplanation): string {
    if (explanation.type === 'contributing-dimension' || explanation.type === 'contributing-measure') {
        return `${fieldName(explanation.field)}\u2009\u2192\u2009${fieldName(explanation.measure)}`;
    }
    if (explanation.type === 'extreme-value') {
        return fieldName(explanation.measure ?? explanation.field);
    }
    return fieldName(explanation.field);
}

function sortExplanations(explanations: IExplanation[]): IExplanation[] {
    return [...explanations].sort((a, b) => STRENGTH_ORDER[a.strength] - STRENGTH_ORDER[b.strength] || b.score - a.score);
}

function explanationId(type: IExplanationType, explanation: IExplanation, index: number): string {
    return `${type}:${explanation.field?.fid ?? ''}:${explanation.measure?.fid ?? ''}:${index}`;
}

const EvidenceChart: React.FC<{
    spec: Record<string, unknown>;
    config: VegaGlobalConfig;
    dark: string;
}> = ({ spec, config, dark }) => {
    const chartRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        let disposed = false;
        let finalize: (() => void) | undefined;
        const node = chartRef.current;
        if (!node) return;

        embed(node, spec as any, {
            mode: 'vega-lite',
            actions: false,
            config,
            tooltip: {
                theme: dark,
            },
        }).then((result) => {
            if (disposed) {
                result.finalize();
                return;
            }
            finalize = () => result.finalize();
        });

        return () => {
            disposed = true;
            finalize?.();
        };
    }, [config, dark, spec]);

    return <div ref={chartRef} className="block w-full min-w-[18rem] overflow-x-auto" />;
};

const EvidenceRows: React.FC<{
    rows: IRow[];
    columnLabel: (fid: string) => string;
}> = ({ rows, columnLabel }) => {
    const visibleRows = rows.slice(0, 10);
    const columns = Array.from(new Set(visibleRows.flatMap((row) => Object.keys(row)))).slice(0, 6);
    if (visibleRows.length === 0 || columns.length === 0) return null;
    const labels = columns.map(columnLabel);
    // Two paths to the same dataset can still have identical display names.
    const headings = labels.map((label, i) => labels.indexOf(label) === labels.lastIndexOf(label) ? label : columns[i]);

    return (
        <div className="overflow-x-auto">
            <table className="min-w-full border-collapse text-xs">
                <thead>
                    <tr className="border-b">
                        {columns.map((column, index) => (
                            <th key={column} className="whitespace-nowrap px-2 py-1 text-left font-medium text-muted-foreground">
                                {headings[index]}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {visibleRows.map((row, rowIndex) => (
                        <tr key={rowIndex} className="border-b last:border-b-0">
                            {columns.map((column) => (
                                <td key={column} className="max-w-[12rem] truncate px-2 py-1 text-left">
                                    {formatCell(row[column])}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
};

const ExplanationList: React.FC<{
    sections: ExplanationSection[];
    selectedId?: string;
    empty?: boolean;
    onSelect: (id: string) => void;
}> = ({ sections, selectedId, empty, onSelect }) => {
    const { t } = useTranslation();

    return (
        <div className="min-h-[22rem] w-72 shrink-0 overflow-y-auto border-r px-3 py-4">
            {sections.length > 0 ? (
                <div className="space-y-4">
                    {sections.map((section) => (
                        <section key={section.type} className="space-y-1">
                            <h3 className="px-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                                {t(`explain.type.${TYPE_KEY[section.type]}`)} · {section.items.length}
                            </h3>
                            <div className="space-y-1">
                                {section.items.map((item) => {
                                    const selected = item.id === selectedId;
                                    return (
                                        <button
                                            type="button"
                                            key={item.id}
                                            className={cn(
                                                'flex w-full gap-2 border-l-2 px-3 py-2 text-left transition-colors',
                                                selected ? 'border-primary bg-accent' : 'border-transparent hover:bg-accent/60'
                                            )}
                                            aria-pressed={selected}
                                            onClick={() => onSelect(item.id)}
                                        >
                                            <span
                                                className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', STRENGTH_CLASS[item.explanation.strength])}
                                                aria-hidden="true"
                                            />
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate text-sm font-medium leading-5">{explanationTitle(item.explanation)}</span>
                                                <span className="mt-1 block max-h-8 overflow-hidden text-xs leading-4 text-muted-foreground">
                                                    {t(item.explanation.descriptionKey, item.explanation.descriptionParams)}
                                                </span>
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        </section>
                    ))}
                </div>
            ) : (
                empty && <div className="px-3 py-12 text-sm text-muted-foreground">{t('explain.empty')}</div>
            )}
        </div>
    );
};

const ExplanationDetail: React.FC<{
    explanation: IExplanation;
    config: VegaGlobalConfig;
    dark: string;
    columnLabel: (fid: string) => string;
}> = ({ explanation, config, dark, columnLabel }) => {
    const { t } = useTranslation();
    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
                <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${STRENGTH_CLASS[explanation.strength]}`}>
                    <span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" />
                    {t(`explain.strength.${explanation.strength}`)}
                </span>
                <h4 className="text-sm font-semibold leading-5">{explanationTitle(explanation)}</h4>
            </div>
            <p className="text-sm leading-6 text-muted-foreground">{t(explanation.descriptionKey, explanation.descriptionParams)}</p>
            {explanation.evidence.chartSpec && (
                <div className="block w-full min-w-0 overflow-x-auto rounded-md border bg-background p-3">
                    <EvidenceChart spec={explanation.evidence.chartSpec} config={config} dark={dark} />
                </div>
            )}
            {explanation.evidence.rows && <EvidenceRows rows={explanation.evidence.rows} columnLabel={columnLabel} />}
        </div>
    );
};

const OverviewChips: React.FC<{
    counts: Map<IExplanationType, number>;
    total: number;
    activeType: IExplanationType | 'all';
    onSelect: (type: IExplanationType | 'all') => void;
}> = ({ counts, total, activeType, onSelect }) => {
    const { t } = useTranslation();
    const chipClass = (active: boolean) =>
        cn(
            'inline-flex h-7 shrink-0 items-center rounded-full px-3 text-xs font-medium transition-colors',
            active ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-accent hover:text-accent-foreground'
        );

    return (
        <div className="mt-3 flex gap-2 overflow-x-auto">
            <button type="button" className={chipClass(activeType === 'all')} onClick={() => onSelect('all')}>
                {t('explain.overview.all')} · {total}
            </button>
            {EXPLANATION_ORDER.map((type) => {
                const count = counts.get(type) ?? 0;
                if (count === 0) return null;
                return (
                    <button
                        type="button"
                        key={type}
                        className={chipClass(activeType === type)}
                        onClick={() => onSelect(activeType === type ? 'all' : type)}
                    >
                        {t(`explain.type.${TYPE_KEY[type]}`)} · {count}
                    </button>
                );
            })}
        </div>
    );
};

const ExplainData: React.FC<{
    themeKey: IThemeKey;
    datasetNames?: Record<string, string>;
}> = observer(({ themeKey, datasetNames }) => {
    const vizStore = useVizStore();
    const dark = useContext(themeContext);
    const compute = useCompututaion();
    const { currentVis, showInsightBoard, selectedMarkObject } = vizStore;
    // Joined marks carry the renderer's path-qualified field ids. Use the same
    // projection for the explanation and the join that supplies its rows.
    const plan = useMemo(() => planDatasets(currentVis), [currentVis]);
    const computationFunction = useMemo(() => datasetComputation(plan, compute), [plan, compute]);
    const [results, setResults] = useState<IExplainerResult[]>([]);
    const [loading, setLoading] = useState(false);
    const [candidateLimit, setCandidateLimit] = useState(DEFAULT_CANDIDATE_LIMIT);
    const [activeType, setActiveType] = useState<IExplanationType | 'all'>('all');
    const [selectedId, setSelectedId] = useState<string>();
    // Every click replaces the selection. Keep its typed values through the query
    // and omit absent keys so an ungrouped series stays an empty selection.
    const selectedMark = useMemo(() => {
        const values = Object.entries(toJS(selectedMarkObject)).filter(([, value]) => value !== undefined);
        return Object.fromEntries(values);
    }, [selectedMarkObject]);

    const vegaConfig = useMemo<VegaGlobalConfig>(() => {
        const config: VegaGlobalConfig = {
            ...builtInThemes[themeKey ?? 'vega']?.[dark],
        };
        return config;
    }, [themeKey, dark]);

    const { t } = useTranslation();

    useEffect(() => {
        setCandidateLimit(DEFAULT_CANDIDATE_LIMIT);
    }, [selectedMark, showInsightBoard]);

    const ctx = useMemo<IExplainContext>(() => {
        const { encodings, config } = plan.chart;
        const fields = getViewEncodingFields(encodings, config.geoms[0]);
        return {
            allFields: getAllFields(encodings),
            viewDimensions: fields.filter(f => f.analyticType === 'dimension'),
            viewMeasures: fields.filter(f => f.analyticType === 'measure'),
            viewFilters: encodings.filters,
            timezoneDisplayOffset: config.timezoneDisplayOffset,
            selectedMark,
            candidateLimit,
        };
    }, [plan, selectedMark, candidateLimit]);
    const { allFields, viewDimensions } = ctx;
    const columnLabel = (fid: string) => {
        if (!plan.join?.length) return fid;
        const field = allFields.find(f => f.fid === fid);
        if (!field) return fid;
        const name = field.name || field.originalFid || fid;
        return field.dataset ? `${datasetNames?.[field.dataset] || field.dataset} · ${name}` : name;
    };

    // Raw marks may contain only measures. Explain queries filter by selected dimensions,
    // so without one they would analyze the whole view instead of the clicked mark.
    const hasSelection = viewDimensions.some(({ fid }) => Object.prototype.hasOwnProperty.call(ctx.selectedMark, fid));
    const emptyLabel = t('data_table.empty_value');
    const selectedMarkSummary = useMemo(() => {
        return viewDimensions
            .filter(({ fid }) => ctx.selectedMark[fid] !== undefined)
            .map(({ fid, expression }) => {
                const value = ctx.selectedMark[fid];
                // Imported shelves can leave the bin expression on the dataset field.
                const bin = Array.isArray(value) && (expression ?? allFields.find(field => field.fid === fid)?.expression)?.op === 'bin';
                return formatSelectedMember(value, emptyLabel, bin);
            })
            .join(' · ');
    }, [allFields, ctx.selectedMark, emptyLabel, viewDimensions]);

    useEffect(() => {
        let cancelled = false;
        if (!showInsightBoard || !hasSelection) {
            setResults([]);
            setLoading(false);
            return () => {
                cancelled = true;
            };
        }

        setResults([]);
        setLoading(true);
        setActiveType('all');
        setSelectedId(undefined);

        (async () => {
            try {
                for await (const result of explainMark(ctx, computationFunction, defaultExplainers)) {
                    if (cancelled) return;
                    setResults((prev) => [...prev.filter((item) => item.explainer !== result.explainer), result]);
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [computationFunction, ctx, hasSelection, showInsightBoard]);

    const resultsByType = useMemo(() => {
        return new Map(results.map((result) => [result.explainer, result]));
    }, [results]);

    const insightCounts = useMemo(() => {
        return new Map(EXPLANATION_ORDER.map((type) => [type, resultsByType.get(type)?.explanations.length ?? 0]));
    }, [resultsByType]);

    const explanationSections = useMemo<ExplanationSection[]>(() => {
        return EXPLANATION_ORDER.flatMap((type) => {
            if (activeType !== 'all' && activeType !== type) return [];
            const result = resultsByType.get(type);
            if (!result || result.status !== 'ok' || result.explanations.length === 0) return [];

            const items = sortExplanations(result.explanations).map((explanation, index) => ({
                id: explanationId(type, explanation, index),
                type,
                explanation,
            }));
            return [{ type, items }];
        });
    }, [activeType, resultsByType]);

    const explanationItems = useMemo(() => explanationSections.flatMap((section) => section.items), [explanationSections]);
    const selectedItem = explanationItems.find((item) => item.id === selectedId);

    useEffect(() => {
        if (explanationItems.length === 0) {
            if (selectedId !== undefined) setSelectedId(undefined);
            return;
        }

        if (!selectedId || !explanationItems.some((item) => item.id === selectedId)) {
            setSelectedId(explanationItems[0].id);
        }
    }, [explanationItems, selectedId]);

    const hasExplanations = results.some((result) => result.explanations.length > 0);
    const totalInsights = results.reduce((sum, result) => sum + result.explanations.length, 0);
    const footerNotes = results.filter((result) => (result.status === 'skipped' || result.status === 'error') && result.reason);
    const showEmpty = !loading && results.length > 0 && !hasExplanations;
    const trunc = candidateTruncation(ctx);
    const showTruncation = !loading && results.length > 0 && trunc.truncated;

    const content = !hasSelection
        ? (
            <DialogContent className="lg:w-[520px]">
                <DialogTitle>{t('explain.title')}</DialogTitle>
                <DialogDescription className="mt-3 leading-6">{t('explain.noGroup')}</DialogDescription>
            </DialogContent>
        )
        : (
            <DialogContent className="lg:w-[1080px]" containerClassName="p-0">
                <div className="flex max-h-[min(760px,88vh)] flex-col">
                    <div className="border-b px-6 py-4">
                        <DialogTitle>{t('explain.title')}</DialogTitle>
                        {selectedMarkSummary && (
                            <DialogDescription className="mt-1 max-h-20 overflow-y-auto whitespace-pre-wrap break-words">{selectedMarkSummary}</DialogDescription>
                        )}
                        {results.length > 0 && (
                            <OverviewChips counts={insightCounts} total={totalInsights} activeType={activeType} onSelect={setActiveType} />
                        )}
                    </div>
                    <div className="flex min-h-0 flex-1 overflow-hidden">
                        <ExplanationList sections={explanationSections} selectedId={selectedId} empty={showEmpty} onSelect={setSelectedId} />
                        <div className="min-h-[22rem] min-w-0 flex-1 overflow-y-auto px-6 py-4">
                            {selectedItem ? (
                                <ExplanationDetail explanation={selectedItem.explanation} config={vegaConfig} dark={dark} columnLabel={columnLabel} />
                            ) : (
                                <div className="flex min-h-full items-center justify-center py-16 text-center text-sm text-muted-foreground">
                                    {results.length > 0 ? t('explain.detail.empty') : null}
                                </div>
                            )}
                        </div>
                    </div>
                    {loading && (
                        <div className="flex items-center gap-2 border-t px-6 py-3 text-xs text-muted-foreground">
                            <span className="h-3 w-3 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
                            <span>{t('explain.loading')}</span>
                        </div>
                    )}
                    {showTruncation && (
                        <div className="flex items-center justify-between gap-3 border-t px-6 py-3 text-xs text-muted-foreground">
                            <span>{t('explain.truncation.notice', { scanned: trunc.scanned, total: trunc.total })}</span>
                            <Button variant="outline" size="sm" onClick={() => setCandidateLimit((limit) => limit + 20)}>
                                {t('explain.truncation.more')}
                            </Button>
                        </div>
                    )}
                    {footerNotes.length > 0 && (
                        <details className="border-t bg-muted/30 px-6 py-3 text-xs text-muted-foreground">
                            <summary className="cursor-pointer font-medium">{t('explain.overview.skippedNote', { count: footerNotes.length })}</summary>
                            <div className="mt-2 space-y-1">
                                {footerNotes.map((result) => (
                                    <p key={result.explainer}>{result.status === 'skipped' ? t(result.reason ?? '') : result.reason}</p>
                                ))}
                            </div>
                        </details>
                    )}
                </div>
            </DialogContent>
        );

    return (
        <Dialog
            open={showInsightBoard}
            onOpenChange={() => {
                vizStore.setShowInsightBoard(false);
                setResults([]);
                setLoading(false);
                setCandidateLimit(DEFAULT_CANDIDATE_LIMIT);
                setActiveType('all');
                setSelectedId(undefined);
            }}
        >
            {content}
        </Dialog>
    );
});

export default ExplainData;
