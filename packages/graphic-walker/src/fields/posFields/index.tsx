import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { pieFacetsEnabled } from '../../models/visSpec';
import { observer } from 'mobx-react-lite';
import { Droppable } from '@kanaries/react-beautiful-dnd';
import { useVizStore } from '../../store';
import { FieldListContainer } from '../components';
import { DRAGGABLE_STATE_KEYS } from '../fieldsContext';
import OBFieldContainer from '../obComponents/obFContainer';

import { IDraggableViewStateKey } from '../../interfaces';

const PosFields: React.FC = (props) => {
    const vizStore = useVizStore();
    const { config, layout } = vizStore;
    const { geoms, coordSystem = 'generic' } = config;
    const { t } = useTranslation();
    const nativePie = coordSystem !== 'geographic' && geoms[0] === 'arc' && (layout.renderer ?? 'native') === 'native';
    const facetedPie = pieFacetsEnabled(layout);

    const channels = useMemo(() => {
        if (coordSystem === 'geographic') {
            if (geoms[0] === 'choropleth') {
                return DRAGGABLE_STATE_KEYS.filter((f) => f.id === 'geoId') as IDraggableViewStateKey[];
            }
            return DRAGGABLE_STATE_KEYS.filter((f) => f.id === 'longitude' || f.id === 'latitude') as IDraggableViewStateKey[];
        }
        if (geoms[0] === 'arc') {
            return DRAGGABLE_STATE_KEYS.filter((f) => f.id === 'radius' || f.id === 'theta' || (facetedPie && (f.id === 'columns' || f.id === 'rows'))) as IDraggableViewStateKey[];
        }
        return DRAGGABLE_STATE_KEYS.filter((f) => f.id === 'columns' || f.id === 'rows') as IDraggableViewStateKey[];
    }, [geoms[0], coordSystem, facetedPie]);
    return (
        <div>
            {nativePie && (
                <label className="my-1 ml-1 flex w-fit cursor-pointer items-center gap-2 text-xs">
                    <input type="checkbox" checked={facetedPie} onChange={(e) => vizStore.setVisualLayout('pieFacets', e.target.checked)} />
                    {t('config.pie_facets')}
                </label>
            )}
            {channels.map((dkey, i) => (
                <FieldListContainer name={dkey.id} key={dkey.id}>
                    <Droppable droppableId={dkey.id} direction="horizontal">
                        {(provided, snapshot) => <OBFieldContainer dkey={dkey} provided={provided} />}
                    </Droppable>
                </FieldListContainer>
            ))}
        </div>
    );
};

export default observer(PosFields);
