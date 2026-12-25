import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useTranslation } from 'react-i18next';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { downloadBlob } from '../utils/save';
import GwFile from './dataSelection/gwFile';
import DataSelection from './dataSelection';
import DropdownSelect from '../components/dropdownSelect';
import { IUIThemeConfig, IComputationFunction, IDarkMode, IDataSourceEventType, IDataSourceProvider, IMutField, IThemeKey } from '../interfaces';
import { sweepOrphanedStorage } from '../computation/engine';
import { syncProviderSpecs } from './syncSpecs';
import { ShadowDom } from '../shadow-dom';
import { CommonStore } from '../store/commonStore';
import { VizSpecStore } from '../store/visualSpecStore';
import { useCurrentMediaTheme } from '../utils/media';
import { GWGlobalConfig } from '../vis/theme';
import { composeContext } from '../utils/context';
import { portalContainerContext, themeContext, vegaThemeContext } from '../store/theme';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface DSSegmentProps {
    commonStore: CommonStore;
    dataSources: { name: string; id: string }[];
    selectedId: string;
    onSelectId: (value: string) => void;
    onSave?: () => Promise<Blob>;
    onLoad?: (file: File) => Promise<void>;
}

interface IFileError {
    task: 'import' | 'export';
    message: string;
}

const DataSourceSegment: React.FC<DSSegmentProps> = observer((props) => {
    const { commonStore, dataSources, onSelectId, selectedId, onLoad, onSave } = props;
    const gwFileRef = useRef<HTMLInputElement>(null);
    const { t } = useTranslation();
    const [fileError, setFileError] = useState<IFileError | null>(null);
    const [runningTask, setRunningTask] = useState<IFileError['task'] | null>(null);

    const runFileTask = async (task: IFileError['task'], run: () => Promise<void>) => {
        setFileError(null);
        commonStore.clearCommitError();
        setRunningTask(task);
        try {
            await run();
        } catch (error) {
            setFileError({ task, message: error instanceof Error ? error.message : String(error) });
        } finally {
            setRunningTask(null);
        }
    };

    const { showDSPanel, commitError } = commonStore;
    const errorText = fileError
        ? t(`DataSource.errors.${fileError.task}`, { message: fileError.message })
        : commitError !== null && t('DataSource.errors.add', { message: commitError });
    return (
        <div className="font-sans gap-2 flex flex-wrap items-center m-4 p-4 border rounded-md">
            {onLoad && <GwFile onImport={(file) => runFileTask('import', () => onLoad(file))} fileRef={gwFileRef} />}
            {/* <label className="text-xs mr-1 whitespace-nowrap self-center h-4">
                {t("DataSource.labels.cur_dataset")}
            </label> */}
            <div>
                <DropdownSelect
                    className="text-xs !h-8"
                    options={dataSources.map((d) => ({ label: d.name, value: d.id }))}
                    selectedKey={selectedId}
                    onSelect={onSelectId}
                    placeholder={t('DataSource.labels.cur_dataset')}
                />
            </div>

            <Button
                size="sm"
                onClick={() => {
                    setFileError(null);
                    commonStore.startDSBuildingTask();
                }}
            >
                {t('DataSource.buttons.create_dataset')}
            </Button>
            {onSave && (
                <Button
                    size="sm"
                    variant="outline"
                    disabled={runningTask !== null}
                    onClick={() => runFileTask('export', async () => downloadBlob(await onSave(), 'graphic-walker-notebook.json'))}
                >
                    {t('DataSource.buttons.export_as_file')}
                </Button>
            )}
            {onLoad && (
                <Button
                    size="sm"
                    variant="outline"
                    disabled={runningTask !== null}
                    onClick={() => {
                        if (gwFileRef.current) {
                            gwFileRef.current.click();
                        }
                    }}
                >
                    {t('DataSource.buttons.import_file')}
                </Button>
            )}
            {errorText && (
                <p role="alert" className="flex items-center gap-1 text-xs text-destructive">
                    <ExclamationTriangleIcon className="h-4 w-4 shrink-0" />
                    {errorText}
                </p>
            )}
            <Dialog
                onOpenChange={() => {
                    commonStore.setShowDSPanel(false);
                    commonStore.initTempDS();
                }}
                open={showDSPanel}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t('DataSource.dialog.create_data_source')}</DialogTitle>
                    </DialogHeader>
                    <DataSelection commonStore={commonStore} />
                </DialogContent>
            </Dialog>
        </div>
    );
});

/** Imports a file and gives the first dataset of the new list. The list event tells when it is there, as `onImportFile` need not return a promise. */
async function importInto(provider: IDataSourceProvider, importFile: (file: File) => unknown, file: File, onImported: (datasetId: string) => void) {
    const stopListening = provider.registerCallback((e) => {
        if (e & IDataSourceEventType.updateList) {
            stopListening();
            provider.getDataSourceList().then(([first]) => first && onImported(first.id));
        }
    });
    try {
        await importFile(file);
    } catch (error) {
        stopListening();
        throw error;
    }
}

const DataSourceThemeContext = composeContext({ themeContext, vegaThemeContext, portalContainerContext });

export function DataSourceSegmentComponent(props: {
    provider: IDataSourceProvider;
    displayOffset?: number;
    /** @deprecated renamed to appearence */
    dark?: IDarkMode;
    appearance?: IDarkMode;
    /** @deprecated use vizThemeConfig instead */
    themeKey?: IThemeKey;
    /** @deprecated use vizThemeConfig instead */
    themeConfig?: GWGlobalConfig;
    vizThemeConfig?: IThemeKey | GWGlobalConfig;
    /** @deprecated renamed to uiTheme */
    colorConfig?: IUIThemeConfig;
    uiTheme?: IUIThemeConfig;
    children: (props: {
        meta: IMutField[];
        onMetaChange: (fid: string, meta: Partial<IMutField>) => void;
        computation: IComputationFunction;
        storeRef: React.RefObject<VizSpecStore | null>;
        datasetName: string;
        syncSpecs: () => void;
    }) => React.ReactNode;
}) {
    useEffect(() => {
        sweepOrphanedStorage();
    }, []);

    const [selectedId, setSelectedId] = useState('');
    const [datasetList, setDatasetList] = useState<{ name: string; id: string }[]>([]);
    useEffect(() => {
        props.provider.getDataSourceList().then(setDatasetList);
        return props.provider.registerCallback((e) => {
            if (e & IDataSourceEventType.updateList) {
                props.provider.getDataSourceList().then(setDatasetList);
            }
        });
    }, [props.provider]);

    const dataset = useMemo(() => datasetList.find((x) => x.id === selectedId), [datasetList, selectedId]);

    const [computationID, refreshComputation] = useReducer((x: number) => x + 1, 0);
    const [meta, setMeta] = useState<IMutField[]>([]);
    const vizSpecStoreRef = useRef<VizSpecStore>(null);

    useEffect(() => {
        if (dataset) {
            const { provider } = props;
            provider.getMeta(dataset.id).then(setMeta);
            syncProviderSpecs(provider, dataset.id, vizSpecStoreRef);
            const disposer = provider.registerCallback((e, datasetId) => {
                if (dataset.id === datasetId) {
                    if (e & IDataSourceEventType.updateData) {
                        refreshComputation();
                    }
                    if (e & IDataSourceEventType.updateMeta) {
                        provider.getMeta(datasetId).then(setMeta);
                    }
                    if (e & IDataSourceEventType.updateSpec) {
                        syncProviderSpecs(provider, datasetId, vizSpecStoreRef);
                    }
                }
            });
            return () => {
                disposer();
                const data = vizSpecStoreRef.current?.exportAllCharts();
                data && provider.saveSpecs(dataset.id, JSON.stringify(data));
            };
        }
    }, [dataset, props.provider]);

    const computation = useMemo<IComputationFunction>(
        () => async (payload) => {
            return selectedId ? props.provider.queryData(payload, [selectedId]) : [];
        },
        [computationID, props.provider, selectedId]
    );

    const onMetaChange = useCallback(
        (fid: string, meta: Partial<IMutField>) => {
            setMeta((x) => {
                const result = x.map((f) => (f.fid === fid ? { ...f, ...meta } : f));
                props.provider.setMeta(selectedId, result);
                return result;
            });
        },
        [props.provider, selectedId]
    );

    const commonStore = useMemo(() => new CommonStore(props.provider, setSelectedId, { displayOffset: props.displayOffset }), [props.provider]);

    useEffect(() => {
        commonStore.setDisplayOffset(props.displayOffset);
    }, [props.displayOffset, commonStore]);

    useEffect(() => () => commonStore.releaseTempDataset(), [commonStore]);

    const onLoad = useMemo(() => {
        const importFile = props.provider.onImportFile;
        if (importFile) {
            return (file: File) => importInto(props.provider, importFile, file, setSelectedId);
        }
    }, [props.provider]);

    const onSave = useMemo(() => {
        const exportFile = props.provider.onExportFile;
        const saveSpecs = props.provider.saveSpecs;
        if (exportFile) {
            return async () => {
                const data = vizSpecStoreRef.current?.exportAllCharts();
                if (data) {
                    await saveSpecs(selectedId, JSON.stringify(data));
                }
                return exportFile();
            };
        }
    }, [selectedId, props.provider]);

    const syncSpecs = useCallback(() => {
        const data = vizSpecStoreRef.current?.exportAllCharts();
        if (data) {
            props.provider.saveSpecs(selectedId, JSON.stringify(data));
        }
    }, [selectedId, props.provider]);

    const darkMode = useCurrentMediaTheme(props.appearance ?? props.dark);
    const [currentTheme, setCurrentTheme] = useState<IThemeKey | GWGlobalConfig>(
        (props.vizThemeConfig ?? props.themeConfig ?? props.themeKey) as IThemeKey | GWGlobalConfig
    );
    const [portal, setPortal] = useState<HTMLDivElement | null>(null);

    return (
        <>
            <ShadowDom
                // This host is toolbar-sized, while its create-data-source dialog
                // must remain reachable in the viewport.
                containOverlays={false}
                uiTheme={props.uiTheme ?? props.colorConfig}
            >
                <DataSourceThemeContext
                    themeContext={darkMode}
                    vegaThemeContext={{ vizThemeConfig: currentTheme, setVizThemeConfig: setCurrentTheme }}
                    portalContainerContext={portal}
                >
                    <div className={`${darkMode === 'dark' ? 'dark' : ''} App`}>
                        <DataSourceSegment
                            commonStore={commonStore}
                            dataSources={datasetList}
                            onSelectId={setSelectedId}
                            selectedId={selectedId}
                            onLoad={onLoad}
                            onSave={onSave}
                        />
                        <div ref={setPortal} />
                    </div>
                </DataSourceThemeContext>
            </ShadowDom>
            <props.children
                computation={computation}
                datasetName={dataset?.name ?? ''}
                meta={meta}
                onMetaChange={onMetaChange}
                storeRef={vizSpecStoreRef}
                syncSpecs={syncSpecs}
            />
        </>
    );
}

export default DataSourceSegment;
