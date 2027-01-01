// Make an offline, searchable case index. The full evidence stays in results.json and the browser logs.
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { noImage } from './signals.mjs';

const base = 'output/renderer-parity';
const strict = process.argv.includes('--check');
const load = (name) => readFile(join(base, name + '.json'), 'utf8').then(JSON.parse);
const suites = [
    { name: 'results', title: '主矩阵', page: 'index', table: 'matrix', prefix: '' },
    { name: 'auto-viz', title: 'Auto Viz', page: 'auto-viz', table: 'auto-viz', prefix: 'auto-viz-' },
    { name: 'demos', title: '示例数据', page: 'demos', table: 'demos', prefix: 'demos-' },
].filter((s) => existsSync(join(base, s.name + '.json')));

if (!suites.some((s) => s.name === 'results')) throw new Error('Run node scripts/renderer-parity/run.mjs first');

// Link each named fixture to the first checklist item that describes it.
// An entry can also cover a positive control. Only check.ts determines pass or failure.
const links = new Map();
const items = new Map();
let priority = '';
const markdown = await readFile('docs/worksheet-vega-parity.md', 'utf8');
for (const line of markdown.split('\n')) {
    if (line.startsWith('## P')) priority = line.slice(3, 5);
    const entry = line.match(/^- \[[ x]\] \*\*(\d+)　([^。]+)。\*\*(.*)$/);
    if (!entry) continue;
    const body = entry[3]
        .replace(/\[[^\]]+\]\([^)]+\)/g, '')
        .replaceAll(' · ', ' ')
        .trim();
    const info = { priority, number: entry[1], title: entry[2], description: body.replaceAll('`', '') };
    items.set(entry[1], info);
    for (const [, id] of body.matchAll(/`([^`]+)`/g)) {
        if (!links.has(id)) links.set(id, info);
    }
}

// Generated cases share a check with the named reproducer. Keep this separate from the verdict.
function relatedItem(id, bucket) {
    if (links.has(id)) return links.get(id);
    if (bucket === 'native-notice') {
        if (id.startsWith('axes/bar/')) return items.get(id.includes('Sales') ? '15' : '14');
        if (id.startsWith('axes/area/')) return items.get('15');
        if (id.startsWith('axes/boxplot/') || id.startsWith('box-')) return items.get('16');
    }
    if (bucket === 'native-blank') return items.get('12');
    if (bucket === 'mark-difference') return items.get(id.includes('trail') ? '20' : '29');
    if (bucket === 'query-difference') {
        if (id.includes('/details/Weight')) return items.get('05');
        if (id.startsWith('channel/boxplot/')) return items.get('04');
        if (id.includes('/radius/')) return items.get('19');
        if (id.startsWith('repeat/')) return items.get('25');
        if (id.startsWith('channel/')) return items.get('31');
    }
}
for (const suite of suites) {
    const { results, acceptance } = await load(suite.name);
    const eligible = results.filter((r) => r.bucket !== 'baseline-error');
    const scans = {};
    for (const name of ['chrome', 'firefox', 'webkit', 'legacy-chrome', 'default-chrome', 'columnar-chrome']) {
        if (!existsSync(join(base, suite.prefix + name + '.json'))) continue;
        const scan = await load(suite.prefix + name);
        if (scan.length !== eligible.length || scan.some((r, i) => r.id !== eligible[i].id))
            throw new Error('Refresh ' + name + ' scan to match the current matrix');
        scans[name] = new Map(scan.map((r) => [r.id, r]));
    }
    const pixels = {};
    for (const name of Object.keys(scans)) {
        const file = suite.prefix + name + '-pixels';
        if (!existsSync(join(base, file + '.json'))) continue;
        const subset = await load(file);
        for (const r of subset) {
            const original = scans[name].get(r.id);
            if (
                !original ||
                original.vega.state !== r.vega.state ||
                original.worksheet.state !== r.worksheet.state ||
                original.vega.primitives !== r.vega.primitives
            )
                throw new Error('Pixel check disagrees with full scan for ' + name + ' ' + r.id);
        }
        pixels[name] = new Map(subset.map((r) => [r.id, r.vega.dataPixels]));
    }
    const labels = {
        'native-notice': '新版拒绝绘制',
        'native-error': '新版计算或绘制出错',
        'native-blank': '新版判为空图',
        'native-no-marks': '新版无数据图元',
        'query-difference': '查询结果差异',
        'mark-difference': '图形类型差异',
        'native-note': '适配器有提示',
        'other-pair': '其他双端有图',
        'baseline-error': '基线报错',
        'baseline-notice': '基线路由另行处理',
        'baseline-no-marks': '基线无数据图元',
    };
    const quote = (value) => '"' + String(value ?? '').replaceAll('"', '""') + '"';
    const data = [];
    const csv = [];
    const review = [];
    await mkdir(join(base, 'screens'), { recursive: true });
    for (const { id, bucket, sameRows, vega, native } of results) {
        const gate = acceptance?.failures.includes(id) ? '未通过' : acceptance?.passed.includes(id) ? '通过' : '未设断言';
        const related = relatedItem(id, bucket);
        const evidence = native.reason ?? vega.reason ?? native.notes?.join(' ') ?? '';
        const observed = scans.chrome?.get(id);
        const candidate = noImage(observed);
        const drawnButFailed = gate === '未通过' && / · [1-9]\d* SVG/.test(observed?.worksheet.state ?? '');
        const source = 'inputs/' + id.replaceAll('/', '-') + '.json';
        const item = {
            input: existsSync(join(base, source)) ? source : undefined,
            candidate,
            dataPixels: pixels.chrome?.get(id),
            drawnButFailed,
            id,
            gate,
            related,
            group: labels[bucket] ?? bucket,
            bucket,
            rows: sameRows === undefined ? '未比较' : sameRows ? '相同' : '不同',
            vega: vega.mark ?? vega.state,
            native: native.mark ?? native.state,
            evidence,
            vegaNotes: vega.notes?.join(' ') ?? '',
            samples: {},
            browsers: {},
            images: {},
        };
        const line = {
            id,
            gate,
            chromeVisibleToEmpty: observed && item.dataPixels !== undefined ? candidate && item.dataPixels > 0 : undefined,
            chromeNoImage: observed ? candidate : undefined,
            chromeFailedWithSVG: observed ? drawnButFailed : undefined,
            priority: related?.priority,
            checklist: related?.number,
            title: related?.title,
            bucket,
            sameRows,
            vegaState: vega.state,
            nativeState: native.state,
            vegaMark: vega.mark,
            nativeMark: native.mark,
            vegaItems: vega.items,
            nativeItems: native.items,
            reason: evidence,
            vegaWarnings: item.vegaNotes,
        };
        for (const [name, scan] of Object.entries(scans)) {
            const observed = scan.get(id);
            line[name + '_Vega'] = observed?.vega.state;
            line[name + '_Worksheet'] = observed?.worksheet.state;
            line[name + '_ReportedWorksheetMarks'] = observed?.worksheet.marks;
            line[name + '_VegaPrimitives'] = observed?.vega.primitives;
            line[name + '_VegaDataPixels'] = pixels[name]?.get(id);
            if (observed) item.browsers[name] = observed.vega.state + '  →  ' + observed.worksheet.state;
        }
        for (const [title, side] of Object.entries({ 'Vega-Lite': vega, Worksheet: native })) {
            item.samples[title] = { state: side.state, rows: side.rows?.length, sample: side.rows?.slice(0, 7), domains: side.domains };
        }
        const image = id.replaceAll('/', '-') + '.png';
        for (const [prefix, suffix] of [
            ['chrome', ''],
            ['legacy-chrome', 'legacy-'],
            ['default-chrome', 'default-'],
        ]) {
            const input = join('output/playwright', suite.prefix + prefix + '-selected', image);
            if (existsSync(input)) {
                const path = 'screens/' + suite.prefix + suffix + image;
                await copyFile(input, join(base, path));
                item.images[prefix] = path;
            }
        }
        data.push(item);
        if (!csv.length) csv.push(Object.keys(line).join(','));
        const record = Object.values(line).map(quote).join(',');
        csv.push(record);
        if ((candidate && item.dataPixels > 0) || gate === '未通过') {
            review.push([
                related?.priority,
                related?.number && '第' + related.number + '项',
                related?.title,
                id,
                drawnButFailed ? '有图但未通过验收' : '旧图有可见数据，新版无导出',
                item.group,
                gate,
                item.rows,
                observed?.vega.state,
                observed?.worksheet.state,
                item.dataPixels,
                evidence,
                related?.description,
                item.input,
                item.images.chrome,
            ]);
        }
    }
    await writeFile(join(base, suite.table + '.csv'), '\uFEFF' + csv.join('\r\n') + '\r\n');

    if (acceptance && pixels.chrome) {
        const visible = data.filter((c) => c.candidate && c.dataPixels > 0).map((c) => c.id);
        const excluded = data.filter((c) => c.candidate && c.dataPixels === 0).map((c) => c.id);
        const failedWithSVG = data.filter((c) => c.drawnButFailed).map((c) => c.id);
        const unchecked = data.filter((c) => c.candidate && c.dataPixels === undefined).map((c) => c.id);
        const headings = [
            '优先级',
            '清单编号',
            '复查事项',
            '用例',
            '复查原因',
            '初筛结果',
            '定向验收',
            '查询行',
            'Vega-Lite',
            'Worksheet',
            '旧图数据像素',
            '提示',
            '相关验收标准',
            '输入',
            '截图',
        ];
        review.sort((a, b) => (a[1] ?? '末').localeCompare(b[1] ?? '末') || a[3].localeCompare(b[3]));
        await writeFile(join(base, 'review.csv'), '\uFEFF' + [headings, ...review].map((r) => r.map(quote).join(',')).join('\r\n') + '\r\n');
        await writeFile(join(base, 'review.json'), JSON.stringify({ visible, excluded, failedWithSVG, unchecked }, null, 2) + '\n');
        console.log(
            'Visible to no export:',
            visible.length,
            'no visible Vega data:',
            excluded.length,
            'unchecked candidates:',
            unchecked.length,
            'failed with export:',
            failedWithSVG.length
        );
        if (strict && (review.length || unchecked.length)) process.exitCode = 1;
    } else if (acceptance && strict) throw new Error('Browser checks require the full Chrome scan and chrome --pixels');
    function show(cases) {
        const $ = (id) => document.getElementById(id);
        function add(parent, tag, text) {
            const el = document.createElement(tag);
            el.textContent = text;
            parent.append(el);
            return el;
        }
        const filters = { all: '全部' };
        if (cases.some((c) => c.gate !== '未设断言')) Object.assign(filters, { fail: '定向未通过', pass: '定向通过' });
        if (cases.some((c) => c.candidate && c.dataPixels > 0)) filters.visible = '旧图有可见数据，新图无导出';
        if (cases.some((c) => c.candidate && c.dataPixels === 0)) filters.invisible = '旧图有图元，但没有可见像素';
        if (cases.some((c) => c.candidate)) filters.missing = '旧图有图元，新图无导出';
        if (cases.some((c) => c.drawnButFailed)) filters.silent = '定向未通过但有图';
        if (cases.some((c) => Object.keys(c.images).length)) filters.images = '有截图';
        for (const c of cases) filters[c.bucket] = c.group;
        for (const [value, label] of Object.entries(filters)) add($('filter'), 'option', label).value = value;
        const selected = (c) => {
            const mode = $('filter').value;
            return (
                (mode === 'all' ||
                    (mode === 'fail' && c.gate === '未通过') ||
                    (mode === 'pass' && c.gate === '通过') ||
                    (mode === 'missing' && c.candidate) ||
                    (mode === 'visible' && c.candidate && c.dataPixels > 0) ||
                    (mode === 'invisible' && c.candidate && c.dataPixels === 0) ||
                    (mode === 'silent' && c.drawnButFailed) ||
                    (mode === 'images' && Object.keys(c.images).length) ||
                    mode === c.bucket) &&
                [c.id, c.group, c.evidence, c.vegaNotes, c.related?.title, c.related?.priority, c.related?.number]
                    .join(' ')
                    .toLowerCase()
                    .includes($('search').value.trim().toLowerCase())
            );
        };
        function detail(c) {
            const host = $('details');
            host.replaceChildren();
            host.scrollTop = 0;
            add(host, 'h2', c.id);
            if (c.input) {
                const download = add(host, 'a', '下载此例的图表、字段和原始数据');
                download.href = c.input;
                download.download = c.input.split('/').at(-1);
            }
            add(host, 'p', c.group + ' · ' + (c.gate === '未设断言' ? c.gate : '定向验收' + c.gate) + ' · 查询行' + c.rows);
            if (c.candidate) add(host, 'p', 'Chrome 实测 Vega-Lite 有非空数据图元，Worksheet 导出 0 张。');
            if (c.dataPixels !== undefined)
                add(
                    host,
                    'p',
                    c.dataPixels > 0
                        ? '在 Vega-Lite 的 SVG 中隐藏数据图元后，发生变化的像素数为 ' + c.dataPixels + '。'
                        : '隐藏 Vega-Lite 数据图元后没有检测到像素变化。旧图也可能没有可见的数据。'
                );
            if (c.drawnButFailed) add(host, 'p', 'Worksheet 有图像导出，但没有满足本例的定向条件。');
            if (c.related) {
                add(host, 'h3', c.related.priority + ' · ' + c.related.number + '  ' + c.related.title);
                add(host, 'p', c.related.description);
            }
            if (c.evidence) add(host, 'pre', c.evidence);
            if (c.vegaNotes) add(host, 'pre', 'Vega-Lite · ' + c.vegaNotes);
            for (const [browser, path] of Object.entries(c.images)) {
                add(host, 'h3', browser === 'chrome' ? '同版渲染器对比' : browser === 'default-chrome' ? '省略渲染器时的两版默认值' : '历史构建对比');
                const link = add(host, 'a', '');
                link.href = path;
                link.target = '_blank';
                const img = add(link, 'img', '');
                img.src = path;
                img.alt = c.id;
            }
            for (const [engine, result] of Object.entries(c.browsers)) add(host, 'p', engine + ' · ' + result);
            add(host, 'h3', '查询样本与坐标范围');
            add(host, 'pre', JSON.stringify(c.samples, null, 2));
        }
        function render() {
            const matches = cases
                .filter(selected)
                .sort(
                    (a, b) => Number(b.gate === '未通过') - Number(a.gate === '未通过') || (a.related?.number ?? '99').localeCompare(b.related?.number ?? '99')
                );
            const list = $('cases');
            list.replaceChildren();
            list.parentElement.parentElement.scrollTop = 0;
            $('total').textContent = matches.length + ' / ' + cases.length;
            for (const c of matches) {
                const row = add(list, 'tr', '');
                const button = add(add(row, 'td', ''), 'button', c.id + (Object.keys(c.images).length ? '  ▣' : ''));
                add(row, 'td', c.group);
                add(row, 'td', c.gate).className = c.gate === '未通过' ? 'fail' : c.gate === '通过' ? 'pass' : '';
                row.onclick = () => {
                    list.querySelector('.chosen')?.classList.remove('chosen');
                    row.classList.add('chosen');
                    detail(c);
                };
                button.type = 'button';
            }
            if (list.firstChild) list.firstChild.click();
            else $('details').textContent = '没有匹配的用例';
        }
        const query = new URLSearchParams(location.search);
        $('search').value = query.get('q') ?? '';
        const initial = query.get('filter');
        if (initial && Object.hasOwn(filters, initial)) $('filter').value = initial;
        $('filter').onchange = $('search').oninput = render;
        render();
    }

    const navigation = suites.map((s) => (s === suite ? '<b>' + s.title + '</b>' : '<a href="' + s.page + '.html">' + s.title + '</a>')).join(' · ');
    const reviewLink = acceptance && pixels.chrome ? ' · <a href="review.csv">下载重点复查表</a>' : '';
    const shortcuts =
        acceptance && pixels.chrome
            ? ' <a href="?filter=visible">旧图可见而新版无导出 ' +
              data.filter((c) => c.candidate && c.dataPixels > 0).length +
              '</a> · <a href="?filter=silent">有图但定向未通过 ' +
              data.filter((c) => c.drawnButFailed).length +
              '</a>　'
            : '';
    const summary = acceptance
        ? '定向验收 ' + acceptance.total + ' 项，' + acceptance.failures.length + ' 项未通过。'
        : '本组记录渲染与查询差异，未设定向断言。';
    const html =
        '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<link rel="icon" href="data:,"><title>Graphic Walker · 渲染对照表</title><style>' +
        'body{margin:24px auto;max-width:1450px;padding:0 20px;color:#203245;font:14px/1.55 system-ui,sans-serif}h1{margin:0;font-size:24px}h2{overflow-wrap:anywhere;font-size:20px}' +
        'a,button{color:#164c86}button{font:inherit;text-align:left;border:0;background:none;cursor:pointer;padding:0;overflow-wrap:anywhere}input{width:250px}input,select{padding:8px;margin:4px 12px 12px 0;font:inherit;max-width:95%}' +
        'main{display:grid;grid-template-columns:48% 1fr;border-block:1px solid #dae2ec}section,aside{height:calc(100vh - 220px);min-width:0;overflow:auto}aside{padding:0 20px}table{border-collapse:collapse;width:100%}' +
        'th,td{text-align:left;padding:7px}td{border-bottom:1px solid #e4eaf2}th{position:sticky;top:0;background:#edf2f8}td:last-child,td:nth-child(2){white-space:nowrap}tr:hover,.chosen{background:#edf5ff;cursor:pointer}' +
        '.fail{color:#9c3520}.pass{color:#116047}img{width:100%;border:1px solid #dae2ec}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f6f8fb;padding:12px;border-radius:6px}' +
        '@media(max-width:840px){main{display:block}section{height:auto;max-height:35vh}aside{height:auto;padding:0}body{padding:0 10px}td,th{padding:4px}}' +
        '</style><body><h1>Graphic Walker · Vega-Lite 与 Worksheet</h1>' +
        '<p>' +
        navigation +
        '　' +
        summary +
        shortcuts +
        '分类用于筛查，同一缺口可能触发多个用例。双端有图仍可能存在语义差异。</p>' +
        '<input id="search" type="search" placeholder="搜索用例、清单编号或警告" aria-label="搜索用例"><select id="filter" aria-label="分类"></select>' +
        '<span id="total"></span> · <a href="' +
        suite.table +
        '.csv">下载 CSV</a> · <a href="' +
        suite.name +
        '.json">原始记录</a>' +
        reviewLink +
        '<main><section><table><thead><tr><th>用例 · ▣ 表示有截图</th><th>首个信号</th><th>定向验收</th></tr></thead><tbody id="cases"></tbody></table></section><aside id="details"></aside></main>' +
        '<script>(' +
        show.toString() +
        ')(' +
        JSON.stringify(data).replaceAll('<', '\\u003c') +
        ');</script></body></html>';
    await writeFile(join(base, suite.page + '.html'), html);
    console.log(suite.title, data.length, 'cases,', data.filter((c) => Object.keys(c.images).length).length, 'with images,', Object.keys(scans), base);
}
