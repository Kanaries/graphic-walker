import { timeInput, timeValue } from '@kanaries/worksheet-renderer';
import { parsedOffsetDate } from '../../lib/op/offset';
import { formatDate } from '../../utils';

/** Keep invalid source text visible in cells and profiles, including days Date would roll into the next month. */
export function formatTableDate(value: unknown, displayOffset?: number, fieldOffset?: number) {
    const input = timeInput(value);
    if (value == null || input === '') return '';
    if (input === null || !Number.isFinite(timeValue(input))) return String(value);

    const date = parsedOffsetDate(displayOffset, fieldOffset)(input);
    // Applying an offset can cross the boundary of the Date range.
    return Number.isFinite(date.getTime()) ? formatDate(date) : String(value);
}
