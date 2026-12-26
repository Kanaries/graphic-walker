/** A sales table that can be made to any length. Every value follows from the number of the row. */
export interface ISale {
    Id: string;
    Region: string;
    City: string;
    Day: string;
    Units: number;
    Price: number;
}

export const REGIONS = ['North', 'South', 'East', 'West'];
/** Text that is easily broken at the border between two pieces of a file: characters of several bytes, quotes, commas and line breaks. */
const CITIES = ['München', '東京', 'São "Sampa" Paulo', 'Paris, France', 'New\nYork', '🏝️ Malé', 'Łódź'];

export function saleOf(row: number): ISale {
    return {
        Id: `sale-${String(row).padStart(8, '0')}`,
        Region: REGIONS[row % REGIONS.length],
        City: CITIES[row % CITIES.length],
        Day: new Date(Date.UTC(2020, 0, 1 + (row % 1000))).toISOString().slice(0, 10),
        Units: (row * 7919) % 101,
        Price: ((row * 104729) % 100_000) / 100,
    };
}

export const COLUMNS = Object.keys(saleOf(0)) as (keyof ISale)[];

const quoted = (value: string | number) => (/[",\n]/.test(String(value)) ? `"${String(value).replace(/"/g, '""')}"` : String(value));

export function salesCsv(rowCount: number): string {
    const lines = Array.from({ length: rowCount }, (_, row) => Object.values(saleOf(row)).map(quoted).join(','));
    return [COLUMNS.join(','), ...lines, ''].join('\n');
}

/** Total units per region, computed without any of the code under test. */
export function unitsByRegion(rowCount: number): Record<string, number> {
    const totals: Record<string, number> = Object.fromEntries(REGIONS.map((region) => [region, 0]));
    for (let row = 0; row < rowCount; row++) totals[saleOf(row).Region] += saleOf(row).Units;
    return totals;
}
