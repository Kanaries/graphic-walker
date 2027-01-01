import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { observer } from 'mobx-react-lite';
import { useTranslation } from 'react-i18next';
import {
    IAppI18nProps,
    IVizProps,
    IErrorHandlerProps,
    IVizAppProps,
    ISpecProps,
    IComputationContextProps,
    IComputationProps,
    IComputationFunction,
    IThemeKey,
    IFilterRule,
    IFilterField,
    IVisualLayout,
} from './interfaces';
import { GWGlobalConfig } from './vis/theme';
import ReactiveRenderer from './renderer/index';
import { ComputationContext, VizStoreWrapper, useCompututaion, useVizStore, withErrorReport, withTimeout } from './store';
import { mergeLocaleRes, setLocaleLanguage } from './locales/i18n';
import { useSpecProps } from './store/useSpecProps';
import { useDataSource } from './utils/useDataSource';
import { ErrorContext } from './utils/reportError';
import { ErrorBoundary } from 'react-error-boundary';
import Errorpanel from './components/errorpanel';
import { useCurrentMediaTheme } from './utils/media';
import { classNames, getFilterMeaAggKey, parseErrorMessage } from './utils';
import { SimpleOneOfSelector, SimpleRange, SimpleSearcher, SimpleTemporalRange } from './fields/filterField/simple';
import { toWorkflow } from './utils/workflow';
import { useResizeDetector } from 'react-resize-detector';
import { VizAppContext } from './store/context';

type BaseVizProps = IAppI18nProps &
    IVizProps &
    IErrorHandlerProps &
    ISpecProps &
    IComputationContextProps & {
        darkMode?: 'light' | 'dark';
        overrideSize?: IVisualLayout['size'];
        containerClassName?: string;
        containerStyle?: React.CSSProperties;
    };

const XL = 1280;
const MD = 768;

export const RendererApp = observer(function VizApp(props: BaseVizProps) {
    const {
        computation,
        darkMode = 'light',
        i18nLang = 'en-US',
        i18nResources,
        themeKey = 'vega',
        themeConfig,
        vizThemeConfig,
        geographicData,
        computationTimeout = 60000,
        onError,
    } = props;

    const { i18n } = useTranslation();
    const curLang = i18n.language;

    useEffect(() => {
        if (i18nResources) {
            mergeLocaleRes(i18nResources);
        }
    }, [i18nResources]);

    useEffect(() => {
        if (i18nLang !== curLang) {
            setLocaleLanguage(i18nLang);
        }
    }, [i18nLang, curLang]);

    const vizStore = useVizStore();
    const [currentTheme, setCurrentTheme] = useState<IThemeKey | GWGlobalConfig>(
        (vizThemeConfig ?? themeConfig ?? themeKey) as IThemeKey | GWGlobalConfig
    );

    useEffect(() => {
        if (geographicData) {
            vizStore.setGeographicData(geographicData, geographicData.key);
        }
    }, [vizStore, geographicData]);

    useSpecProps(vizStore, props);

    const reportError = useCallback(
        (msg: string, code?: number) => {
            const err = new Error(`Error${code ? `(${code})` : ''}: ${msg}`);
            console.error(err);
            onError?.(err);
            if (code) {
                vizStore.updateShowErrorResolutionPanel(code, msg);
            }
        },
        [vizStore, onError]
    );

    const wrappedComputation = useMemo(
        () => (computation ? withErrorReport(withTimeout(computation, computationTimeout), (err) => reportError(parseErrorMessage(err), 501)) : async () => []),
        [reportError, computation, computationTimeout]
    );
    const [portal, setPortal] = useState<HTMLDivElement | null>(null);
    // Let the sheet observe the space below the filters. A grid row can
    // stretch an unsized chart without shrinking a host-specified height.
    // When filters take the available space, scroll to the remaining chart.
    // A host can supply an empty chart list while loading. Keep any
    // current-chart access outside the viewer's error boundary optional.
    const chart = vizStore.visList[vizStore.visIndex]?.now;
    const fullSheet = chart && (props.overrideSize ?? chart.layout.size).mode === 'full'
        && (chart.layout.renderer ?? 'native') === 'native' && chart.config.geoms[0] !== 'table' && chart.config.coordSystem !== 'geographic';

    return (
        <ErrorContext value={{ reportError }}>
            <ErrorBoundary fallback={<div>Something went wrong</div>} onError={props.onError}>
                <VizAppContext
                    ComputationContext={wrappedComputation}
                    themeContext={darkMode}
                    vegaThemeContext={{ vizThemeConfig: currentTheme, setVizThemeConfig: setCurrentTheme }}
                    portalContainerContext={portal}
                >
                    <div className={`${darkMode === 'dark' ? 'dark' : ''} App font-sans bg-background text-foreground m-0 p-0`}>
                        <div className={classNames(
                            'bg-background text-foreground',
                            fullSheet ? 'grid h-full grid-cols-1 gap-y-2 overflow-auto' : 'flex flex-col space-y-2',
                            // Without filters the sheet can use its 60px minimum plus padding.
                            fullSheet ? (vizStore.viewFilters.length ? 'grid-rows-[auto_minmax(160px,1fr)]' : 'grid-rows-[auto_minmax(76px,1fr)]') : undefined
                        )}>
                            <Errorpanel />
                            <FilterSection />
                            <div className={props.containerClassName} style={props.containerStyle}>
                                {computation && (
                                    <ReactiveRenderer
                                        vizThemeConfig={currentTheme}
                                        computationFunction={wrappedComputation}
                                        // @TODO remove channelScales
                                        scales={props.scales ?? props.channelScales}
                                        overrideSize={props.overrideSize}
                                    />
                                )}
                            </div>
                        </div>
                        <div ref={setPortal} />
                    </div>
                </VizAppContext>
            </ErrorBoundary>
        </ErrorContext>
    );
});

const FilterItem = observer(function FilterItem({ filter, onChange }: { filter: IFilterField; onChange: (rule: IFilterRule) => void }) {
    const vizStore = useVizStore();
    const { allFields, viewDimensions, config } = vizStore;
    const { timezoneDisplayOffset } = config;

    const computation = useCompututaion();

    const originalField = filter.enableAgg ? allFields.find((x) => x.fid === filter.fid) : undefined;
    const filterAggName = filter?.enableAgg ? filter.aggName : undefined;

    const transformedComputation = useMemo((): IComputationFunction => {
        if (originalField && viewDimensions.length > 0) {
            const preWorkflow = toWorkflow(
                [],
                allFields,
                viewDimensions,
                [{ ...originalField, aggName: filterAggName }],
                true,
                'none',
                [],
                undefined,
                timezoneDisplayOffset
            ).map((x) => {
                if (x.type === 'view') {
                    return {
                        ...x,
                        query: x.query.map((q) => {
                            if (q.op === 'aggregate') {
                                return { ...q, measures: q.measures.map((m) => ({ ...m, asFieldKey: m.field })) };
                            }
                            return q;
                        }),
                    };
                }
                return x;
            });
            return (query) =>
                computation({
                    ...query,
                    workflow: preWorkflow.concat(query.workflow.filter((x) => x.type !== 'transform')),
                });
        } else {
            return computation;
        }
    }, [computation, viewDimensions, originalField, filterAggName]);

    return (
        <ComputationContext.Provider value={transformedComputation}>
            {filter.rule?.type === 'regexp' && (
                <SimpleSearcher
                    allFields={allFields}
                    key={getFilterMeaAggKey(filter)}
                    field={filter}
                    onChange={onChange}
                    displayOffset={timezoneDisplayOffset}
                />
            )}
            {(filter.rule?.type === 'not in' || filter.rule?.type === 'one of') && (
                <SimpleOneOfSelector
                    allFields={allFields}
                    key={getFilterMeaAggKey(filter)}
                    field={filter}
                    onChange={onChange}
                    displayOffset={timezoneDisplayOffset}
                />
            )}
            {filter.rule?.type === 'range' && (
                <SimpleRange allFields={allFields} key={getFilterMeaAggKey(filter)} field={filter} onChange={onChange} displayOffset={timezoneDisplayOffset} />
            )}
            {filter.rule?.type === 'temporal range' && (
                <SimpleTemporalRange
                    allFields={allFields}
                    key={getFilterMeaAggKey(filter)}
                    field={filter}
                    onChange={onChange}
                    displayOffset={timezoneDisplayOffset}
                />
            )}
        </ComputationContext.Provider>
    );
});

const FilterSection = observer(function FilterSection() {
    const vizStore = useVizStore();

    const handleWriteFilter = React.useCallback(
        (index: number, rule: IFilterRule | null) => {
            if (index !== null) {
                vizStore.writeFilter(index, rule ?? null);
            }
        },
        [vizStore]
    );

    const { width = 0, ref } = useResizeDetector();

    const cols = width > XL ? 'grid-cols-3' : width > MD ? 'grid-cols-2' : 'grid-cols-1';

    return (
        <div className={classNames('grid gap-2 px-2', cols)} ref={ref}>
            {vizStore.viewFilters.map((filter, idx) => (
                <FilterItem key={filter.fid} filter={filter} onChange={(rule) => handleWriteFilter(idx, rule)} />
            ))}
        </div>
    );
});

export function RendererAppWithContext(
    props: IVizAppProps & IComputationProps & { overrideSize?: IVisualLayout['size']; containerClassName?: string; containerStyle?: React.CSSProperties }
) {
    const { dark, dataSource, computation, onMetaChange, fieldKeyGuard, keepAlive, storeRef, defaultConfig, defaultUIConfig, defaultRenderer, ...rest } = props;
    // @TODO remove deprecated props
    const appearance = props.appearance ?? props.dark;
    const data = props.data ?? props.dataSource;
    const {
        computation: safeComputation,
        safeMetas,
        onMetaChange: safeOnMetaChange,
    } = useDataSource({ data, fields: props.fields ?? props.rawFields, computation, fieldKeyGuard, onMetaChange });

    const darkMode = useCurrentMediaTheme(appearance);

    return (
        <VizStoreWrapper
            onMetaChange={safeOnMetaChange}
            meta={safeMetas}
            keepAlive={keepAlive}
            storeRef={storeRef}
            defaultConfig={defaultConfig}
            defaultUIConfig={defaultUIConfig}
            defaultRenderer={defaultRenderer}
        >
            <RendererApp {...rest} darkMode={darkMode} computation={safeComputation} />
        </VizStoreWrapper>
    );
}
