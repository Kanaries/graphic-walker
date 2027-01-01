import React, { useMemo } from 'react';
import { Droppable } from '@kanaries/react-beautiful-dnd';
import { DRAGGABLE_STATE_KEYS } from './fieldsContext';
import { AestheticFieldContainer } from './components';
import SingleEncodeEditor from './encodeFields/singleEncodeEditor';
import { observer } from 'mobx-react-lite';
import { useVizStore } from '../store';
import MultiEncodeEditor from './encodeFields/multiEncodeEditor';
import { GLOBAL_CONFIG } from '../config';
import { useTranslation } from 'react-i18next';
import { MEA_KEY_ID } from '../constants';
import { autoMark } from '../vis/spec/mark';
import type { IViewField } from '../interfaces';

type aestheticFields = 'color' | 'opacity' | 'size' | 'shape' | 'details' | 'text';

const aestheticFields = DRAGGABLE_STATE_KEYS.filter((f) => ['color', 'opacity', 'size', 'shape', 'details', 'text'].includes(f.id)) as {
    id: aestheticFields;
    mode: 0 | 1;
}[];

const AestheticFields: React.FC = (props) => {
    const vizStore = useVizStore();
    const { t } = useTranslation();
    const { config, layout, currentEncodings } = vizStore;
    const { geoms } = config;
    const terminals = (shelf: IViewField[]) => {
        const active = config.defaultAggregated ? shelf : shelf.filter(field => field.aggName !== 'expr');
        const measures = active.filter(field => field.analyticType === 'measure');
        return measures.length ? measures : active.slice(-1);
    };
    const canExtend = (layout.renderer ?? 'native') === 'native' && geoms[0] === 'rect' &&
        [currentEncodings.columns, currentEncodings.rows].some(shelf => {
            const active = config.defaultAggregated ? shelf : shelf.filter(field => field.aggName !== 'expr');
            return terminals(active).some(field => {
                if (field.analyticType === 'measure') return true;
                const expression = field.expression ?? currentEncodings.dimensions.find(f => f.fid === field.fid)?.expression;
                if (expression?.op === 'bin') return false;
                return field.semanticType === 'quantitative' || (field.semanticType === 'temporal' && (!field.computed || field.timeUnit));
            });
        });
    const canSplit = (layout.renderer ?? 'native') === 'native' &&
        currentEncodings.details.some(f => f.analyticType === 'dimension' && f.fid !== MEA_KEY_ID && f.aggName !== 'expr') &&
        (['area', 'line', 'trail'].includes(geoms[0]) || (geoms[0] === 'auto' &&
            terminals(currentEncodings.columns).some(x => terminals(currentEncodings.rows).some(y =>
                autoMark([x.semanticType, y.semanticType], config.defaultAggregated) === 'line'))));

    const channels = useMemo(() => {
        switch (geoms[0]) {
            case 'bar':
            case 'tick':
            case 'arc':
            case 'line':
            case 'area':
            case 'boxplot':
                return aestheticFields.filter((f) => f.id !== 'shape');
            case 'text':
                return aestheticFields.filter((f) => f.id === 'text' || f.id === 'color' || f.id === 'size' || f.id === 'opacity');
            case 'table':
                return [];
            case 'poi':
                return aestheticFields.filter((f) => f.id === 'color' || f.id === 'opacity' || f.id === 'size' || f.id === 'details');
            case 'choropleth':
                return aestheticFields.filter((f) => f.id === 'color' || f.id === 'opacity' || f.id === 'text' || f.id === 'details');
            default:
                return aestheticFields.filter((f) => f.id !== 'text');
        }
    }, [geoms[0]]);

    return (
        <div>
            {channels.map((dkey, i, { length }) => {
                if (GLOBAL_CONFIG.CHANNEL_LIMIT[dkey.id] === 1) {
                    return (
                        <AestheticFieldContainer name={dkey.id} key={dkey.id} style={{ position: 'relative' }}>
                            <Droppable droppableId={dkey.id} direction="horizontal">
                                {(provided, snapshot) => <SingleEncodeEditor dkey={dkey} provided={provided} snapshot={snapshot} />}
                            </Droppable>
                        </AestheticFieldContainer>
                    );
                } else {
                    return (
                        <AestheticFieldContainer name={dkey.id} key={dkey.id} style={{ position: 'relative' }}>
                            <Droppable droppableId={dkey.id} direction="vertical">
                                {(provided, snapshot) => <MultiEncodeEditor dkey={dkey} provided={provided} snapshot={snapshot} />}
                            </Droppable>
                        </AestheticFieldContainer>
                    );
                }
            })}
            {canExtend && (
                <label className="my-1 ml-1 flex w-fit cursor-pointer items-center gap-2 text-xs">
                    <input type="checkbox" checked={layout.rectFromBaseline !== false}
                        onChange={(e) => vizStore.setVisualLayout('rectFromBaseline', e.target.checked)} />
                    {t('config.rect_from_baseline')}
                </label>
            )}
            {canSplit && (
                <label className="my-1 ml-1 flex w-fit cursor-pointer items-center gap-2 text-xs">
                    <input type="checkbox" checked={Boolean(layout.splitPathsByDetails)}
                        onChange={(e) => vizStore.setVisualLayout('splitPathsByDetails', e.target.checked)} />
                    {t('config.split_paths_by_details')}
                </label>
            )}
        </div>
    );
};

export default observer(AestheticFields);
