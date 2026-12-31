import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
    GraphicWalker,
    type VizSpecStore,
    GraphicRenderer as CurrentRenderer,
    getComputation as currentComputation,
    type IGWHandler,
} from '@kanaries/graphic-walker';
import { GraphicRenderer as ReferenceRenderer, getComputation as referenceComputation } from './renderer-reference';
import { examples, recommendations, type Example } from './cases';

declare const __SEPARATE_VEGA_BUILD__: boolean;
const query = new URLSearchParams(location.search);
const useDefaults = __SEPARATE_VEGA_BUILD__ && query.has('default');
const hostDefaults = !__SEPARATE_VEGA_BUILD__ && query.has('host-default');
const replay = query.has('replay');
const engine = query.has('columnar') ? 'columnar' : 'auto';
function link(id: string, editor?: string) {
    const target = new URLSearchParams(query);
    target.set('id', id);
    if (editor) target.set('editor', editor);
    else target.delete('editor');
    return '?' + target;
}
const dark = query.has('dark');
const locale = query.get('lang') ?? 'en-US';
if (dark) document.documentElement.classList.add('dark');

function Side({ example, renderer }: { example: Example; renderer: 'native' | 'vega-lite' }) {
    const host = useRef<IGWHandler>(null);
    const label = useRef<HTMLOutputElement>(null);
    const log = useRef<HTMLPreElement>(null);
    const parent = useRef<HTMLElement>(null);
    const chart = structuredClone(example.chart);
    if (useDefaults || hostDefaults) delete chart.layout.renderer;
    else chart.layout.renderer = renderer;
    const fields = [...chart.encodings.dimensions, ...chart.encodings.measures];
    const GraphicRenderer = renderer === 'native' ? CurrentRenderer : ReferenceRenderer;
    const run = (renderer === 'native' ? currentComputation : referenceComputation)(example.data, { engine });
    const queries: unknown[] = [];
    useEffect(() => {
        let disposed = false;
        const start = performance.now();
        const check = async () => {
            if (disposed) return;
            if (!host.current) {
                label.current!.textContent = 'Missing host';
                return;
            }
            const state = host.current.renderStatus;
            label.current!.dataset.status = state;
            const shadow = parent.current!.querySelector('.mount')?.shadowRoot;
            const ready =
                chart.config.geoms[0] === 'table' ||
                shadow?.querySelector('[data-testid="chart-not-drawn"], .vega-embed canvas, .vega-embed svg, [data-testid="worksheet-scroll"]');
            if ((state !== 'idle' || !ready) && state !== 'error') {
                if (performance.now() - start >= 12000) {
                    label.current!.textContent = 'Timed out · ' + state;
                    log.current!.textContent = JSON.stringify({ state, notice: !!shadow?.querySelector('[data-testid="chart-not-drawn"]'), queries }, null, 2);
                    return;
                }
                setTimeout(check, 80);
                return;
            }
            try {
                const result = await host.current.exportChart('svg');
                if (disposed) return;
                const images = result.charts.filter((c) => c.data?.includes('<svg'));
                const svg = images.map((c) => c.data).join('\n');
                label.current!.textContent = [state, images.length + ' SVG', result.chartType].filter(Boolean).join(' · ');
                log.current!.textContent = JSON.stringify(queries, null, 2) + '\n' + svg;
            } catch (error) {
                if (!disposed) label.current!.textContent = String(error);
            }
        };
        const timer = setTimeout(check, 230);
        return () => {
            disposed = true;
            clearTimeout(timer);
        };
    }, []);
    const props = {
        ref: host,
        className: 'mount',
        containerStyle: { height: 400, overflow: 'auto' },
        chart: [chart],
        fields,
        appearance: dark ? ('dark' as const) : ('light' as const),
        i18nLang: locale,
        scales: example.scales,
        defaultRenderer: hostDefaults ? renderer : undefined,
    };
    function heading() {
        if (hostDefaults) return 'defaultRenderer = ' + renderer;
        if (useDefaults) return renderer === 'native' ? 'Current default' : 'External default';
        if (renderer === 'native') return 'Worksheet';
        return __SEPARATE_VEGA_BUILD__ ? 'Vega-Lite (external build)' : 'Vega-Lite';
    }
    return (
        <section ref={parent} data-renderer={renderer}>
            <header>
                <h2>{heading()}</h2>
                <output ref={label}>Loading…</output>
            </header>
            {replay ? (
                <GraphicRenderer {...props} data={example.data} />
            ) : (
                <GraphicRenderer
                    {...props}
                    computation={async (p) => {
                        const result = await run(p);
                        queries.push({ ...p, result });
                        return result;
                    }}
                />
            )}
            <details>
                <summary>{replay ? 'SVG from local data' : 'Queries and SVG'}</summary>
                <pre ref={log} />
            </details>
        </section>
    );
}

// Optional full editor for mark selection, data inspection and download tests.
// Keep it on the current build even if the comparison page uses an older Vega bundle.
function Editor({ example, renderer }: { example: Example; renderer: 'native' | 'vega-lite' }) {
    const store = useRef<VizSpecStore>(null);
    const host = useRef<IGWHandler>(null);
    const log = useRef<HTMLOutputElement>(null);
    const chart = structuredClone(example.chart);
    chart.layout.renderer = renderer;
    const fields = [...chart.encodings.dimensions, ...chart.encodings.measures];
    async function inspect() {
        if (!host.current || !store.current) return;
        const v = store.current;
        const formats = await Promise.all(
            (['svg', 'data-url'] as const).map(async (mode) => {
                const exported = await host.current!.exportChart(mode);
                return { mode, cols: exported.nCols, rows: exported.nRows, images: exported.charts.map((c) => c.data.slice(0, 22)) };
            })
        );
        log.current!.textContent = JSON.stringify({ selection: v.selectedMarkObject, spec: v.lastSpec.length, formats });
    }
    return (
        <>
            <a href={link(example.id)}>Compare</a>
            <button onClick={inspect}>Inspect selection and exports</button>
            <output ref={log} />
            <GraphicWalker
                className="mount"
                ref={host}
                storeRef={store}
                style={{ height: 'calc(100vh - 106px)', minHeight: 520 }}
                chart={[chart]}
                fields={fields}
                computation={currentComputation(example.data, { engine })}
                appearance={dark ? 'dark' : 'light'}
                i18nLang={locale}
                scales={example.scales}
            />
        </>
    );
}

function App({ list }: { list: Example[] }) {
    const [example, setExample] = useState(() => list.find((c) => c.id === query.get('id')) ?? list.find((c) => c.id === 'fold/color/agg') ?? list[0]);
    const { id, data } = example;
    const chart = structuredClone(example.chart);
    delete chart.layout.renderer;
    const editor = query.get('editor');
    if (editor === 'native' || editor === 'vega-lite') return <Editor example={example} renderer={editor} />;
    const channels = Object.entries(chart.encodings)
        .filter(([k, v]) => !['dimensions', 'measures'].includes(k) && v.length)
        .map(([k, fields]) => k + ' = ' + fields.map((f) => f.name).join(', '));
    return (
        <>
            <h1>Graphic Walker · Renderer parity</h1>
            <select
                aria-label="Case"
                value={id}
                onChange={(e) => {
                    query.set('id', e.target.value);
                    history.replaceState(null, '', '?' + query.toString());
                    setExample(list.find((c) => c.id === e.target.value)!);
                }}
            >
                {list.map((c) => (
                    <option key={c.id}>{c.id}</option>
                ))}
            </select>
            <p>{[chart.config.geoms[0], chart.config.defaultAggregated ? 'aggregated' : 'raw', ...channels].join('   /   ')}</p>
            <main key={id}>
                <Side example={example} renderer="vega-lite" />
                <Side example={example} renderer="native" />
            </main>
            <details>
                <summary>Input chart and rows</summary>
                <p>
                    {useDefaults || hostDefaults
                        ? 'Both sides omit layout.renderer.'
                        : 'The fixture is shared. The two sides set layout.renderer to vega-lite and native respectively.'}
                </p>
                <pre>{JSON.stringify({ chart, data, scales: example.scales }, (_, v) => (typeof v === 'function' ? String(v) : v), 2)}</pre>
            </details>
            <p>
                Try in the current editor · <a href={link(id, 'vega-lite')}>Vega-Lite</a> · <a href={link(id, 'native')}>Worksheet</a>
            </p>
        </>
    );
}
async function load(): Promise<Example[]> {
    if (replay) {
        const file = await fetch('./replay.json');
        if (!file.ok || !file.headers.get('content-type')?.includes('json')) throw new Error('Run the review input replay first.');
        return file.json();
    }
    if (query.has('demos')) {
        const file = await fetch('./demo-cases.json');
        if (!file.ok || !file.headers.get('content-type')?.includes('json'))
            throw new Error('Run node scripts/renderer-parity/run.mjs --demo-preview after building the local preview.');
        return file.json();
    }
    return query.has('auto') || query.get('id')?.startsWith('recommend/') ? recommendations() : examples();
}
const root = createRoot(document.getElementById('root')!);
load().then(
    (list) => root.render(<App list={list} />),
    (e) => root.render(<p>{String(e)}</p>)
);
