import type { Box } from './clip';
import { leafRange, plotScrollTop, scaleSpan, scaleStart } from './layout';
import type { Zoom } from './model';
import type { Viewport } from './scene';
import type { AxisLeaf, WorksheetModel } from './types';
import { acceptsRange, warp } from './warp';

/** The continuous axes under a point of the window, each with how far along its range the point is, from 0 to 1. */
export interface AxesAt { x?: { leaf: AxisLeaf; t: number }; y?: { leaf: AxisLeaf; t: number } }

/**
 * What a pointer at window position (px, py) can zoom: the value axes of the pane it is over.
 * Nothing outside the body, and nothing in a pane without a value axis, such as a table of text.
 */
export function axesAt(model: WorksheetModel, body: Box, viewport: Viewport, px: number, py: number): AxesAt {
    if (px < body.x0 || px >= body.x1 || py < body.y0 || py >= body.y1) return {};
    const lx = px - model.frame.left + viewport.x, ly = py - model.frame.top + plotScrollTop(model, viewport.y, viewport.height);
    const c = model.columns.leaves[leafRange(model.columns, lx, lx + 1e-6)[0]];
    const r = model.rows.leaves[leafRange(model.rows, ly, ly + 1e-6)[0]];
    if (!c || !r || lx < c.offset || ly < r.offset) return {};
    const pane = model.paneIndex.get(JSON.stringify([model.rows.groups[r.group].id, model.columns.groups[c.group].id]));
    const column = pane?.xAxis ?? c;
    const row = pane?.yAxis ?? r;
    const found: AxesAt = {};
    if (column?.scale?.key && scaleSpan(column)) found.x = { leaf: column, t: (lx - column.offset - scaleStart(column)) / scaleSpan(column) };
    // The local coordinate on Y starts at the bottom of the slot.
    if (row?.scale?.key && scaleSpan(row)) found.y = { leaf: row, t: (row.offset + row.size - ly - scaleStart(row)) / scaleSpan(row) };
    return found;
}

// How far in and out an axis can go, as multiples of the range the data asks for.
const closest = 1e-4, widest = 20;

/** The range after zooming `from` by `factor` around the point at share `t` of it. Below 1 zooms in. */
export function zoomed(leaf: AxisLeaf, from: readonly [number, number], t: number, factor: number): [number, number] {
    // Wheel events share a pending zoom. If the axis has changed sign or type
    // since it was saved, start again from the range the model actually drew.
    const { type, domain, full } = leaf.scale!;
    if (!acceptsRange(from, domain, type)) from = domain;
    if (!scaleSpan(leaf)) return [from[0], from[1]];
    const { to, from: back } = warp(type, domain[0]);
    const low = to(from[0]), high = to(from[1]), [fullLow, fullHigh] = (full ?? domain).map(to);
    const span = high - low, whole = fullHigh - fullLow;
    // Clamp the fraction, preserving the direction of a descending axis.
    const next = whole * Math.min(widest, Math.max(closest, span / whole * factor));
    const at = low + span * t;
    return [back(at - next * t), back(at + next * (1 - t))];
}
/** The range after moving the axis by `pixels` on screen, in the direction its values grow. */
export function panned(leaf: AxisLeaf, from: readonly [number, number], pixels: number): [number, number] {
    const { type, domain } = leaf.scale!;
    if (!acceptsRange(from, domain, type)) from = domain;
    const span = scaleSpan(leaf);
    if (!span) return [from[0], from[1]];
    const { to, from: back } = warp(type, domain[0]);
    const low = to(from[0]), high = to(from[1]), shift = -pixels / span * (high - low);
    return [back(low + shift), back(high + shift)];
}
/** Remove the per-pane and shared overrides on a single shelf. */
export function withoutAxis(zoom: Zoom, axis: 'x' | 'y'): Zoom {
    const keys = Object.keys(zoom).filter(key => key.startsWith(axis + '|'));
    if (!keys.length) return zoom;
    const remaining = { ...zoom };
    for (const key of keys) delete remaining[key];
    return remaining;
}

/** `zoom` with the range of one axis replaced. Returning to the range the data asks for drops the entry. */
export function withRange(zoom: Zoom, leaf: AxisLeaf, range: [number, number]): Zoom {
    const { key, full } = leaf.scale!;
    const next = { ...zoom };
    if (full && Math.abs(range[0] - full[0]) < 1e-9 * Math.abs(full[1] - full[0]) && Math.abs(range[1] - full[1]) < 1e-9 * Math.abs(full[1] - full[0])) delete next[key!];
    else next[key!] = range;
    return next;
}
