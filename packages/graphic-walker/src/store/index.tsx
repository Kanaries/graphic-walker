import React, { useContext, useMemo, useEffect, createContext } from 'react';
import { VizSpecStore } from './visualSpecStore';
import { computeWithin } from '../computation/engine/activity';
import { DatasetClosedError } from '../computation/engine/client';
import { IComputationFunction, IDefaultConfig, IDefaultUIConfig, IMutField, IRow, ISegmentKey } from '../interfaces';

function createKeepAliveContext<T, U extends any[]>(create: (...args: U) => T) {
    const dict: Record<string, T> = {};
    return (key?: string, ...args: U): T => {
        if (key) {
            if (!dict[key]) dict[key] = create(...args);
            return dict[key];
        } else {
            return create(...args);
        }
    };
}

const getVizStore = createKeepAliveContext(
    (
        meta: IMutField[],
        opts?: {
            empty?: boolean;
            onMetaChange?: (fid: string, diffMeta: Partial<IMutField>) => void;
            defaultConfig?: IDefaultConfig;
            defaultUIConfig?: IDefaultUIConfig;
            defaultTab?: 'data' | 'visualization';
        }
    ) => new VizSpecStore(meta, { ...opts, initialSegment: opts?.defaultTab === 'data' ? ISegmentKey.data : ISegmentKey.vis })
);

export const VisContext = React.createContext<VizSpecStore>(null!);

const noop = () => {};

interface VizStoreWrapperProps {
    keepAlive?: boolean | string;
    storeRef?: React.RefObject<VizSpecStore | null>;
    children?: React.ReactNode;
    meta: IMutField[];
    onMetaChange?: (fid: string, meta: Partial<IMutField>) => void;
    defaultConfig?: IDefaultConfig;
    defaultUIConfig?: IDefaultUIConfig;
    defaultTab?: 'data' | 'visualization';
    defaultRenderer?: 'vega-lite' | 'observable-plot' | 'native';
}

export const VizStoreWrapper = (props: VizStoreWrapperProps) => {
    const storeKey = props.keepAlive ? `${props.keepAlive}` : '';
    // UI defaults only apply to a new store; rerenders and keepAlive reuse preserve user state.
    const store = useMemo(() => {
        const defaultConfig = props.defaultRenderer
            ? {
                  ...props.defaultConfig,
                  layout: { renderer: props.defaultRenderer, ...(props.defaultConfig?.layout ?? {}) },
              }
            : props.defaultConfig;
        return getVizStore(storeKey, props.meta, {
            onMetaChange: props.onMetaChange,
            defaultConfig,
            defaultUIConfig: props.defaultUIConfig,
            defaultTab: props.defaultTab,
        });
    }, [storeKey]);

    // Keep this effect before metadata sync: first hydration reads the current
    // default config when rebuilding the untouched loading placeholder.
    useEffect(() => {
        const defaultConfig = props.defaultRenderer
            ? { ...props.defaultConfig, layout: { renderer: props.defaultRenderer, ...(props.defaultConfig?.layout ?? {}) } }
            : props.defaultConfig;
        store.setDefaultConfig(defaultConfig);
    }, [props.defaultConfig, props.defaultRenderer, store]);

    useEffect(() => {
        // Always sync once on mount so a keepAlive store cannot retain stale
        // loading metadata across an unmount/remount boundary.
        store.setMeta(props.meta);
    }, [props.meta, store]);

    useEffect(() => {
        store.setOnMetaChange(props.onMetaChange);
    }, [props.onMetaChange, store]);

    useEffect(() => {
        if (props.storeRef) {
            const ref = props.storeRef;
            ref.current = store;
            return () => {
                ref.current = null;
            };
        }
        return noop;
    }, [props.storeRef, store]);
    return <VisContext.Provider value={store}>{props.children}</VisContext.Provider>;
};

export function useVizStore() {
    return useContext(VisContext);
}

export const ComputationContext = createContext<IComputationFunction>(async () => []);

export function useCompututaion() {
    return useContext(ComputationContext);
}

export function withTimeout<T extends any[], U>(f: (...args: T) => Promise<U>, timeout: number) {
    return (...args: T) => computeWithin(timeout, () => f(...args), 'timeout');
}

export function withErrorReport<T extends any[], U>(f: (...args: T) => Promise<U>, onError: (err: string | Error) => void) {
    return (...args: T) =>
        f(...args).catch((err) => {
            // Whoever closed the dataset does not need its results any more.
            if (!(err instanceof DatasetClosedError)) onError(err);
            throw err;
        });
}
