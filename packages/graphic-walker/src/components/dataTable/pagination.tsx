import React, { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/16/solid';
import { cn } from '../../utils';

type IPageItem = {
    index: number;
    disabled?: boolean;
    type: 'page' | 'placeholder';
};
interface PaginationProps {
    children?: React.ReactNode;
    total: number;
    pageIndex: number;
    pageSize?: number;
    defaultPageSize?: number;
    onPrev?: () => void;
    onNext?: () => void;
    onPageChange?: (index: number) => void;
    onPageSizeChange?: (size: number) => void;
    extendPageNumber?: number;
}

export function getShowIndices(total: number, pageIndex: number, pageSize: number, extendPageNumber: number) {
    const totalPage = Math.ceil(total / (pageSize || 1));
    const pages = [
        {
            index: 0,
            disabled: false,
            type: 'page',
        },
        ...(new Array(1 + extendPageNumber * 2).fill(0).map((p, i) => ({
            index: pageIndex - (extendPageNumber - i),
            disabled: false,
            type: 'page',
        })) as IPageItem[]),
        {
            index: totalPage - 1,
            disabled: false,
            type: 'page',
        },
    ].filter((p) => p.index >= 0 && p.index < totalPage) as IPageItem[];

    const pagesUnique: IPageItem[] = [];
    const indexSet: Set<number> = new Set();
    for (let p of pages) {
        if (!indexSet.has(p.index)) {
            pagesUnique.push(p);
            indexSet.add(p.index);
        }
    }
    const pageResult: IPageItem[] = pagesUnique.reduce<IPageItem[]>((acc, p) => {
        if (acc.length === 0) {
            return [p];
        }
        const last = acc[acc.length - 1];
        if (p.index === last.index + 1) {
            return [...acc, p];
        }
        return [...acc, { index: -1, type: 'placeholder' }, p];
    }, []);
    return pageResult;
}

export default function Pagination(props: PaginationProps) {
    const { total, pageIndex, onPageChange, pageSize = 100, defaultPageSize = pageSize, onPageSizeChange, extendPageNumber = 1, onPrev, onNext } = props;
    const { t } = useTranslation();
    const showIndices = useMemo(() => getShowIndices(total, pageIndex, pageSize, extendPageNumber), [total, pageIndex, pageSize, extendPageNumber]);
    const pageSizes = useMemo(
        () =>
            Array.from(new Set([10, 25, 50, 100, defaultPageSize, pageSize]))
                .filter((size) => Number.isSafeInteger(size) && size > 0)
                .sort((a, b) => a - b),
        [defaultPageSize, pageSize]
    );
    const pageCount = Math.ceil(total / (pageSize || 1));
    const [pageDraft, setPageDraft] = useState('');
    const pageErrorId = useId();
    const pageNumber = Number(pageDraft);
    const validPage = /^\d+$/.test(pageDraft.trim()) && Number.isSafeInteger(pageNumber) && pageNumber >= 1 && pageNumber <= pageCount;
    const invalidPage = pageDraft !== '' && !validPage;
    useEffect(() => {
        setPageDraft('');
    }, [pageIndex, pageSize, pageCount]);

    function jumpToPage() {
        if (validPage && onPageChange) {
            onPageChange(pageNumber - 1);
            setPageDraft('');
        }
    }

    if (showIndices.length === 0) {
        return null;
    }

    const buttonClassName =
        'inline-flex h-7 min-w-[28px] items-center justify-center rounded-md px-1.5 text-[13px] tabular-nums text-foreground/80 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30';
    const fieldClassName =
        'h-7 rounded-md border border-input bg-background px-1.5 text-[13px] tabular-nums text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

    return (
        <nav aria-label={t('data_table.pagination')} className="flex min-h-[3rem] flex-wrap items-center gap-x-4 gap-y-2 py-2">
            {props.children}
            {onPageSizeChange && (
                <label className="flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
                    {t('data_table.rows_per_page')}
                    <select className={fieldClassName} value={pageSize} onChange={(event) => onPageSizeChange(Number(event.target.value))}>
                        {pageSizes.map((size) => (
                            <option key={size} value={size}>
                                {size}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            <div className="flex max-w-full flex-wrap items-center gap-0.5">
                <button
                    type="button"
                    className={buttonClassName}
                    aria-label={t('actions.prev')}
                    title={t('actions.prev')}
                    disabled={pageIndex <= 0 || !(onPrev || onPageChange)}
                    onClick={onPrev ?? (() => onPageChange?.(pageIndex - 1))}
                >
                    <ChevronLeftIcon className="h-4 w-4" />
                </button>
                {showIndices.map((x, i) => {
                    if (x.type === 'placeholder') {
                        return (
                            <span key={`gap-${i}`} aria-hidden className="w-6 text-center text-muted-foreground">
                                …
                            </span>
                        );
                    }
                    const active = x.index === pageIndex;
                    return (
                        <button
                            key={x.index}
                            type="button"
                            aria-current={active ? 'page' : undefined}
                            className={cn(
                                buttonClassName,
                                active && 'bg-primary font-semibold text-primary-foreground hover:bg-primary hover:text-primary-foreground'
                            )}
                            onClick={() => onPageChange?.(x.index)}
                        >
                            {x.index + 1}
                        </button>
                    );
                })}
                <button
                    type="button"
                    className={buttonClassName}
                    aria-label={t('actions.next')}
                    title={t('actions.next')}
                    disabled={pageIndex >= pageCount - 1 || !(onNext || onPageChange)}
                    onClick={onNext ?? (() => onPageChange?.(pageIndex + 1))}
                >
                    <ChevronRightIcon className="h-4 w-4" />
                </button>
            </div>
            {pageCount > 1 && onPageChange && (
                <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-1">
                        <label className="flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
                            {t('data_table.go_to_page')}
                            <input
                                type="text"
                                inputMode="numeric"
                                size={Math.max(3, String(pageCount).length)}
                                className={cn(fieldClassName, 'text-center placeholder:text-muted-foreground', invalidPage && 'border-destructive')}
                                aria-invalid={invalidPage || undefined}
                                aria-describedby={invalidPage ? pageErrorId : undefined}
                                placeholder={String(pageIndex + 1)}
                                value={pageDraft}
                                onChange={(event) => setPageDraft(event.target.value)}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                                        event.preventDefault();
                                        jumpToPage();
                                    }
                                }}
                            />
                        </label>
                        <button type="button" className={cn(buttonClassName, 'border border-input')} disabled={!validPage} onClick={jumpToPage}>
                            {t('data_table.go')}
                        </button>
                    </div>
                    {invalidPage && (
                        <span id={pageErrorId} role="status" className="text-xs text-destructive">
                            {t('data_table.page_range_error', { max: pageCount })}
                        </span>
                    )}
                </div>
            )}
        </nav>
    );
}
