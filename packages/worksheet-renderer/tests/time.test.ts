import { test } from 'node:test';
import assert from 'node:assert/strict';
import { angleDomain } from '../src/angle';
import { compileWorksheet } from '../src/compiler';
import { fieldTime, timeScale, timeValue } from '../src/time';
import { field, nest, type Row, type WorksheetSpec } from '../src/types';
import { fields, fullScene, model, near } from './helpers';

const utc = (iso: string) => Date.parse(iso);
const day = 86_400_000;
const instances: WorksheetSpec['instances'] = {
    ...fields(['region', 'segment'], { sum: ['value', 'sum'] }),
    date: { id: 'date', field: 'date', label: 'Date', display: 'continuous', scale: 'time' },
};
const base = { kind: 'worksheet' as const, specVersion: 2 as const, instances };

test('time ticks fall on calendar boundaries and name the year where it changes', () => {
    const months = timeScale(utc('2024-02-10'), utc('2025-11-20'), 400, 62);
    assert.deepEqual(months.domain, [utc('2024-02-10'), utc('2025-11-20')]);
    assert.deepEqual(months.ticks, ['2024-04-01', '2024-07-01', '2024-10-01', '2025-01-01', '2025-04-01', '2025-07-01', '2025-10-01'].map(utc));
    assert.deepEqual(months.labels, ['Apr 2024', 'Jul', 'Oct', '2025', 'Apr', 'Jul', 'Oct']);
    const days = timeScale(utc('2024-03-01T08:00:00Z'), utc('2024-03-09T20:00:00Z'), 400, 62);
    assert.deepEqual(days.labels, ['Mar 2', 'Mar 4', 'Mar 6', 'Mar 8']);
    assert.ok(days.ticks.every(t => t % day === 0));
    const weeks = timeScale(utc('2024-03-01'), utc('2024-04-10'), 400, 62);
    assert.ok(weeks.ticks.every(t => new Date(t).getUTCDay() === 1), 'weeks start on Monday');
    const hours = timeScale(utc('2024-03-01T22:00:00Z'), utc('2024-03-02T09:00:00Z'), 400, 62);
    assert.deepEqual(hours.labels, ['Mar 2', '03:00', '06:00', '09:00']);
    const years = timeScale(utc('1991-06-01'), utc('2024-06-01'), 300, 62);
    assert.deepEqual(years.labels, ['2000', '2010', '2020']);
    assert.equal(timeScale(utc('2024-03-01'), utc('2024-03-01'), 200, 62).domain[1] - utc('2024-03-01'), day / 2);
});
test('dates given as ISO strings, Date objects or milliseconds land on the same positions', async () => {
    const isoDates = ['2024-01-01', '2024-01-02', '2024-01-10'];
    const spec: WorksheetSpec = { ...base, rows: field('sum'), columns: field('date'), mark: 'line' };
    const xs = async (convert: (iso: string) => unknown) => {
        const m = await model(spec, isoDates.map((iso, i) => ({ date: convert(iso), value: i + 1 })));
        assert.deepEqual(m.columns.leaves[0].scale!.domain, [utc('2024-01-01'), utc('2024-01-10')], 'a date axis does not start at zero');
        return fullScene(m).items.filter(p => p.selection).map(p => p.x).sort((a, b) => a - b);
    };
    const fromStrings = await xs(iso => iso);
    assert.ok(near((fromStrings[2] - fromStrings[1]) / (fromStrings[1] - fromStrings[0]), 8, .05), 'spacing follows elapsed time');
    assert.deepEqual(await xs(iso => new Date(iso)), fromStrings);
    assert.deepEqual(await xs(iso => utc(iso)), fromStrings);
    assert.ok(Number.isNaN(timeValue('not a date')) && Number.isNaN(timeValue(null)));
    await assert.rejects(model(spec, [{ date: 'soon', value: 1 }]), /not a date: soon/);
});
test('integer epochs share the numeric offset while calendar strings keep their own offsets', () => {
    const field = { ...instances.date, timeOffset: { epoch: -8 * 3600000, date: 120000, dateTime: 3600000 } };
    for (const ms of [utc('2024-01-01'), utc('1901-01-01'), 123456789, -123456789, 0]) {
        const text = (ms < 0 ? '-' : '+') + String(Math.abs(ms)).padStart(9, '0');
        for (const raw of [BigInt(ms), text, ' ' + text + ' ']) {
            assert.equal(timeValue(raw), ms);
            assert.equal(fieldTime(field, raw), fieldTime(field, ms));
            assert.equal(fieldTime({ ...field, timeOffset: 'local' }, raw), fieldTime({ ...field, timeOffset: 'local' }, ms));
        }
    }
    for (const date of ['2024', '2024-02', '2024-02-29']) assert.equal(fieldTime(field, date), Date.parse(date) + 120000);
    for (const date of ['2024-02-29T16:30:00', '2024-02-29T23:30:00+08:00']) assert.equal(fieldTime(field, date), Date.parse(date) + 3600000);
    for (const date of ['+010000', '-000001-01-01', '20240131', '2024/01/31']) assert.equal(timeValue(date), Date.parse(date));
});

test('a host can shift explicitly zoned dates separately from local date-time text', () => {
    const offset = { epoch: -8 * 3600000, date: 120000, dateTime: 3600000, zoned: -8 * 3600000 };
    const instant = Date.UTC(2024, 1, 29, 22, 15);
    for (const text of ['2024-03-01T00:15:00+02:00', '2024-02-29T18:45:00-0330', '2024-02-29T22:15:00Z', '2024-03-01T04:00+0545']) {
        assert.equal(timeValue(text, offset), timeValue(instant, offset));
        assert.equal(timeValue(text, { ...offset, zoned: 0 }), instant);
    }
    assert.equal(timeValue('2024-02-29', offset), Date.UTC(2024, 1, 29) + offset.date);
    const local = '2024-02-29T20:15:00';
    assert.equal(timeValue(local, offset), Date.parse(local) + offset.dateTime);
    assert.equal(timeValue(local, { ...offset, adjustLocalDateTime: true }), Date.UTC(2024, 1, 29, 20, 15) + offset.dateTime);
    assert.ok(Number.isNaN(timeValue('2024-02-31T00:00:00+02:00', offset)));
});

test('fixed source wall clocks do not acquire the host spring-forward gap', () => {
    const savedZone = process.env.TZ;
    const offset = { epoch: 0, date: 300 * 60000, dateTime: 300 * 60000, zoned: 0, adjustLocalDateTime: true };
    try {
        for (const zone of ['UTC', 'America/Los_Angeles', 'Europe/Berlin']) {
            process.env.TZ = zone;
            for (const [gap, next, expected] of [
                ['2024-03-10T02:30:00', '2024-03-10T03:30:00', Date.UTC(2024, 2, 10, 7, 30)],
                ['2024-03-31T02:30:00', '2024-03-31T03:30:00', Date.UTC(2024, 2, 31, 7, 30)],
            ] as const) {
                assert.equal(timeValue(gap, offset), expected, zone + ' ' + gap);
                assert.equal(timeValue(next, offset), expected + 3600000, zone + ' ' + next);
                assert.equal(timeValue(gap + '-05:00', offset), expected);
                assert.equal(timeValue(gap.replace('T', ' '), offset), expected);
                assert.equal(timeValue(' ' + gap.replace('T', ' ') + ' ', offset), expected);
                assert.equal(timeValue(gap.replace('T', ' ') + ' ', offset), expected);
            }
            assert.equal(timeValue('2024-03-10', offset), Date.UTC(2024, 2, 10, 5));
            assert.equal(timeValue(Date.UTC(2024, 2, 10, 7, 30), offset), Date.UTC(2024, 2, 10, 7, 30));
            assert.ok(Number.isNaN(timeValue('2024-02-31T02:30:00', offset)));
        }
    } finally {
        if (savedZone === undefined) delete process.env.TZ;
        else process.env.TZ = savedZone;
    }
});

test('dates outside the calendar range stay invalid before and after a timezone shift', () => {
    const last = BigInt('8640000000000000');
    for (const sign of [1, -1]) {
        const end = BigInt(sign) * last;
        for (const instant of [end, end - BigInt(sign)]) {
            assert.equal(timeValue(instant), Number(instant));
            assert.equal(timeValue(String(instant)), Number(instant));
        }
        const beyond = end + BigInt(sign);
        for (const invalid of [beyond, String(beyond), BigInt('9007199254740993'), '1'.repeat(400)]) assert.ok(Number.isNaN(timeValue(invalid)));
        assert.ok(Number.isNaN(fieldTime({ ...instances.date, timeOffset: sign }, String(end))));
    }
    for (const bad of ['', '  ', null, '2024-02-30', '2024-04-31T23:00:00Z', '1704067200000ms', '1e12', '1704067200000.5']) {
        assert.ok(Number.isNaN(timeValue(bad)), String(bad));
    }
});

test('equal instants on a continuous axis keep distinct typed group and selection keys', async () => {
    const start = utc('2024-01-01');
    const values = [start, BigInt(start), String(start), BigInt(start + day)];
    const m = await model({ ...base, columns: field('date'), rows: field('sum'), mark: 'point' }, values.map((date, i) => ({ date, value: i + 1 })));
    assert.deepEqual(m.columns.leaves[0].scale!.domain, [start, start + day]);
    const marks = fullScene(m).items.filter(p => p.selection);
    assert.equal(marks.length, values.length);
    assert.equal(new Set(marks.map(p => p.selection!.id)).size, values.length);
    assert.equal(new Set(marks.slice(0, 3).map(p => p.x)).size, 1);
    assert.deepEqual(marks.map(p => p.selection!.predicates.find(q => q.field === 'date')!.value), values);
    assert.ok(!m.warnings);
});

test('a time axis is labelled with dates on the table edge and in tooltips', async () => {
    const rows: Row[] = [];
    for (const region of ['E', 'W']) for (let month = 0; month < 12; month++) rows.push({ region, date: new Date(Date.UTC(2024, month, 1)).toISOString(), value: month });
    const m = await model({ ...base, rows: nest(field('region'), field('sum')), columns: field('date'), mark: 'line', pane: { width: 420 } }, rows);
    const scene = fullScene(m);
    const ticks = scene.items.filter(p => p.layer === 'xAxis' && p.kind === 'text' && p.fontWeight !== 600).map(p => p.text);
    assert.deepEqual(ticks, ['2024', 'Mar', 'May', 'Jul', 'Sep', 'Nov']);
    assert.equal(scene.items.filter(p => p.kind === 'path').length, 2);
    assert.ok(scene.items.find(p => p.selection)!.tooltip!.includes('Date: Jan 1, 2024'));
});
test('bars along a date axis keep one width, stack per date and are not cut at the ends', async () => {
    const rows: Row[] = [];
    for (const region of ['E', 'W']) for (let month = 0; month < 6; month++) for (const segment of ['a', 'b']) {
        if (region === 'W' && month % 2) continue;
        rows.push({ region, segment, date: new Date(Date.UTC(2024, month, 1)).toISOString(), value: 10 + month });
    }
    const spec: WorksheetSpec = { ...base, rows: nest(field('region'), field('sum')), columns: field('date'), mark: 'bar', color: 'segment', pane: { width: 360 } };
    const m = await model(spec, rows);
    const leaf = m.columns.leaves[0];
    assert.equal(leaf.scale!.step, 29 * day, 'February is the shortest gap');
    assert.deepEqual(leaf.scale!.domain, [utc('2024-01-01') - 14.5 * day, utc('2024-06-01') + 14.5 * day]);
    const bars = fullScene(m).items.filter(p => p.selection);
    assert.equal(bars.length, 18);
    assert.ok(bars.every(b => near(b.width!, bars[0].width!, 1e-6)), 'W has half the dates but the same bar width');
    const bodyLeft = m.frame.left, bodyRight = m.frame.left + m.columns.size;
    assert.ok(bars.every(b => b.x >= bodyLeft && b.x + b.width! <= bodyRight));
    const january = bars.filter(b => b.selection!.values.region === 'E' && b.selection!.values.date.startsWith('2024-01')).sort((a, b) => b.y - a.y);
    assert.ok(near(january[0].x, january[1].x) && near(january[1].y + january[1].height!, january[0].y), 'segments stack at one date');
    const march = bars.find(b => b.selection!.values.region === 'E' && b.selection!.values.date.startsWith('2024-03'))!;
    assert.ok(march.x > january[0].x + january[0].width!, 'neighbouring dates do not touch');
});
test('bar axes support categorical cells, dates with measures and dual aggregates', () => {
    const two = { ...base, instances: { ...instances, ...fields([], { mean: ['value', 'mean'] }) } };
    assert.doesNotThrow(() => compileWorksheet({ ...two, rows: field('sum'), columns: field('mean'), mark: 'bar' }));
    assert.doesNotThrow(() => compileWorksheet({ ...base, rows: field('region'), columns: field('segment'), mark: 'bar' }));
    assert.doesNotThrow(() => compileWorksheet({ ...base, rows: field('sum'), columns: field('date'), mark: 'bar' }));
});

test('members of a discrete time field are named after their period, in the zone the offset selects', async () => {
    const { formatPeriod, memberLabel } = await import('../src/time');
    const t = Date.UTC(2024, 6, 15, 13, 5, 9);
    assert.deepEqual((['year', 'quarter', 'month', 'day', 'hour', 'second'] as const).map(unit => formatPeriod(t, unit)),
        ['2024', '2024 Q3', '2024-07', '2024-07-15', '2024-07-15 13:05', '2024-07-15 13:05:09']);
    // 30 December 2024 is a Monday and already belongs to the first ISO week of 2025.
    assert.deepEqual([formatPeriod(Date.UTC(2024, 11, 30), 'iso_week'), formatPeriod(Date.UTC(2024, 11, 30), 'iso_year'), formatPeriod(Date.UTC(2021, 0, 3), 'iso_week')], ['2025 W01', '2025', '2020 W53']);
    // The start of 2024 in a zone eight hours behind UTC, as a host in that zone stores it.
    const year = { id: 'y', field: 'y', label: 'Year', display: 'discrete' as const, scale: 'time' as const, timeUnit: 'year' as const, timeOffset: -8 * 3600_000 };
    assert.equal(memberLabel(year, Date.UTC(2024, 0, 1, 8)), '2024');
    assert.equal(memberLabel({ ...year, timeOffset: undefined }, Date.UTC(2023, 11, 31, 23)), '2023');
    assert.equal(memberLabel(year, null), '(null)');
    const rows = [{ y: Date.UTC(2025, 0, 1, 8), value: 2 }, { y: Date.UTC(2024, 0, 1, 8), value: 1 }];
    const instances = { y: year, sum: { id: 'sum', field: 'value', label: 'SUM', display: 'continuous' as const, aggregate: 'sum' as const } };
    const m = await model({ kind: 'worksheet', specVersion: 2, instances, rows: field('y'), columns: field('sum'), mark: 'bar' }, rows);
    const scene = fullScene(m);
    assert.deepEqual(scene.items.filter(p => p.layer === 'rowHeader' && p.tooltip?.startsWith('Year')).map(p => p.text), ['2024', '2025']);
    assert.deepEqual(scene.items.filter(p => p.selection).sort((a, b) => a.y - b.y).map(p => p.tooltip), ['Year: 2024\nSUM: 1', 'Year: 2025\nSUM: 2']);
});

test('a date axis that passes the start of 1970 draws no zero line there', async () => {
    const rows: Row[] = [{ date: '1969-01-01', value: 3 }, { date: '1970-01-01', value: 5 }, { date: '1971-01-01', value: 4 }];
    const m = await model({ ...base, rows: field('sum'), columns: field('date'), mark: 'line' }, rows);
    assert.ok(m.columns.leaves[0].scale!.ticks.includes(0), 'the axis has a tick at the start of 1970');
    const scene = fullScene(m);
    const { lightTheme } = await import('../src/color');
    // The value axis starts at zero and keeps its zero line; it is the only one.
    const zero = scene.items.filter(p => p.kind === 'rect' && p.fill === lightTheme.zero);
    assert.ok(zero.length === 1 && zero[0].height === 1, `zero lines: ${JSON.stringify(zero.map(p => [p.width, p.height]))}`);
});

test('calendar ticks sample whole periods, including Sunday and ISO weeks across New Year', () => {
    const mon = utc('2020-12-28');
    const iso = timeScale(mon, utc('2021-02-01'), 620, 62, undefined, 'iso_week');
    assert.deepEqual(iso.labels, ['2020 W53', '2021 W01', '2021 W02', '2021 W03', '2021 W04', '2021 W05']);
    assert.ok(iso.ticks.every(t => new Date(t).getUTCDay() === 1));
    const sun = timeScale(utc('2023-12-31'), utc('2024-01-07'), 500, 62, undefined, 'week');
    assert.deepEqual(sun.labels, ['2023 W53', '2024 W01']);
    assert.ok(sun.ticks.every(t => new Date(t).getUTCDay() === 0));
    assert.deepEqual(timeScale(mon, mon, 500, 62, undefined, 'iso_week').labels, ['2020 W53']);
    assert.deepEqual(timeScale(utc('2023-10-01'), utc('2024-04-01'), 500, 62, undefined, 'quarter').labels, ['2023 Q4', '2024 Q1', '2024 Q2']);
    assert.deepEqual(timeScale(utc('2024-01-01'), utc('2024-12-30'), 500, 62, undefined, 'iso_year').labels, ['2024', '2025']);
    assert.deepEqual(timeScale(utc('2024-12-30'), utc('2024-01-01'), 500, 62, undefined, 'iso_year').labels, ['2025', '2024']);
    const many = timeScale(utc('2000-01-01'), utc('2025-01-01'), 600, 60, undefined, 'second');
    assert.equal(many.ticks.length, 10);
    assert.equal(new Set(many.labels).size, 10);
});

test('drilled weeks keep the same label on axes, headers, color and tooltips in both display zones', async () => {
    for (const timeOffset of [-7 * 3600000, 8 * 3600000]) {
        const date = { ...instances.date, timeOffset, timeUnit: 'iso_week' as const };
        const members = { ...instances, date, key: { ...date, id: 'key', display: 'discrete' as const } };
        const rows = [utc('2020-12-28'), utc('2021-01-04')].map((t, i) => ({ date: t - timeOffset, value: i + 1 }));
        const line = await model({ ...base, instances: members, rows: field('sum'), columns: field('date'), mark: 'line', color: 'key' }, rows);
        const labels = ['2020 W53', '2021 W01'];
        assert.deepEqual(line.columns.leaves[0].scale?.labels, labels);
        assert.deepEqual(line.legends[0].entries.map(e => e.label), labels);
        const bars = await model({ ...base, instances: members, rows: field('key'), columns: field('sum'), mark: 'bar' }, rows);
        assert.deepEqual(fullScene(bars).items.filter(p => p.layer === 'rowHeader' && p.tooltip?.startsWith('Date')).map(p => p.text), labels);
        for (const sheet of [line, bars]) {
            const marks = fullScene(sheet).items.filter(p => p.selection);
            for (const label of labels) assert.ok(marks.some(p => p.tooltip?.includes('Date: ' + label)));
        }
    }
});

test('ISO year angle spans from actual Monday timestamps abut across both 52 and 53 week years', () => {
    const date = { ...instances.date, timeUnit: 'iso_year' as const };
    const rows = ['2019-12-30', '2021-01-04', '2022-01-03'].map(iso => ({ date: utc(iso) }));
    const domain = angleDomain(date);
    for (const row of rows) domain.add(row);
    assert.deepEqual(rows.map(domain.resolve()), [
        { start: 0, end: 53 / 157 },
        { start: 53 / 157, end: 105 / 157 },
        { start: 105 / 157, end: 1 },
    ]);
});

for (const horizontal of [false, true]) {
    test(`drilled date bars cover the calendar period and retain stack labels, horizontal = ${horizontal}`, async () => {
        for (const [timeUnit, months] of [['month', 1], ['quarter', 3], ['year', 12]] as const) {
            const rows = [0, 1, 3].flatMap(i => ['a', 'b'].map(segment => ({ date: Date.UTC(2024, i * months, 1), segment, value: 10 })));
            const date = { ...instances.date, timeUnit };
            const spec: WorksheetSpec = { ...base, instances: { ...instances, date }, mark: 'bar', color: 'segment', text: 'sum',
                rows: field(horizontal ? 'date' : 'sum'), columns: field(horizontal ? 'sum' : 'date'), pane: { width: 360, height: 360 } };
            const m = await model(spec, rows);
            const scene = fullScene(m);
            const bars = scene.items.filter(p => p.selection && p.kind === 'rect');
            assert.equal(bars.length, 6);
            assert.deepEqual(horizontal ? m.panes[0].yDomain : m.panes[0].xDomain, [rows[0].date, Date.UTC(2024, 4 * months, 1)]);
            assert.ok(bars.every(p => (horizontal ? p.height! : p.width!) > 60));
            assert.equal(scene.items.filter(p => p.layer === 'body' && p.kind === 'text' && p.text === '10').length, 6);
            const spans = [0, 2, 4].map(i => {
                const p = bars.find(p => p.selection!.values.date === rows[i].date)!;
                return horizontal ? [-p.y - p.height!, p.height!] : [p.x, p.width!];
            });
            assert.ok(near(spans[1][0] - spans[0][0], spans[0][1] + 1, 1e-6));
            assert.ok(spans[2][0] - spans[1][0] > spans[1][1] + 60);
        }
    });
}

for (const horizontal of [true, false]) {
    test(`date stack labels keep their space and drilled categorical cells use real periods, horizontal = ${horizontal}`, async () => {
        const rows = [0, 1, 3].flatMap(i => ['a', 'b'].map(segment => ({ date: Date.UTC(2024, i, 1), segment, value: 10 })));
        const bars: WorksheetSpec = { ...base, mark: 'bar', color: 'segment', text: 'sum', pane: { width: 380, height: 380 },
            rows: field(horizontal ? 'date' : 'sum'), columns: field(horizontal ? 'sum' : 'date') };
        const exact = fullScene(await model(bars, rows)).items;
        const labels = exact.filter(p => p.layer === 'body' && p.kind === 'text' && p.text === '10');
        assert.equal(labels.length, 6);
        const plain = fullScene(await model({ ...bars, text: undefined }, rows)).items;
        const geometry = (items: typeof plain) => items.filter(p => p.selection).map(p => [p.x, p.y, p.width!, p.height!]);
        const positions = geometry(exact);
        assert.deepEqual(positions, geometry(plain));
        for (const p of labels) assert.ok(positions.some(([x, y, w, h]) => horizontal
            ? near(p.x, x + w / 2) && near(p.y, y - 4)
            : near(p.x, x + w + 4) && near(p.y, y + h / 2 + 4)), 'the label stays beside its own stack segment');
        for (const other of [field('segment'), { kind: 'empty' as const }]) {
            const chart = await model({ ...bars, color: undefined, text: undefined, instances: { ...instances, date: { ...instances.date, timeUnit: 'month' } },
                rows: horizontal ? field('date') : other, columns: horizontal ? other : field('date') }, rows);
            const cells = fullScene(chart).items.filter(p => p.selection && p.kind === 'rect');
            assert.equal(cells.length, other.kind === 'empty' ? 3 : 6);
            assert.ok(cells.every(p => (horizontal ? p.height! : p.width!) > 60));
            assert.deepEqual(horizontal ? chart.panes[0].yDomain : chart.panes[0].xDomain, [rows[0].date, Date.UTC(2024, 4, 1)]);
        }
    });
}

test('zero-length date bars stay selectable on either side of zero in both orientations', async () => {
    for (const horizontal of [true, false]) for (const value of [-10, 10]) {
        const spec: WorksheetSpec = { ...base, mark: 'bar', rows: field(horizontal ? 'date' : 'sum'), columns: field(horizontal ? 'sum' : 'date') };
        const m = await model(spec, [{ date: 0, value: 0 }, { date: day, value }]);
        const bars = fullScene(m).items.filter(item => item.selection);
        assert.equal(bars.length, 2);
        const zero = bars.find(b => b.selection!.values.date === 0)!;
        assert.equal(horizontal ? zero.width : zero.height, .5);
    }
});

test('unlabelled daily bars fit within the smallest gap on a dense time axis', async () => {
    const spec: WorksheetSpec = { ...base, mark: 'bar', rows: field('sum'), columns: field('date'), pane: { width: 800 } };
    const m = await model(spec, Array.from({ length: 365 }, (_, i) => ({ date: i * day, value: 1 })));
    const bars = fullScene(m).items.filter(item => item.selection).sort((a, b) => a.x - b.x);
    assert.equal(bars.length, 365);
    assert.ok(bars.slice(1).every((bar, i) => bar.x >= bars[i].x + bars[i].width!));
});

test('a dense stack leaves off date labels that would run into the next observation', async () => {
    const data = Array.from({ length: 50 }, (_, i) => ['a', 'b'].map(segment => ({ date: i * day, segment, value: 10 }))).flat();
    const spec: WorksheetSpec = { ...base, mark: 'bar', rows: field('sum'), columns: field('date'), color: 'segment', text: 'sum', pane: { width: 380 } };
    const items = fullScene(await model(spec, data)).items;
    assert.equal(items.filter(p => p.selection).length, data.length);
    assert.equal(items.filter(p => p.layer === 'body' && p.kind === 'text').length, 0);
});

test('nearly coincident timestamps cannot collapse other aggregate bars on a long time axis', async () => {
    for (const horizontal of [false, true]) {
        const spec: WorksheetSpec = {
            ...base, mark: 'bar', rows: field(horizontal ? 'date' : 'sum'), columns: field(horizontal ? 'sum' : 'date'),
        };
        const m = await model(spec, [0, 1000, 182 * day].map((date, i) => ({ date, value: i + 1 })));
        const bars = fullScene(m).items.filter(item => item.selection);
        assert.equal(bars.length, 3);
        for (const bar of bars) assert.ok((horizontal ? bar.height! : bar.width!) >= 1);
    }
});

test('drilled year boundaries keep years below 100 in order and zoom can omit all boundaries', () => {
    const first = utc('0000-01-01T00:00:00Z');
    const years = timeScale(first, utc('2024-01-01'), 600, 62, undefined, 'year');
    assert.equal(years.ticks[0], first);
    assert.ok(years.ticks.every((t, i) => !i || t > years.ticks[i - 1]));
    const iso = timeScale(utc('0097-12-01'), utc('0100-01-15'), 600, 62, undefined, 'iso_year');
    assert.deepEqual(iso.labels, ['98', '99', '100']);
    assert.ok(iso.ticks.every(t => new Date(t).getUTCDay() === 1));
    const zoom = timeScale(utc('2024-08-05'), utc('2024-08-12'), 400, 62, undefined, 'quarter');
    assert.deepEqual(zoom.ticks, [utc('2024-08-05')]);
    assert.deepEqual(zoom.labels, ['2024 Q3']);
});

for (const horizontal of [false, true]) {
    test(`raw date labels stay next to their own segment at both domain edges, horizontal = ${horizontal}`, async () => {
        const raw: WorksheetSpec = {
            ...base, mark: 'bar', pane: { width: 420, height: 420 }, text: 'amount',
            rows: field(horizontal ? 'date' : 'amount'), columns: field(horizontal ? 'amount' : 'date'),
            instances: { ...instances, amount: { id: 'amount', field: 'value', label: 'Value', display: 'continuous' } },
        };
        const data = [0, 3, 5].flatMap(i => ['a', 'b'].map((segment, j) => ({ date: i * day, segment, value: 10 + i + j })));
        for (const color of ['segment', undefined]) {
            const items = fullScene(await model({ ...raw, color }, data)).items;
            const bars = items.filter(p => p.selection && p.kind === 'rect');
            const labels = items.filter(p => p.kind === 'text' && p.layer === 'body');
            assert.equal(bars.length, 6);
            assert.equal(labels.length, 6);
            for (const bar of bars) {
                const label = labels.find(p => p.text === String(bar.selection!.values.value))!;
                assert.ok(label);
                assert.ok(horizontal ? near(label.x, bar.x + bar.width! / 2) : near(label.y - 4, bar.y + bar.height! / 2));
            }
        }
    });
}

test('peak values on thin exact-date bars keep their labels in both orientations', async () => {
    for (const horizontal of [false, true]) for (const raw of [true, false]) for (const sign of [1, -1]) {
        const value = raw ? 'amount' : 'sum';
        const spec: WorksheetSpec = {
            ...base, mark: 'bar', text: value, rows: field(horizontal ? 'date' : value), columns: field(horizontal ? value : 'date'),
            instances: { ...instances, amount: { id: 'amount', field: 'value', label: 'Value', display: 'continuous' } },
        };
        const data = [10, 20, 30].map((n, i) => ({ date: Date.UTC(2024, i, 1), value: sign * n }));
        const items = fullScene(await model(spec, data)).items;
        const labels = items.filter(p => p.kind === 'text' && p.layer === 'body').map(p => p.text!.replace('−', '-'));
        assert.deepEqual(labels.sort(), data.map(r => String(r.value)).sort());
    }
});

test('monthly stacks use the free side of each date even if a different pair is tightly spaced', async () => {
    const spec: WorksheetSpec = { ...base, mark: 'bar', rows: field('sum'), columns: field('date'), color: 'segment', text: 'sum',
        pane: { width: 500, height: 320 } };
    const rows = Array.from({ length: 12 }, (_, i) => ['a', 'b'].map(segment => ({ date: Date.UTC(2024, i, 1), segment, value: 152 }))).flat();
    for (const data of [rows, [...rows, { ...rows[0], date: rows[0].date + 1000 }]]) {
        const items = fullScene(await model(spec, data)).items;
        const labels = items.filter(p => p.kind === 'text' && p.layer === 'body' && p.text === '152');
        if (data === rows) assert.equal(labels.length, 24);
        else assert.ok(labels.length >= 20);
        for (const label of labels) {
            assert.ok(items.filter(p => p.kind === 'rect' && p.selection).every(b =>
                label.align === 'left' ? b.x >= label.x + 17 || b.x + b.width! <= label.x : b.x >= label.x || b.x + b.width! <= label.x - 17));
        }
    }
});

test('seven monthly horizontal bars keep April’s peak and stacked labels clear of their neighbours', async () => {
    const spec: WorksheetSpec = { ...base, mark: 'bar', rows: field('date'), columns: field('sum'), text: 'sum' };
    const data = [10, 14, 8, 20, 6, 15, 7].map((value, i) => ({ date: Date.UTC(2024, i, 1), value, segment: 'a' }));
    for (const color of [undefined, 'segment']) {
        const rows = color ? [...data, ...data.map(r => ({ ...r, segment: 'b', value: r.value + 3 }))] : data;
        const items = fullScene(await model({ ...spec, color }, rows)).items;
        const bars = items.filter(p => p.kind === 'rect' && p.selection);
        const labels = items.filter(p => p.kind === 'text' && p.layer === 'body');
        assert.equal(bars.length, rows.length);
        assert.deepEqual(labels.map(p => p.text).sort(), rows.map(r => String(r.value)).sort());
        for (const label of labels.filter(p => p.align === 'center')) {
            assert.ok(bars.every(b => b.y + b.height! <= label.y - 10 || b.y >= label.y + 2));
        }
    }
});
