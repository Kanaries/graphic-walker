import { useEffect, useRef, useState, type RefObject } from 'react';
import { DotsHorizontalIcon } from '@radix-ui/react-icons';
import { useTranslation } from 'react-i18next';
import { WorksheetExportError, type WorksheetHandle, type WorksheetSpec } from '@kanaries/worksheet-renderer';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../../components/ui/dropdown-menu';
import { download } from '../../utils/save';

type Renderer = 'canvas' | 'svg';
type Panel = { kind: 'source' | 'compiled' | 'editor'; json: string } | { kind: 'error'; message: string };

const labels = {
    trigger: 'Click to view actions',
    svg: 'Save as SVG',
    png: 'Save as PNG',
    source: 'View Source',
    compiled: 'View Compiled Vega',
    editor: 'Open in Vega Editor',
    confirm: 'Opening Vega Editor sends this chart, including its plotted values and labels, to vega.github.io.',
    send: 'Send chart and open',
    cancel: 'Cancel',
    error: 'Chart action failed',
    pending: 'Wait for the worksheet query to finish.',
    pngSize: 'The worksheet is too large for an image. Filter it first, or export SVG.',
    vectorSize: 'Full export is too large. Filter the worksheet first.',
    closed: 'The connection to Vega Editor closed before the chart was received.',
    timeout: 'Vega Editor did not respond. Check your connection and try again.',
    unavailable: 'Could not open Vega Editor. Check that pop-ups are allowed and try again.',
};

// Vega Editor acknowledges the spec once its listener is ready. Stop on acknowledgement,
// timeout, a closed tab or an unmounted chart. Only the confirmation button starts a transfer.
function openEditor(spec: string, renderer: Renderer, failed: (reason?: 'unavailable' | 'timeout' | 'closed') => void) {
    const url = new URL('https://vega.github.io/editor/');
    const editor = window.open(url.href, '_blank');
    if (!editor) {
        failed();
        return;
    }
    const stop = () => {
        window.clearInterval(timer);
        window.removeEventListener('message', acknowledge);
    };
    const acknowledge = (event: MessageEvent) => {
        if (event.source === editor && event.origin === url.origin) stop();
    };
    let attempts = 0;
    const timer = window.setInterval(() => {
        if (editor.closed) {
            stop();
            failed('closed');
            return;
        }
        if (attempts++ >= 40) {
            stop();
            failed('timeout');
            return;
        }
        try {
            editor.postMessage({ mode: 'vega', config: {}, renderer, spec }, url.origin);
        } catch {
            stop();
            failed();
        }
    }, 250);
    window.addEventListener('message', acknowledge);
    return stop;
}

export function WorksheetActions({ sheet, spec, renderer }: { sheet: RefObject<WorksheetHandle | null>; spec: WorksheetSpec; renderer: Renderer }) {
    const { t } = useTranslation('translation', { keyPrefix: 'chart_actions' });
    const label = (key: keyof typeof labels) => t(key, { defaultValue: labels[key] });
    const [panel, setPanel] = useState<Panel>();
    const cancel = useRef<(() => void) | undefined>(undefined);
    const trigger = useRef<HTMLButtonElement>(null);
    useEffect(() => () => cancel.current?.(), []);

    const run = async (action: 'svg' | 'png' | 'source' | 'compiled' | 'editor') => {
        const current = sheet.current;
        if (!current) return;
        try {
            if (action === 'svg') {
                download(await current.exportSVG(), 'visualization.svg', 'image/svg+xml');
            } else if (action === 'png') {
                const anchor = document.createElement('a');
                anchor.href = await current.exportPNG();
                anchor.download = 'visualization.png';
                anchor.click();
            } else {
                const source = action === 'source' ? spec : current.exportVega();
                setPanel({ kind: action, json: JSON.stringify(source, null, action === 'editor' ? undefined : 2) });
            }
        } catch (error) {
            setPanel({ kind: 'error', message: error instanceof WorksheetExportError ? label(error.code) : error instanceof Error ? error.message : String(error) });
        }
    };
    const send = () => {
        if (panel?.kind !== 'editor') return;
        setPanel(undefined);
        cancel.current?.();
        const failed = (reason: 'unavailable' | 'timeout' | 'closed' = 'unavailable') => setPanel({ kind: 'error', message: label(reason) });
        try {
            cancel.current = openEditor(panel.json, renderer, failed);
        } catch {
            failed();
        }
    };

    return (
        <>
            <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                    <Button ref={trigger} type="button" variant="outline" size="toolbar" className="absolute right-1 top-2 rounded-full"
                        aria-label={label('trigger')} title={label('trigger')}>
                        <DotsHorizontalIcon aria-hidden />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => void run('svg')}>{label('svg')}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void run('png')}>{label('png')}</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => void run('source')}>{label('source')}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void run('compiled')}>{label('compiled')}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void run('editor')}>{label('editor')}</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            {panel && (
                <Dialog open onOpenChange={open => { if (!open) setPanel(undefined); }}>
                    <DialogContent className={panel.kind === 'editor' || panel.kind === 'error' ? 'max-w-md' : undefined}
                        onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }}>
                        <DialogTitle>{label(panel.kind)}</DialogTitle>
                        {panel.kind === 'editor' ? (
                            <>
                                <DialogDescription className="my-4">{label('confirm')}</DialogDescription>
                                <div className="flex justify-end gap-2">
                                    <Button type="button" variant="outline" onClick={() => setPanel(undefined)}>{label('cancel')}</Button>
                                    <Button type="button" onClick={send}>{label('send')}</Button>
                                </div>
                            </>
                        ) : panel.kind === 'error' ? (
                            <DialogDescription role="alert">{panel.message}</DialogDescription>
                        ) : (
                            <pre tabIndex={0} className="mt-4 max-h-[65vh] overflow-auto whitespace-pre text-xs">{panel.json}</pre>
                        )}
                    </DialogContent>
                </Dialog>
            )}
        </>
    );
}
