import { clipPolygon, type Box, type Point } from './clip';

interface Vertex { x: number; y: number; width: number }
const round = (x: number) => Math.round(x * 1e4) / 1e4;
const at = ([x, y]: Point) => round(x) + ',' + round(y);

/** Join the diameters perpendicular to each segment. Round caps overlap at bends,
 * so draw all segments as a single, consistently wound fill even with opacity. */
export function trailPath(points: Vertex[], clip?: Box): string {
    const path: string[] = [];
    for (let i = points.length === 1 ? 0 : 1; i < points.length; i++) {
        const a = points[Math.max(0, i - 1)], b = points[i];
        const r = a.width / 2, s = b.width / 2;
        if (!(r || s)) continue;
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        const edge = (p: Vertex, t: number): Point => [p.x + Math.sin(t) * p.width / 2, p.y - Math.cos(t) * p.width / 2];
        const left = Math.min(a.x - r, b.x - s), right = Math.max(a.x + r, b.x + s);
        const top = Math.min(a.y - r, b.y - s), bottom = Math.max(a.y + r, b.y + s);
        if (clip && (left < clip.x0 || right > clip.x1 || top < clip.y0 || bottom > clip.y1)) {
            if (right <= clip.x0 || left >= clip.x1 || bottom <= clip.y0 || top >= clip.y1) continue;
            // Only a segment crossing a pane edge needs flattened caps for polygon clipping.
            const cap = (p: Vertex, start: number) => {
                const steps = Math.min(96, Math.max(6, Math.ceil(Math.PI * Math.sqrt(p.width))));
                return Array.from({ length: steps + 1 }, (_, j) => edge(p, start + j * Math.PI / steps));
            };
            const visible = clipPolygon(clip, [...cap(b, angle), ...cap(a, angle + Math.PI)]);
            if (visible.length >= 3) path.push('M' + visible.map(at).join('L') + 'Z');
            continue;
        }
        const arc = (radius: number, end: Point) => radius ? 'A' + round(radius) + ',' + round(radius) + ' 0 0 1 ' + at(end) : '';
        const start = edge(a, angle);
        path.push('M' + at(start) + 'L' + at(edge(b, angle)) + arc(s, edge(b, angle + Math.PI)) +
            'L' + at(edge(a, angle + Math.PI)) + arc(r, start) + 'Z');
    }
    return path.join('');
}
