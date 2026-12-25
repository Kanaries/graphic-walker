import React from 'react';
import { observer } from 'mobx-react-lite';
import { useTranslation } from 'react-i18next';
import { ChevronLeftIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import Table from '../table';
import { CommonStore } from '../../store/commonStore';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { IColumnNotice } from '../../lib/inferColumn';

interface IDataPreviewProps {
    commonStore: CommonStore;
}

/** Fields whose values could be read in more than one way, each with the other way one click away. */
const FieldNotices: React.FC<IDataPreviewProps> = observer(({ commonStore }) => {
    const { t } = useTranslation('translation', { keyPrefix: 'DataSource.dialog.preview.notice' });
    const notices = commonStore.tmpDSRawFields.flatMap((field) => {
        const { fid } = field;
        return (commonStore.tmpDSNotices[fid] ?? []).map((notice) => ({ fid, name: field.name || fid, notice }));
    });
    if (notices.length === 0) return null;

    const describe = (notice: IColumnNotice): { message: string; action: string; onAction: (fid: string) => void } => {
        if (notice.type === 'ambiguous_date') {
            const { sample, order } = notice;
            const other = order === 'mdy' ? 'dmy' : 'mdy';
            return {
                message: t(`read_as_${order}`, { sample }),
                action: t(`use_${other}`),
                onAction: (fid) => commonStore.readTempField(fid, { semanticType: 'temporal', dateOrder: other }),
            };
        }
        const { type, sample } = notice;
        const count = { invalid: notice.invalid.toLocaleString(), total: notice.total.toLocaleString() };
        const semanticType = type === 'mostly_number' ? 'quantitative' : type === 'mostly_date' ? 'temporal' : 'nominal';
        return {
            message: t(type, { sample, ...count }),
            action: t(`use_${semanticType}`),
            onAction: (fid) => commonStore.readTempField(fid, { semanticType }),
        };
    };

    return (
        <ul data-testid="import-notices" className="max-h-32 divide-y overflow-y-auto rounded-md border text-xs">
            {notices.map(({ fid, name, notice }) => {
                const { message, action, onAction } = describe(notice);
                return (
                    <li key={`${fid}:${notice.type}`} className="flex items-center gap-2 px-3 py-1.5">
                        <ExclamationTriangleIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 break-words">
                            <span className="font-medium">{name}</span> <span className="text-muted-foreground">{message}</span>
                        </span>
                        <Button variant="outline" size="sm" className="ml-auto h-6 shrink-0 px-2" aria-label={`${action}: ${name}`} onClick={() => onAction(fid)}>
                            {action}
                        </Button>
                    </li>
                );
            })}
        </ul>
    );
});

const DataPreview: React.FC<IDataPreviewProps> = ({ commonStore }) => {
    const { tmpDSName, tmpDataSource, tmpDSRawFields } = commonStore;
    const { t } = useTranslation('translation', { keyPrefix: 'DataSource.dialog.preview' });

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                        commonStore.initTempDS();
                    }}
                >
                    <ChevronLeftIcon className="mr-1 h-4 w-4" />
                    {t('back')}
                </Button>
                <Input
                    type="text"
                    aria-label={t('dataset_name')}
                    placeholder={t('dataset_name')}
                    value={tmpDSName}
                    onChange={(e) => {
                        commonStore.updateTempName(e.target.value);
                    }}
                    className="w-48"
                />
                <span className="text-xs text-muted-foreground">
                    {t('meta', { rows: tmpDataSource.length.toLocaleString(), cols: tmpDSRawFields.length })}
                </span>
                <Button
                    className="ml-auto"
                    disabled={tmpDSName.trim().length === 0}
                    onClick={() => {
                        commonStore.commitTempDS();
                    }}
                >
                    {t('use_data')}
                </Button>
            </div>
            <FieldNotices commonStore={commonStore} />
            <Table commonStore={commonStore} />
            <p className="text-xs text-muted-foreground">{t('tip')}</p>
        </div>
    );
};

export default observer(DataPreview);
