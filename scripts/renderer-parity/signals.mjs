// Both engines can export an SVG containing only axes or guides. The legacy mark check
// helps prioritize manual review. It cannot rule out zero-area or overlapping paths.
export function noImage(record) {
    return !!record && record.vega.primitives > 0 && / · 0 SVG/.test(record.worksheet.state);
}
