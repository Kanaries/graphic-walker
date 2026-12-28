import React from 'react';
import { EllipsisVerticalIcon } from '@heroicons/react/24/outline';
import { Draggable, DroppableProvided } from '@kanaries/react-beautiful-dnd';
import { observer } from 'mobx-react-lite';
import { useVizStore } from '../../store';
import DataTypeIcon from '../../components/dataTypeIcon';
import ActionMenu from '../../components/actionMenu';
import { FieldPill } from './fieldPill';
import { useMenuActions } from './utils';
import { refMapper } from '../fieldsContext';
import { getFieldIdentifier } from '@/utils';

const DimFields: React.FC<{ datasetNames?: Record<string, string> }> = (props) => {
    const vizStore = useVizStore();
    // read in the observer render scope: the render prop below runs outside mobx tracking
    const { dimensions, selectedFieldIds } = vizStore;
    const menuActions = useMenuActions('dimensions', props.datasetNames);
    return (
        <div className="relative touch-none">
            {dimensions.map((f, index) => (
                <Draggable key={getFieldIdentifier(f)} draggableId={`dimension_${getFieldIdentifier(f)}`} index={index}>
                    {(provided, snapshot) => {
                        const label = f.dataset ? `${props.datasetNames?.[f.dataset] || f.dataset} · ${f.name || f.fid}` : f.name;
                        const selected = selectedFieldIds.includes(getFieldIdentifier(f));
                        return (
                            <ActionMenu title={label} menu={menuActions[index]} enableContextMenu={false} disabled={snapshot.isDragging}>
                                <FieldPill
                                    data-field-pill
                                    onClick={(e) => {
                                        if (e.metaKey || e.ctrlKey) {
                                            vizStore.toggleFieldSelection(getFieldIdentifier(f));
                                        } else {
                                            vizStore.selectField(getFieldIdentifier(f));
                                        }
                                    }}
                                    className={`touch-none flex pt-0.5 pb-0.5 pl-2 pr-2 mx-0 m-1 text-xs hover:bg-dimension/20 transition-colors rounded-md truncate border ${
                                        selected ? 'border-primary/50 bg-primary/10' : 'border-transparent'
                                    } ${snapshot.isDragging ? 'bg-dimension/20' : ''}`}
                                    ref={refMapper(provided.innerRef)}
                                    $isDragging={snapshot.isDragging}
                                    {...provided.draggableProps}
                                    {...provided.dragHandleProps}
                                >
                                    <DataTypeIcon dataType={f.semanticType} analyticType={f.analyticType} />
                                    <span className="ml-0.5" title={label}>
                                        {label}
                                    </span>
                                    <ActionMenu.Button as="div">
                                        <EllipsisVerticalIcon className="w-4 h-4" />
                                    </ActionMenu.Button>
                                </FieldPill>
                                {
                                    <FieldPill
                                        className={`pt-0.5 pb-0.5 pl-2 pr-2 mx-0 m-1 text-xs hover:bg-dimension/20 rounded-full border border-dimension truncate ${
                                            snapshot.isDragging ? 'bg-dimension/20 flex' : 'hidden'
                                        }`}
                                        $isDragging={snapshot.isDragging}
                                    >
                                        <DataTypeIcon dataType={f.semanticType} analyticType={f.analyticType} />
                                        <span className="ml-0.5" title={label}>
                                            {label}
                                        </span>
                                        <ActionMenu.Button as="div">
                                            <EllipsisVerticalIcon className="w-4 h-4" />
                                        </ActionMenu.Button>
                                    </FieldPill>
                                }
                            </ActionMenu>
                        );
                    }}
                </Draggable>
            ))}
        </div>
    );
};

export default observer(DimFields);
