import React, { useRef, useCallback, useState } from 'react';
import { ArrowUpTrayIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { observer } from 'mobx-react-lite';
import { useTranslation } from 'react-i18next';
import DropdownSelect from '../../components/dropdownSelect';
import Spinner from '../../components/spinner';
import { Button } from '@/components/ui/button';
import { classNames } from '../../utils';
import { charsetOptions } from './config';
import { goesToColumns, loadFileInto } from './loadFile';
import { CommonStore } from '../../store/commonStore';

interface IFileUploadProps {
    commonStore: CommonStore;
}

const FileUpload: React.FC<IFileUploadProps> = ({ commonStore }) => {
    const fileRef = useRef<HTMLInputElement>(null);
    const dragCountRef = useRef(0);
    const [dragOver, setDragOver] = useState(false);
    const [parsingFile, setParsingFile] = useState<File | null>(null);
    /** Share of a large file read so far, in whole percent. Null while unknown, as for files that are read in one go. */
    const [percent, setPercent] = useState<number | null>(null);
    const loadingRef = useRef<AbortSignal | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [encoding, setEncoding] = useState<string>('utf-8');

    const { t } = useTranslation('translation', { keyPrefix: 'DataSource.dialog.file' });

    const loadFile = useCallback(
        (file: File) => {
            const name = file.name;
            const lowerName = name.toLowerCase();
            const isJSON = lowerName.endsWith('.json');
            const isCSV = lowerName.endsWith('.csv') || lowerName.endsWith('.tsv') || lowerName.endsWith('.txt');
            if (!isJSON && !isCSV) {
                setError(t('unsupported', { file: name }));
                return;
            }
            const isLarge = goesToColumns(file, commonStore.provider);
            const signal = commonStore.startLoading();
            loadingRef.current = signal;
            setError(null);
            setParsingFile(file);
            setPercent(null);
            loadFileInto(commonStore, file, {
                format: isJSON ? 'json' : 'csv',
                encoding,
                signal,
                onProgress: (done) => {
                    if (!signal.aborted) setPercent(Math.floor(done * 100));
                },
            })
                .catch((err) => {
                    if (signal.aborted) return;
                    const message = isLarge && err instanceof Error ? err.message : '';
                    setError(message ? t('read_error_reason', { file: name, message }) : t('read_error', { file: name }));
                })
                .finally(() => {
                    if (loadingRef.current === signal) {
                        setParsingFile(null);
                    }
                });
        },
        [commonStore, encoding, t]
    );

    const cancel = (e: React.MouseEvent) => {
        e.stopPropagation();
        loadingRef.current = null;
        commonStore.cancelLoading();
        setParsingFile(null);
    };

    const onDrop = useCallback(
        (e: React.DragEvent) => {
            e.preventDefault();
            dragCountRef.current = 0;
            setDragOver(false);
            if (parsingFile) return;
            const file = e.dataTransfer.files?.[0];
            if (file) {
                loadFile(file);
            }
        },
        [loadFile, parsingFile]
    );

    const openFilePicker = useCallback(() => {
        if (!parsingFile && fileRef.current) {
            fileRef.current.click();
        }
    }, [parsingFile]);

    return (
        <div className="flex flex-col gap-2">
            <input
                style={{ display: 'none' }}
                type="file"
                ref={fileRef}
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                        loadFile(file);
                    }
                    e.target.value = '';
                }}
                accept=".csv,.tsv,.txt,.json"
            />
            <div
                role="button"
                tabIndex={0}
                aria-label={t('drop_title')}
                className={classNames(
                    'flex flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed px-6 py-10 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    parsingFile ? 'cursor-wait' : 'cursor-pointer',
                    dragOver ? 'border-primary bg-primary/10' : 'border-border hover:border-primary/50 hover:bg-accent/50'
                )}
                onClick={openFilePicker}
                onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openFilePicker();
                    }
                }}
                onDragEnter={(e) => {
                    e.preventDefault();
                    dragCountRef.current += 1;
                    setDragOver(true);
                }}
                onDragOver={(e) => {
                    e.preventDefault();
                }}
                onDragLeave={(e) => {
                    e.preventDefault();
                    dragCountRef.current -= 1;
                    if (dragCountRef.current <= 0) {
                        dragCountRef.current = 0;
                        setDragOver(false);
                    }
                }}
                onDrop={onDrop}
            >
                {parsingFile ? (
                    <>
                        <Spinner className="h-8 w-8 text-primary" />
                        <p className="mt-2 font-medium tabular-nums text-foreground">
                            {percent === null ? t('parsing', { file: parsingFile.name }) : t('parsing_progress', { file: parsingFile.name, percent })}
                        </p>
                        {goesToColumns(parsingFile, commonStore.provider) && (
                            <Button className="mt-1" size="sm" variant="outline" onClick={cancel}>
                                {t('cancel')}
                            </Button>
                        )}
                    </>
                ) : (
                    <>
                        <ArrowUpTrayIcon className="h-8 w-8 text-muted-foreground" />
                        <p className="mt-2 font-medium text-foreground">{t('drop_title')}</p>
                        <p className="text-xs text-muted-foreground">{t('drop_desc')}</p>
                    </>
                )}
            </div>
            <div className="flex items-start justify-between gap-4">
                {error ? (
                    <p role="alert" className="flex items-center gap-1 text-xs text-destructive">
                        <ExclamationTriangleIcon className="h-4 w-4 shrink-0" />
                        {error}
                    </p>
                ) : (
                    <span />
                )}
                <div className="flex shrink-0 items-center gap-2">
                    <label className="text-xs text-muted-foreground">{t('charset')}</label>
                    <DropdownSelect
                        className="text-xs !h-7"
                        options={charsetOptions}
                        selectedKey={encoding}
                        onSelect={setEncoding}
                    />
                </div>
            </div>
        </div>
    );
};

export default observer(FileUpload);
