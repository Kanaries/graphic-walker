import type { IPaintDimension, IPaintMapV2 } from '../interfaces';
import { calcIndexesByDimensions, calcIndexesInPaintMap, calcPaintMapV2, compressBitMap } from './paint';

const quantitative = (fid: string): IPaintDimension => ({ fid, domain: { type: 'quantitative', value: [-10, 10], width: 2 } });
const nominal = (fid: string, value: any[]): IPaintDimension => ({ fid, domain: { type: 'nominal', value, width: value.length } });

beforeAll(() => {
    // the browser API that turns the compressed map into text
    (globalThis as any).FileReader ??= class {
        result = '';
        onload = () => {};
        async readAsDataURL(blob: Blob) {
            this.result = `data:application/octet-stream;base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;
            this.onload();
        }
    };
});

describe('missing coordinates in a paint map', () => {
    test('have no index', () => {
        const indexOf = calcIndexesByDimensions([quantitative('y'), quantitative('x')]);
        expect(indexOf({ x: 5, y: 5 })).toBe(3);
        expect(indexOf({ x: 0, y: null })).toBeNaN();
        expect(indexOf({ y: 0 })).toBeNaN();
        expect(calcIndexesInPaintMap([5, null as any], [5, 5], [-10, 10], [-10, 10], 2)).toEqual([3, NaN]);
    });

    test('keep the index of the category that stands for them', () => {
        expect(calcIndexesByDimensions([nominal('c', ['a', null])])({ c: null })).toBe(1);
        expect(calcIndexesByDimensions([nominal('c', ['a', 'b'])])({ c: null })).toBeNaN();
    });

    test('are unpainted', async () => {
        const paintMap: IPaintMapV2 = {
            dict: { 1: { name: 'unpainted', color: '' }, 2: { name: 'painted', color: '' } },
            usedColor: [1, 2],
            facets: [{ dimensions: [quantitative('y'), quantitative('x')], map: await compressBitMap(new Uint8Array([2, 2, 2, 2])), usedColor: [2] }],
        };
        const rows = [
            { x: 1, y: 1 },
            { x: null, y: 1 },
            { x: 1, y: null },
        ];
        expect(await calcPaintMapV2(rows, paintMap)).toEqual(['painted', 'unpainted', 'unpainted']);
    });
});
