import { useMemo } from 'react';
import { getComputation } from '../computation/clientComputation';
import type { IComputationFunction, IMutField, IRow } from '../interfaces';
import { guardDataKeys } from './dataPrep';
import { fingerprintRows, isLargeData, matchesFingerprint, type IRowsFingerprint } from './largeRows';

interface IDataSourceProps {
    data?: IRow[] | Record<string, IRow[]>;
    /** Hosts without type checks also pass null while they load their fields. */
    fields?: IMutField[] | null;
    computation?: IComputationFunction;
    fieldKeyGuard?: boolean;
    onMetaChange?: (fid: string, meta: Partial<IMutField>) => void;
}

const NO_FIELDS: IMutField[] = [];

/** The computation of each large array. A new one runs every query again, which takes long on many rows. */
const largeComputations = new WeakMap<IRow[], { fingerprint: IRowsFingerprint; computation: IComputationFunction }>();

function getLocalComputation(rows: IRow[]): IComputationFunction {
    if (!isLargeData(rows)) return getComputation(rows);
    const known = largeComputations.get(rows);
    if (known && matchesFingerprint(rows, known.fingerprint)) return known.computation;
    const computation = getComputation(rows);
    largeComputations.set(rows, { fingerprint: fingerprintRows(rows), computation });
    return computation;
}

/** The computation and fields of a component that takes either rows or a computation, with field keys replaced by safe ones on demand. */
export function useDataSource({ data, fields: givenFields, computation, fieldKeyGuard, onMetaChange }: IDataSourceProps) {
    const fields = givenFields ?? NO_FIELDS;
    const isGuarded = Boolean(Array.isArray(data) && fieldKeyGuard);
    const safeMetas = useMemo(() => (isGuarded ? guardDataKeys([], fields).safeMetas : fields), [isGuarded, fields]);
    // A host that edits its rows in place sees the result once it passes new `fields` or a new `onMetaChange`.
    const localComputation = useMemo(
        () => data && (Array.isArray(data) ? getLocalComputation(isGuarded ? guardDataKeys(data, fields).safeData : data) : getComputation(data)),
        [data, isGuarded, fields, onMetaChange],
    );
    const safeOnMetaChange = useMemo(() => {
        if (!isGuarded || !onMetaChange) return onMetaChange;
        return (safeFid: string, meta: Partial<IMutField>) => {
            const index = safeMetas.findIndex((x) => x.fid === safeFid);
            if (index >= 0) onMetaChange(fields[index].fid, meta);
        };
    }, [isGuarded, onMetaChange, safeMetas, fields]);
    return { computation: localComputation ?? computation, safeMetas, onMetaChange: safeOnMetaChange };
}
