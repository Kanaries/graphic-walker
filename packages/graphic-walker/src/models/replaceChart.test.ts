jest.mock('nanoid', () => ({ nanoid: () => 'mock-id' }));

import { exportFullRaw, fromSnapshot, importFull, Methods, newChart, performers, redo, resolveChart, undo } from './visSpecHistory';

const FIELDS = [{ fid: 'cat', semanticType: 'nominal', analyticType: 'dimension' }] as const;

const chartA = () => newChart([...FIELDS], 'Chart-A', 'vis-1');
const chartB = () => ({ ...newChart([...FIELDS], 'Chart-B', 'vis-1'), name: 'Chart-B' });

describe('Methods.replaceChart (undoable whole-chart replacement)', () => {
    test('apply → undo → redo roundtrip restores the replacement', () => {
        const applied = performers.replaceChart(fromSnapshot(chartA()), chartB());
        expect(applied.now.name).toBe('Chart-B');
        expect(applied.cursor).toBeLessThanOrEqual(applied.timeline.length);

        const undone = undo(applied);
        expect(undone.now.name).toBe('Chart-A');
        // redo must be able to reach the replacement again
        expect(undone.cursor).toBeLessThan(undone.timeline.length);
        expect(redo(undone).now.name).toBe('Chart-B');
    });

    test('apply → further edit → undo returns to the replacement, not the pre-apply chart', () => {
        const applied = performers.replaceChart(fromSnapshot(chartA()), chartB());
        const edited = performers.setName(applied, 'renamed-by-user');
        expect(edited.now.name).toBe('renamed-by-user');

        const undone = undo(edited);
        expect(undone.now.name).toBe('Chart-B');
        expect(undo(undone).now.name).toBe('Chart-A');
    });

    test('exported history preserves the replacement', () => {
        const applied = performers.replaceChart(fromSnapshot(chartA()), chartB());
        const restored = importFull(exportFullRaw(applied));
        expect(restored.now.name).toBe('Chart-B');
    });

    test('a replacement with no renderer retains the active choice through replay and undo', () => {
        const { renderer, ...layout } = chartA().layout;
        const raw = JSON.stringify({
            base: { ...chartA(), layout },
            timeline: [
                [Methods.replaceChart, { ...chartB(), layout }],
                [Methods.replaceChart, chartA()],
            ],
        });
        const restored = importFull(raw, { renderer: 'vega-lite' });
        expect(restored.now.layout.renderer).toBe('native');
        const previous = undo(restored);
        expect(previous.now.layout.renderer).toBe('vega-lite');
        const replay = performers.replaceChart(fromSnapshot(previous.now), { ...chartA(), layout });
        expect(resolveChart(exportFullRaw(replay)).layout.renderer).toBe('vega-lite');
        expect(redo(previous).now.layout.renderer).toBe('native');
    });

    test('replacement responses without a renderer inherit the current choice on application and replay', () => {
        const { renderer, ...layout } = chartB().layout;
        const base = { ...chartA(), layout: { ...layout, renderer: 'vega-lite' as const } };
        const applied = performers.replaceWithNLPQuery(fromSnapshot(base), 'change it', JSON.stringify({ ...chartB(), layout }));
        expect(applied.now.layout.renderer).toBe('vega-lite');
        expect(importFull(exportFullRaw(applied)).now.layout.renderer).toBe('vega-lite');
        const explicit = performers.replaceWithNLPQuery(applied, 'explicit', JSON.stringify(chartB()));
        expect(explicit.now.layout.renderer).toBe('native');
    });

    test('replay keeps the original visId', () => {
        const applied = performers.replaceChart(fromSnapshot(chartA()), { ...chartB(), visId: 'other-vis' });
        expect(applied.now.visId).toBe('vis-1');
    });
});
