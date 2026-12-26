import type { IMutField, IRow } from '../interfaces';
import { guardDataKeys } from './dataPrep';
import { fingerprintRows, isLargeData, matchesFingerprint } from './largeRows';

const field = (fid: string, semanticType: IMutField['semanticType'] = 'nominal'): IMutField => ({ fid, semanticType, analyticType: 'dimension' });
const makeRows = (count: number): IRow[] => Array.from({ length: count }, (_, i) => ({ 'a.b': i, c: `${i}` }));

describe('guardDataKeys', () => {
    const fields = () => [field('a.b'), field('c')];

    test('gives fields and rows safe keys', () => {
        const { safeData, safeMetas } = guardDataKeys(makeRows(2), fields());
        expect(safeMetas.map(({ fid }) => fid)).toEqual(['gwc_0', 'gwc_1']);
        expect(safeData).toEqual([
            { gwc_0: 0, gwc_1: '0' },
            { gwc_0: 1, gwc_1: '1' },
        ]);
    });

    test('copies a large array once for the same mapping of keys', () => {
        const rows = makeRows(100_000);
        const first = guardDataKeys(rows, fields());
        const second = guardDataKeys(rows, [field('a.b', 'quantitative'), field('c')]);
        expect(second.safeData).toBe(first.safeData);
        expect(second.safeMetas[0].semanticType).toBe('quantitative');
        const swapped = guardDataKeys(rows, [field('c'), field('a.b')]);
        expect(swapped.safeData[1]).toEqual({ gwc_0: '1', gwc_1: 1 });
        expect(guardDataKeys(rows.slice(), fields()).safeData).not.toBe(first.safeData);
    });

    test('sees changes made in place', () => {
        const small = makeRows(100);
        guardDataKeys(small, fields());
        small[57].c = 'changed';
        expect(guardDataKeys(small, fields()).safeData[57].gwc_1).toBe('changed');
        const large = makeRows(100_000);
        guardDataKeys(large, fields());
        large.push({ 'a.b': -1, c: 'new' });
        expect(guardDataKeys(large, fields()).safeData).toHaveLength(100_001);
    });
});

describe('fingerprint of rows', () => {
    test('changes with the length, the order and the values of the first and last row', () => {
        const rows = makeRows(5000);
        const before = fingerprintRows(rows);
        expect(matchesFingerprint(rows, before)).toBe(true);
        expect(matchesFingerprint(rows.slice(1), before)).toBe(false);
        expect(matchesFingerprint(rows.slice().reverse(), before)).toBe(false);
        for (const index of [0, 4999]) {
            const { c } = rows[index];
            rows[index].c = NaN;
            expect(matchesFingerprint(rows, before)).toBe(false);
            expect(matchesFingerprint(rows, fingerprintRows(rows))).toBe(true);
            rows[index].c = c;
        }
        rows[0].extra = undefined;
        expect(matchesFingerprint(rows, before)).toBe(false);
    });

    test('works for no rows and one row', () => {
        expect(matchesFingerprint([], fingerprintRows([]))).toBe(true);
        expect(matchesFingerprint([{ a: 1 }], fingerprintRows([{ a: 1 }]))).toBe(false);
        expect(isLargeData([])).toBe(false);
    });
});
