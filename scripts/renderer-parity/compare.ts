import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { compile } from 'vega-lite';
import { View, parse, expressionFunction, logger, Warn } from 'vega';
import { format } from 'd3-format';
import { check } from './check';
import { verify, type Execution, type Trace } from './verify';
import { demos } from './demos';
import { examples, recommendations, type Example } from './cases';
import { getViewEncodingFields, getAllFields } from '../../packages/graphic-walker/src/store/storeStateLib';
import { getSort, getMeaAggKey } from '../../packages/graphic-walker/src/utils';
import { toWorkflow } from '../../packages/graphic-walker/src/utils/workflow';
import { fold2 } from '../../packages/graphic-walker/src/lib/op/fold';
import { toVegaSpec } from '../../packages/graphic-walker/src/lib/vega';
import { addMissingTooltipFormat, formatNumberOrNull, formatTimeOrNull } from '../../packages/graphic-walker/src/vis/spec/tooltip';
import { chartToWorksheet } from '../../packages/graphic-walker/src/renderer/native/adapter';
import { worksheetRenderer } from '../../packages/graphic-walker/src/renderer/native';
import { chartColorScale } from '../../packages/graphic-walker/src/renderer/native/colorScale';
import { chartFormats } from '../../packages/graphic-walker/src/renderer/native/formats';
import { local } from '../../packages/graphic-walker/src/renderer/native/testing';
import { routeChart } from '../../packages/graphic-walker/src/renderer/route';
import { composeWorkflow, splitWorkflow } from '../../packages/graphic-walker/src/renderer/native/having';
import { buildModel, buildScene, compileWorksheet, executePlan, withColorScale, resultTables, sceneToSVG, tableToCSV, resultKey } from '../../packages/worksheet-renderer/src';
import type { IRow } from '../../packages/graphic-walker/src/interfaces';

// Match the custom tooltip functions registered by src/vis/react-vega.tsx in the browser.
expressionFunction('formatNumberOrNull', function (this: any, v, s) {
    return formatNumberOrNull(v, s, this.context.dataflow.locale());
});
expressionFunction('formatTimeOrNull', function (this: any, v, s) {
    return formatTimeOrNull(v, s, this.context.dataflow.locale());
});
expressionFunction('formatBin', (datum: [number, number] | number | null | undefined, formatString?: string) => {
    if (datum === null || datum === undefined) return 'null';
    const formatter = formatString ? format(formatString) : (x) => x;
    // only append on the tooltip field
    if (!Array.isArray(datum)) {
        return formatter(datum);
    }
    const [min, max] = datum;
    const step = max - min;
    if (step === 0) {
        return `[${formatter(min)},${formatter(max)}]`;
    }
    const beaStep = Math.max(-Math.round(Math.log10(step)) + 2, 0);
    return `[${formatter(Number(min.toFixed(beaStep)))},${formatter(Number(max.toFixed(beaStep)))}]`;
});

type Evidence = {
    state: 'drawn' | 'blank' | 'notice' | 'error' | 'no-marks';
    mark?: string;
    reason?: string;
    notes?: string[];
    rows?: IRow[];
    items?: number;
    sample?: any[];
    csv?: string[];
    tooltips?: string[];
    domains?: any;
    workflows?: unknown[];
};
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const sample = (obj: any) => {
    const { x, y, width, height, size, fill, stroke, strokeWidth, opacity, shape = obj.symbol, startAngle, endAngle, outerRadius, text, tooltip, path } = obj;
    return { x, y, width, height, size, fill, stroke, strokeWidth, opacity, shape, startAngle, endAngle, outerRadius, text, tooltip, path };
};

type RenderInput = Example & { queryRows: (workflow: Execution['workflow'], limit?: number) => Promise<IRow[]> };
async function classic({ chart, queryRows, scales }: RenderInput): Promise<Evidence> {
    const { encodings: e, config: c, layout: l } = chart;
    const route = routeChart({ ...chart, layout: { ...l, renderer: 'vega-lite' } }, worksheetRenderer);
    if (route.to !== 'classic') return { state: 'notice', reason: JSON.stringify(route) };
    const fields = getAllFields(e);
    const viewFields = getViewEncodingFields(e, c.geoms[0]);
    const dims = viewFields.filter((f) => f.analyticType === 'dimension');
    const measures = viewFields.filter((f) => f.analyticType === 'measure');
    const limit = c.limit > 0 ? c.limit : undefined;
    const workflow = toWorkflow(e.filters, fields, dims, measures, c.defaultAggregated, getSort(e), c.folds, limit, c.timezoneDisplayOffset);
    // The row engine returns whole objects for raw views. Compare the columns actually requested.
    const viewStep = workflow.find((step) => step.type === 'view');
    const query = viewStep?.type === 'view' ? viewStep.query[0] : undefined;
    const source = await queryRows(workflow, limit);
    const projected = query?.op === 'raw' ? source.map((row) => Object.fromEntries(query.fields.map((k) => [k, row[k]]))) : source;
    const rows = fold2(projected, c.defaultAggregated, fields, measures, dims, c.folds);
    const config = {
        ...Object.fromEntries(Object.entries(l.format).filter(([, v]) => v)),
        scale: { zero: l.zeroScale },
        customFormatTypes: true,
        resolve: l.resolve,
    };
    const specs = toVegaSpec({
        columns: e.columns,
        rows: e.rows,
        color: e.color[0],
        size: e.size[0],
        opacity: e.opacity[0],
        shape: e.shape[0],
        details: e.details,
        text: e.text[0],
        radius: e.radius[0],
        theta: e.theta[0],
        interactiveScale: l.interactiveScale,
        dataSource: structuredClone(rows),
        layoutMode: l.size.mode,
        width: l.size.width - 48,
        height: l.size.height - 48,
        defaultAggregated: c.defaultAggregated,
        geomType: c.geoms[0],
        stack: l.stack,
        scales: { ...scales, ...l.scale },
        mediaTheme: 'light',
        vegaConfig: config,
        displayOffset: c.timezoneDisplayOffset,
    });
    const notes: string[] = [],
        errors: string[] = [];
    const log = logger(Warn);
    log.warn = (...args) => {
        notes.push(args.join(' '));
        return log;
    };
    log.error = (...args) => {
        errors.push(args.join(' '));
        return log;
    };
    const marks: any[] = [];
    const domains: Record<string, unknown> = {};
    for (const spec of specs) {
        const compiled = compile(addMissingTooltipFormat(spec, config), { logger: log, config });
        const view = new View(parse(compiled.spec), { renderer: 'none', logger: log });
        try {
            await view.runAsync();
            await view.toSVG();
            // Only data marks count. Ignore the axes, legends, titles and plotting surface.
            function visit(node: any) {
                if (node.role === 'mark' && node.marktype !== 'group') marks.push(...node.items.filter((i: any) => i.defined !== false && i.opacity !== 0));
                else node.items?.forEach(visit);
            }
            visit((view.scenegraph() as any).root);
            for (const { name } of compiled.spec.scales ?? []) domains[name] = view.scale(name).domain();
        } finally {
            view.finalize();
        }
    }
    if (errors.length) throw new Error(errors.join(' '));
    return {
        state: marks.length ? 'drawn' : 'no-marks',
        mark: specs[0]?.mark?.type,
        items: marks.length,
        sample: marks.slice(0, 12).map(sample),
        notes: [...new Set(notes)],
        rows,
        domains,
        workflows: [workflow],
    };
}

async function native({ chart, queryRows, scales }: RenderInput): Promise<Evidence> {
    const { encodings: e, config: c, layout: l } = chart;
    const { spec, notes, viewDimensions, viewMeasures } = chartToWorksheet(chart);
    const route = routeChart(chart, worksheetRenderer);
    if (route.to === 'blank') return { state: 'blank', notes };
    if (!spec || route.to !== 'native')
        return { state: 'notice', reason: route.to === 'notice' && 'reason' in route.notice ? route.notice.reason : route.to, notes };
    const plan = compileWorksheet({ ...spec, ...(l.size.mode === 'auto' ? { stretch: 'both' } : { fit: 'both' }) });
    const around = splitWorkflow(
        toWorkflow(e.filters, getAllFields(e), viewDimensions, viewMeasures, c.defaultAggregated, 'none', c.folds, undefined, c.timezoneDisplayOffset)
    );
    const workflows: unknown[] = [];
    const results = await executePlan(plan, async (payload) => {
        const workflow = composeWorkflow(around, c.defaultAggregated, payload);
        workflows.push(workflow);
        return queryRows(workflow, payload.limit);
    });
    const target = l.size.mode === 'fixed' ? l.size : { width: 540, height: 360 };
    const colored = withColorScale(plan, results, chartColorScale(chart, spec, scales?.color, 'light'));
    const model = buildModel(colored, results, target, chartFormats(l.format, 'en-US').formats);
    const scene = buildScene(model, { x: 0, y: 0, width: model.width, height: model.height });
    await sceneToSVG(scene);
    const body = scene.items.filter((i) => i.layer === 'body' && !i.under && i.opacity !== 0);
    const marks = body.filter((i) => i.selection && (i.kind !== 'text' || i.text));
    const paths = body.filter((i) => i.path && !i.selection);
    // Exclude ranking-only queries. Normalize the worksheet's internal aliases for a multiset comparison.
    const rows = [...new Set(plan.bindings.map((b) => b.taskId))].flatMap((id) => {
        const task = plan.tasks.find((t) => t.id === id)!;
        return results
            .get(id)!
            .map((row) =>
                Object.fromEntries([
                    ...task.groupBy.map((k) => [k, row[k]]),
                    ...task.measures.map((f) => [getMeaAggKey(f.field, f.aggregate), row[resultKey(f)]]),
                ])
            );
    });
    return {
        state: marks.length || paths.length ? 'drawn' : 'no-marks',
        mark: spec.mark,
        items: marks.length,
        sample: [...paths, ...marks].slice(0, 12).map(sample),
        notes,
        rows,
        workflows,
        tooltips: marks.slice(0, 12).map((i) => i.tooltip ?? ''),
        csv: resultTables(plan, results).map(tableToCSV),
        domains: model.panes.slice(0, 8).map((p) => ({ x: p.xDomain, y: p.yDomain })),
    };
}

const attempt = async (fn: typeof classic, fixture: Example, requests?: Execution[]): Promise<Evidence> => {
    try {
        const data = structuredClone(fixture.data);
        const queryRows: RenderInput['queryRows'] = async (workflow, limit) => {
            const result = await local(data, workflow, limit);
            requests?.push(structuredClone({ workflow, limit, result }));
            return result;
        };
        return await fn({ ...fixture, data, chart: structuredClone(fixture.chart), queryRows });
    } catch (error) {
        return { state: 'error', reason: message(error) };
    }
};
const canonical = (rows: IRow[]) => JSON.stringify(rows.map((r) => JSON.stringify(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)))).sort());

export type Pair = { id: string; bucket: string; sameRows?: boolean; vega: Evidence; native: Evidence };
export async function run(args: string[]) {
    const hosts = args[0] === '--verify-host' ? args.slice(1) : undefined;
    if (hosts) {
        if (!hosts.length || hosts.some((h) => !/^(?:(?:default|columnar|legacy)-)?(?:chrome|firefox|webkit)$/.test(h)))
            throw new Error('Pass a scan name such as chrome after --verify-host');
        args = [];
    }
    const strict = args.includes('--check');
    if (strict && args.length > 1) throw new Error('Run --check alone to test all required cases.');
    if (strict) args = [];
    const previewDemos = args.includes('--demo-preview');
    const demo = args.includes('--demos') || previewDemos;
    const auto = args.includes('--auto-viz');
    if (demo && auto) throw new Error('Choose one fixture suite');
    args = args.filter((arg) => arg !== '--demos' && arg !== '--demo-preview' && arg !== '--auto-viz');
    const inputs = args.includes('--inputs');
    const output = resolve('output/renderer-parity');
    args = args.filter((arg) => arg !== '--inputs');
    if (inputs && !args.length) {
        if (demo || auto) throw new Error('Specify which optional examples to save');
        const review = JSON.parse(await readFile(resolve(output, 'review.json'), 'utf8'));
        args = [...review.visible, ...review.failedWithSVG];
        if (!args.length) return;
    }
    const fixtures = (demo ? demos() : auto ? recommendations() : examples()).filter((c) => !args.length || args.includes(c.id));
    if (args.some((id) => !fixtures.find((c) => c.id === id))) throw new Error('Unknown case ID');
    if (inputs) {
        const dir = resolve(output, 'inputs');
        await mkdir(dir, { recursive: true });
        for (const { id, chart, data, scales } of fixtures) {
            // Pass this object to GraphicRenderer. Omit its renderer property to test defaults.
            const props = { chart: [chart], fields: [...chart.encodings.dimensions, ...chart.encodings.measures], data, scales };
            const payload = JSON.stringify(props, (_key, value) => (typeof value === 'function' ? String(value) : value), 2);
            await writeFile(resolve(dir, id.replaceAll('/', '-') + '.json'), payload + '\n');
        }
        console.log(fixtures.length, 'fixture files written to', dir);
        return;
    }
    // Opt-in only. The preview must be built before adding the named public samples.
    if (previewDemos) {
        if (args.length) throw new Error('Build the complete demo preview without case IDs');
        await writeFile(resolve('node_modules/.cache/renderer-parity/demo-cases.json'), JSON.stringify(fixtures));
    }
    await mkdir(output, { recursive: true });
    const summary: Record<string, number> = {};
    const results: Pair[] = [];
    const traces: Trace[] = [];
    for (const fixture of fixtures) {
        const trace: Trace | undefined = hosts ? { id: fixture.id, vega: [], worksheet: [] } : undefined;
        const v = await attempt(classic, fixture, trace?.vega),
            n = await attempt(native, fixture, trace?.worksheet);
        if (trace && v.state !== 'error') traces.push(trace);
        const sameRows = v.rows && n.rows ? canonical(v.rows) === canonical(n.rows) : undefined;
        const bucket =
            v.state !== 'drawn'
                ? 'baseline-' + v.state
                : n.state !== 'drawn'
                  ? 'native-' + n.state
                  : !sameRows
                    ? 'query-difference'
                    : v.mark !== n.mark
                      ? 'mark-difference'
                      : n.notes?.length
                        ? 'native-note'
                        : 'other-pair';
        summary[bucket] = (summary[bucket] ?? 0) + 1;
        results.push({ id: fixture.id, bucket, sameRows, vega: v, native: n });
        if (args.length || demo) console.log(fixture.id, bucket, v.state, v.reason ?? v.items, n.state, n.reason ?? n.items);
    }
    if (hosts) return verify(output, traces, hosts);
    const path = resolve(output, args.length ? 'selected.json' : demo ? 'demos.json' : auto ? 'auto-viz.json' : 'results.json');
    const acceptance = demo || auto || args.length ? undefined : check(results);
    if (strict && acceptance?.failures.length) {
        console.error('Unmet conditions', acceptance.failures.length, 'of', acceptance.total, acceptance.failures);
        process.exitCode = 1;
    }
    await writeFile(path, JSON.stringify({ summary, acceptance, results }, null, 2) + '\n');
    console.log(path, results.length, summary);
    if (!results.some((r) => r.vega.state === 'drawn' || r.native.state === 'drawn')) throw new Error('Neither renderer produced any data marks');
}
