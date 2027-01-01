import { parse, View, type Spec } from 'vega';
import { clipRect, inside, intersectsSector, type Box } from './clip';
import { defaultFont, metrics, textWidth } from './layout';
import { layers, type Layer, type Primitive, type Scene } from './scene';

// The order things are painted in within a layer. 'surface' and 'rule' hold the rects and lines marked
// `under`, so the paper and the grid stay below the marks whatever kind those are.
const slots = ['surface', 'rule', 'rect', 'shape', 'path', 'symbol', 'text'] as const;
type Slot = typeof slots[number] | 'label' | 'series';
type Target = 'svg' | 'canvas' | 'export';
export const dataName = (layer: Layer, slot: Slot) => `${layer}_${slot}`;
const slotOf = (item: Primitive): Slot => item.under && item.kind === 'rect' ? 'surface' : item.under && item.kind === 'path' ? 'rule' : item.kind;
function visible(box: Box, item: Primitive) {
    const { x, y, sector } = item;
    if (box.x0 >= box.x1 || box.y0 >= box.y1) return false;
    // A transparent vertex can still belong to a painted stroke.
    if (item.aria !== undefined) return item.aria && inside(box, x, y);
    if (item.opacity === 0) return false;
    if (item.kind === 'text') {
        // Vega anchors a text mark on the alphabetic baseline. A long list
        // value can scroll almost its entire width past the left edge.
        const size = item.fontSize ?? metrics.fontSize;
        const width = textWidth(item.text ?? '', size, item.fontWeight, item.font ?? defaultFont);
        const left = item.align === 'center' ? x - width / 2 : item.align === 'right' ? x - width : x;
        return clipRect(box, left, y + (item.dy ?? 0) - size, width, size * 1.2);
    }
    if (item.kind === 'rect') return clipRect(box, x, y, item.width!, item.height!);
    if (sector) return intersectsSector(box, x, y, sector.inner, sector.outer, sector.start, sector.end);
    // An area or trail has an invisible hit target at each vertex. A painted
    // symbol extends past its centre by half Vega's square root of size.
    if (item.kind !== 'symbol' || (item.fill === 'transparent' && !item.stroke)) return inside(box, x, y);
    const radius = Math.sqrt(item.size ?? 64) / 2, stroke = item.stroke ? (item.strokeWidth ?? 1) / 2 : 0;
    if (!item.symbol || item.symbol === 'circle') {
        return intersectsSector(box, x, y, item.fill === 'transparent' ? Math.max(0, radius - stroke) : 0, radius + stroke);
    }
    const dx = Math.max(box.x0 - x, x - box.x1, 0), dy = Math.max(box.y0 - y, y - box.y1, 0);
    const hollow = item.fill === 'transparent';
    const farX = Math.max(x - box.x0, box.x1 - x), farY = Math.max(y - box.y0, box.y1 - y);
    if (item.symbol === 'diamond') return dx + dy < radius + Math.SQRT2 * stroke && (!hollow || farX + farY > radius - Math.SQRT2 * stroke);
    if (item.symbol === 'cross') return Math.max(dx, dy) < radius + stroke && Math.min(dx, dy) < radius / 2.5 + stroke
        && (!hollow || Math.max(farX, farY) > radius - stroke || Math.min(farX, farY) > radius / 2.5 - stroke);
    if (item.symbol.startsWith('triangle-')) {
        const h = Math.sqrt(3) * radius / 2;
        const vertical = item.symbol === 'triangle-up' || item.symbol === 'triangle-down';
        const a = vertical ? box.y0 - y : box.x0 - x, b = vertical ? box.y1 - y : box.x1 - x;
        const flip = item.symbol === 'triangle-down' || item.symbol === 'triangle-right';
        // In the upright triangle, the base is at h and the two sides
        // follow y = sqrt(3) |x| - h. Stroke expands those edges normally.
        const [top, bottom] = flip ? [-b, -a] : [a, b];
        return Math.max(top, Math.sqrt(3) * (vertical ? dx : dy) - h - 2 * stroke) < Math.min(bottom, h + stroke)
            && (!hollow || bottom > h - stroke || top < Math.sqrt(3) * (vertical ? farX : farY) - h + 2 * stroke);
    }
    return Math.max(dx, dy) < radius + stroke && (!hollow || Math.max(farX, farY) > radius - stroke);
}

export function sceneData(scene: Scene, target: Target = 'svg'): Map<string, Primitive[]> {
    const data = new Map<string, Primitive[]>(layers.flatMap(layer => slots.map(slot => [dataName(layer, slot), []] as [string, Primitive[]])));
    // Vega switches pointer handling per mark, not per datum. In the viewport
    // let labels pass through to the mark under them. Keep a single text run
    // for exports so mixed labels and titles retain their original paint order.
    const labels: Primitive[] | undefined = target === 'export' ? undefined : [];
    if (labels) data.set(dataName('body', 'label'), labels);
    // Only line strokes should receive clicks. Rules and outlines stay passive,
    // and symbols above the strokes keep their individual point selections.
    const series: Primitive[] | undefined = target === 'export' ? undefined : [];
    if (series) data.set(dataName('body', 'series'), series);
    let previous: Primitive['selection'];
    for (const item of scene.items) {
        if (series && item.seriesSelection) {
            series.push({ ...item, selection: item.seriesSelection });
            continue;
        }
        const slot = labels && item.layer === 'body' && item.kind === 'text' && !item.selection && !item.tooltip
            ? labels : data.get(dataName(item.layer, slotOf(item)))!;
        // A line retains offscreen vertices, and the parts of a box share one
        // selection object. Describe each visible observation once in live SVG.
        if (target === 'svg' && item.selection) {
            if (item.selection === previous || !visible(scene.body, item)) {
                slot.push({ ...item, aria: false });
                continue;
            }
            previous = item.selection;
        }
        slot.push(item);
    }
    return data;
}

// Vega only paints positioned primitives. One group per scene layer keeps the paint order
// across mark types. One View paints the visible window in either canvas or SVG.
export function vegaSpec(scene: Scene, target: Target = 'svg'): Spec {
    const data = sceneData(scene, target);
    const textSlots = (layer: Layer): Slot[] => data.has(dataName(layer, 'label')) ? ['label', 'text'] : ['text'];
    const pathSlots = (layer: Layer): Slot[] => data.has(dataName(layer, 'series')) ? ['path', 'series'] : ['path'];
    const decoration = target === 'svg' ? { aria: false } : {};
    const pointer = { signal: "datum.selection ? 'pointer' : 'default'" };
    const accessibility = (layer: Layer) => target === 'svg' && layer === 'body' ? {
        aria: { signal: 'datum.aria !== false' },
        description: { signal: 'datum.selection && datum.tooltip ? datum.tooltip : null' },
    } : {};
    return {
        $schema: 'https://vega.github.io/schema/vega/v5.json',
        width: scene.width, height: scene.height, padding: 0, autosize: 'none', background: scene.background,
        data: [...data].map(([name, values]) => ({ name, values })),
        marks: layers.map(layer => ({
            type: 'group' as const,
            encode: { update: { x: { value: 0 }, y: { value: 0 } } },
            marks: [
                { type: 'rect' as const, ...decoration, from: { data: dataName(layer, 'surface') }, encode: { update: {
                    x: { field: 'x' }, y: { field: 'y' }, width: { field: 'width' }, height: { field: 'height' }, fill: { field: 'fill' },
                } } },
                { type: 'path' as const, ...decoration, from: { data: dataName(layer, 'rule') }, interactive: false, encode: { update: {
                    x: { field: 'x' }, y: { field: 'y' }, path: { field: 'path' }, stroke: { field: 'stroke' }, strokeWidth: { signal: 'datum.strokeWidth || 1' }, strokeDash: { field: 'dash' },
                } } },
                { type: 'rect' as const, ...(layer !== 'body' && decoration), from: { data: dataName(layer, 'rect') }, encode: { update: {
                    ...accessibility(layer),
                    x: { field: 'x' }, y: { field: 'y' }, width: { field: 'width' }, height: { field: 'height' },
                    fill: { field: 'fill' }, stroke: { field: 'stroke' }, opacity: { field: 'opacity' }, cursor: pointer, zindex: { field: 'zindex' },
                    cornerRadiusTopLeft: { signal: 'datum.radius ? datum.radius[0] : 0' }, cornerRadiusTopRight: { signal: 'datum.radius ? datum.radius[1] : 0' },
                    cornerRadiusBottomRight: { signal: 'datum.radius ? datum.radius[2] : 0' }, cornerRadiusBottomLeft: { signal: 'datum.radius ? datum.radius[3] : 0' },
                } } },
                { type: 'path' as const, ...(layer !== 'body' && decoration), from: { data: dataName(layer, 'shape') }, encode: { update: {
                    ...accessibility(layer),
                    x: { field: 'x' }, y: { field: 'y' }, path: { field: 'path' }, fill: { field: 'fill' }, stroke: { field: 'stroke' }, strokeWidth: { field: 'strokeWidth' },
                    opacity: { field: 'opacity' }, cursor: pointer,
                } } },
                ...pathSlots(layer).map(slot => ({
                    type: 'path' as const, ...decoration, from: { data: dataName(layer, slot) }, interactive: slot === 'series',
                    encode: { update: {
                        x: { field: 'x' }, y: { field: 'y' }, path: { field: 'path' }, stroke: { field: 'stroke' }, strokeWidth: { signal: 'datum.strokeWidth || 1.8' }, strokeDash: { field: 'dash' }, opacity: { field: 'opacity' },
                        ...(slot === 'series' && { cursor: pointer }),
                    } },
                })),
                { type: 'symbol' as const, ...(layer !== 'body' && decoration), from: { data: dataName(layer, 'symbol') }, encode: { update: {
                    ...accessibility(layer),
                    x: { field: 'x' }, y: { field: 'y' }, size: { field: 'size' }, shape: { signal: "datum.symbol || 'circle'" }, fill: { field: 'fill' }, stroke: { field: 'stroke' }, strokeWidth: { field: 'strokeWidth' },
                    opacity: { field: 'opacity' }, cursor: pointer,
                } } },
                ...textSlots(layer).map(slot => ({
                    type: 'text' as const, from: { data: dataName(layer, slot) }, ...(slot === 'label' && { interactive: false }),
                    encode: { update: {
                        ...accessibility(layer),
                        x: { field: 'x' }, y: { field: 'y' }, dy: { field: 'dy' }, text: { field: 'text' }, fill: { field: 'fill' }, align: { field: 'align' },
                        angle: { field: 'angle' }, fontSize: { field: 'fontSize' }, fontWeight: { field: 'fontWeight' },
                        font: { signal: "datum.font || 'system-ui, sans-serif'" }, opacity: { field: 'opacity' }, cursor: pointer,
                    } },
                })),
            ],
        })),
    };
}

/**
 * The scene as a PNG data URL, `scale` device pixels per CSS pixel. Needs a canvas, so it
 * works in a browser and not in plain Node.
 */
export async function sceneToPNG(scene: Scene, scale = 2): Promise<string> {
    const view = new View(parse(vegaSpec(scene, 'export')), { renderer: 'none' });
    try { await view.runAsync(); return (await view.toCanvas(scale)).toDataURL('image/png'); }
    finally { view.finalize(); }
}

export async function sceneToSVG(scene: Scene): Promise<string> {
    const view = new View(parse(vegaSpec(scene, 'export')), { renderer: 'none' });
    try { await view.runAsync(); return await view.toSVG(); }
    finally { view.finalize(); }
}

/** A standalone Vega chart. Selection payloads may contain source columns the chart never displays. */
export function exportVegaSpec(scene: Scene): Spec {
    return vegaSpec({ ...scene, items: scene.items.map(({ selection, seriesSelection, tooltip, sector, aria, ...paint }) => paint) }, 'export');
}
