# 复现 Worksheet 与 Vega-Lite 的对照

结论、优先级和逐项验收方法见[对齐清单](../../docs/worksheet-vega-parity.md)。这些脚本独立运行，未接入默认构建或 CI。请在包含此目录的仓库根目录执行。初始审计使用 `v0.7.0` 源码。复测时请在待验收的提交上执行，使用 Node.js 22.20、Yarn Classic 1.22.22 和该提交的 `yarn.lock`。

## 先验证一张图

```sh
yarn install --frozen-lockfile
node scripts/renderer-parity/run.mjs sort-limit-date details/agg
```

读取 `output/renderer-parity/selected.json` 的 `results`。以 `sort-limit-date` 为例，查看两边的 `workflows` 和 `rows`。销售额最少的两个月是 4 月和 2 月。如果按时间从左到右排布，应是 2 月和 4 月。无论绘制顺序如何，1 月都不该出现。

## 批量比较与验收

```sh
node scripts/renderer-parity/run.mjs
node scripts/renderer-parity/run.mjs --auto-viz
node scripts/renderer-parity/report.mjs
```

用浏览器打开 `output/renderer-parity/index.html`。各页面内嵌数据，无需网络。筛选项取决于已经生成的记录。点击列表中的用例查看清单条目、提示、查询样本和坐标范围。完成浏览器扫描后再次运行 `report.mjs`，可筛选旧图有图元但新图未导出的情形，以及新图仍有图像但验收失败的情形。已有截图可以点击放大。

- 主矩阵生成 `results.json`、`matrix.csv`、`index.html`。Auto Viz 生成 `auto-viz.json`、`auto-viz.csv`、`auto-viz.html`。可选示例数据生成对应的 `demos` 文件。
- `node scripts/renderer-parity/run.mjs --check` 会重跑主矩阵，写入同一份 `results.json`。定向条件未全部通过时返回 1。基线缺失、用例损坏或执行中断也会失败，应查看日志。单独指定用例时仅生成 `selected.json`。
- [check.ts](check.ts) 中每个用例只核对定义的条件。`通过` 表示该条件满足，`未设断言` 仍要人工决定。原始日志中的 `native` 和浏览器记录中的 `worksheet` 指同一渲染器。
- 重新审计不同提交时，请使用独立的工作目录或先归档旧的 `output/renderer-parity` 和 `output/playwright/*-selected`。报告会拒绝用例列表不匹配的扫描，无法识别同名输入内容的变化。

### 直接取得复现输入

```sh
node scripts/renderer-parity/run.mjs --inputs sort-limit-date fold/color/agg
node scripts/renderer-parity/report.mjs
```

输出在 `output/renderer-parity/inputs`。也可以先生成下文的浏览器复查表，再运行不带用例名的 `node scripts/renderer-parity/run.mjs --inputs`，为重点复查用例批量生成输入，随后重建报告。对照页会在相应条目提供下载链接。

每份 JSON 含 `data`、`fields`、`chart`。可用作 `GraphicRenderer` 的属性。把 `chart[0].layout.renderer` 从 `native` 改为 `vega-lite` 即能独立复查，删除这个字段可以验证默认选择。用例 `scale-callback` 的函数在 JSON 中只能写作说明字符串，测试回调请使用预览页。

有完整扫描和重点复查输入后，可运行 `node scripts/renderer-parity/scan.mjs chrome --replay`。它重新读取 JSON，确认字段无丢失，在两个生产组件上分别直接传 `data`。若渲染状态、图像数、元素计数或提示与先前传 `computation` 时不同，命令会列出用例并退出。此项不比较像素或查询内容。

## 在两个真实组件里打开同一张图

```sh
yarn workspace @kanaries/graphic-walker build
node_modules/.bin/tsc -p scripts/renderer-parity
node_modules/.bin/vite build --config scripts/renderer-parity/vite.config.ts
node_modules/.bin/vite preview --config scripts/renderer-parity/vite.config.ts
```

- [销售额最低的两个月](http://127.0.0.1:4197/?id=sort-limit-date)、[度量名称和度量值](http://127.0.0.1:4197/?id=fold/color/agg)、[箱线图分组](http://127.0.0.1:4197/?id=box-groups)、[中文暗色模式](http://127.0.0.1:4197/?id=date-raw-exact&lang=zh-CN&dark=1)、[Auto Viz](http://127.0.0.1:4197/?auto=1) 和[列式计算](http://127.0.0.1:4197/?id=details/agg&columnar=1)。
- 两侧都是生产构建的 `GraphicRenderer`。展开 `Queries and SVG` 检查实际查询和导出的 SVG，展开 `Input chart and rows` 查看输入。下拉框切换用例会更新 URL。左右共享输入，只有各自的 `layout.renderer` 不同。
- 底部链接进入当前版本完整编辑器。例如打开[旧渲染器](http://127.0.0.1:4197/?id=details/agg&editor=vega-lite)和[新渲染器](http://127.0.0.1:4197/?id=details/agg&editor=native)，在 A/East 悬停、点击、查看原始记录并从工具栏下载 CSV。点击 `Inspect selection and exports` 可以查看选中对象、最近一次 Vega 规格长度和两种图像返回的行列数、图像数量及前缀。
- 复现一次真实切换时，打开[度量折叠的编辑器](http://127.0.0.1:4197/?id=fold/color/agg&editor=vega-lite)，在图表设置中将 Renderer 从 VegaLite 改为 Worksheet，应用后再切回。两次均应保留字段。
- [仅设置宿主默认值](http://127.0.0.1:4197/?host-default=1&id=fold/color/agg)会去掉两侧存档的 `layout.renderer` 并改用各自的 `defaultRenderer`。未指定渲染器的存档应分别采用两侧宿主的默认值。对照工具等候 12 秒后会显示仍未结束的宿主状态。

## 采集浏览器结果

保持预览开启，在另一终端从仓库根目录执行。脚本依赖锁文件内 `playwright-core` 的 CLI 和对应的浏览器。`chrome` 使用本机 Chrome，Firefox 和 WebKit 可通过 `node_modules/.bin/playwright install firefox webkit` 准备。

```sh
node scripts/renderer-parity/scan.mjs chrome --queries
node scripts/renderer-parity/scan.mjs firefox --queries
node scripts/renderer-parity/scan.mjs webkit --queries
node scripts/renderer-parity/scan.mjs chrome --columnar --queries
node scripts/renderer-parity/scan.mjs chrome --pixels
node scripts/renderer-parity/scan.mjs chrome --no-image --failures legend matrix/raw action-svg
node scripts/renderer-parity/scan.mjs chrome --auto-viz
node scripts/renderer-parity/report.mjs
```

完整扫描排除同版 Vega 编译失败的输入。只给用例名、`--failures` 或 `--no-image` 时，脚本保留完整扫描，另写 `*-selected.json` 和 `output/playwright/*-selected/*.png`。`--no-image` 依赖同浏览器的完整扫描。`--queries` 额外保存 `*-queries.json`，含组件收到的查询、限制条数和原始返回行，适合复查统计差异。它还会包含筛选控件发出的辅助查询。请勿把私有数据加入可共享的结果。

- `--pixels` 复核旧图的数据是否真正可见。默认覆盖旧版源代码分析中有图元但新版未正常画出数据的样例，另加定向失败项。可在 Firefox、WebKit 和历史构建上独立运行。它只测量旧 SVG 隐藏数据图元前后的变化，不比较两套布局的像素相似度。
- `node scripts/renderer-parity/report.mjs --check` 需要 Chrome 完整扫描和像素记录。发现旧图有可见数据而新版无导出、未复核的零图像候选或定向验收未通过时返回 1。报告仍会生成。`review.csv` 合并了有可见基线的零图像候选和所有定向失败用例。`review.json` 分别列出这些候选、排除项、仍有 SVG 的失败项及未复核项。
- `node scripts/renderer-parity/run.mjs --verify-host chrome firefox webkit columnar-chrome` 用当前源代码重新计算，并逐条核对 `--queries` 保存的工作流、限制条数和返回行，忽略额外查询和返回顺序。先完成下文的历史版本扫描后还可追加 `default-chrome`。逐例不一致会写入 `host-verification.json`，需检查其原因。

### 复放修复前的 141 个问题输入

每次运行 `report.mjs` 时，如果已经有像素记录，脚本会用当前结果重写 `review.json`。修复完成后，当前复查表可以为空。此时直接运行 `--replay` 会显示 `No review inputs`，没有实际测试历史输入。

1. 在独立目录检出 [`9ed71e8f`](https://github.com/Kanaries/graphic-walker/commit/9ed71e8f09e17fe72ffa0309cd97e2612319187c)。这个提交为 `v0.7.0` 增加了对照工具。运行主矩阵，构建并启动常规预览，完成 Chrome 全量扫描与 `--pixels`，再依次运行 `node scripts/renderer-parity/report.mjs` 和 `node scripts/renderer-parity/run.mjs --inputs`。保留该目录中的 `output/renderer-parity/review.json` 和 `inputs/`，关闭该预览。
2. 在待验收版本使用新的输出目录，运行主矩阵并启动该版本的常规预览。完成三个浏览器的全量扫描后，把历史目录中的 `review.json` 和 `inputs/` 复制进当前 `output/renderer-parity/`。如当前目录已有复查记录，先另行保存。
3. 在重新生成报告前，分别执行 `node scripts/renderer-parity/scan.mjs chrome --replay`、`node scripts/renderer-parity/scan.mjs firefox --replay` 和 `node scripts/renderer-parity/scan.mjs webkit --replay`。检查每个 `*-replay.json` 都有 141 条记录。最后在待验收版本上做 Chrome 像素检查并执行 `node scripts/renderer-parity/report.mjs --check`。

## 仓库里的九个示例数据集

脚本仅读取 [demos.ts](demos.ts) 指定的公开文件。默认目录为 `packages/graphic-walker/public/datasets`。若已有本地副本，可把 `GW_DEMO_DIR` 设为其绝对路径。需要下载时，仓库提供 `yarn workspace @kanaries/graphic-walker sync:datasets`。

```sh
node scripts/renderer-parity/run.mjs --demos
node scripts/renderer-parity/run.mjs --demo-preview
node scripts/renderer-parity/scan.mjs chrome --demos
node scripts/renderer-parity/scan.mjs chrome --demos students/agg-bars students/raw-bars
node scripts/renderer-parity/report.mjs
```

`--demo-preview` 在常规预览构建之后执行，会重新生成示例结果，并把输入写入 `node_modules/.cache/renderer-parity/demo-cases.json`。重建预览会清空这个专用目录。可打开 [Students 对照](http://127.0.0.1:4197/?demos=1&id=students/agg-bars)。Auto Viz 与示例数据在其他浏览器的命令同上，替换浏览器名即可。

## 用旧发行版单独复核

在一个空临时目录提取历史源码并构建。`GW_VEGA_BUILD` 只在这个预览终端设置。保留前述常规生产构建作为右侧渲染器。

```sh
old_dir="$(mktemp -d)"
git archive v0.5.3 | tar -xf - -C "$old_dir"
(
    cd "$old_dir" && yarn install --frozen-lockfile &&
    cd packages/graphic-walker && ../../node_modules/.bin/vite build
)
export GW_VEGA_BUILD="$old_dir/packages/graphic-walker/dist/graphic-walker.es.js"
node_modules/.bin/vite build --config scripts/renderer-parity/vite.config.ts
node_modules/.bin/vite preview --config scripts/renderer-parity/vite.config.ts
```

另一终端执行下面的命令。第一条显式选择渲染器，第二条检查省略渲染器的存档输入。第三条复核旧图像素，第四条为指定用例另存截图。历史预览只改变浏览器对照页左侧的构建，Node 的源代码分析和底部完整编辑器仍使用当前版本。

```sh
node scripts/renderer-parity/scan.mjs chrome --legacy
node scripts/renderer-parity/scan.mjs chrome --legacy --default --queries
node scripts/renderer-parity/scan.mjs chrome --legacy --pixels
node scripts/renderer-parity/scan.mjs chrome --legacy sort-limit-date fold/color/agg
node scripts/renderer-parity/report.mjs
```

[指定渲染器](http://127.0.0.1:4198/?id=fold/color/agg)和[省略渲染器](http://127.0.0.1:4198/?id=fold/color/agg&default=1)使用同一个历史预览。检查完成后在预览终端用 Ctrl+C 停止服务，按需清理自己创建的临时目录。

## 对照逻辑

[用例](cases.ts)覆盖图形、轴、通道和组合设置。[存档样例](saved.ts)来自仓库的兼容性测试和 Vega-Lite 导入。[对比程序](compare.ts)用项目的本地计算函数执行两套流程。

1. Vega-Lite 端按可见字段构建查询，执行折叠，生成和编译规格，运行 Vega View 并导出 SVG。Worksheet 端按路由和适配器编译查询，执行计划，构建面板与场景，检查 SVG、提示与导出表。
2. 对原始行只投影查询要求的列。对聚合行还原内部别名。行集合保留重复次数，忽略顺序。分表、折叠、隐藏筛选列都需要额外判断。`sample`、`tooltips` 最多留 12 个样本，Worksheet 坐标范围最多记录 8 个面板。
3. 初筛按基线、拒绝或出错、空图、查询、图形类型和适配器提示依次分类。`items` 的含义依图形和引擎而异，箱线图或连线路径不能直接按数目判断。浏览器的 `primitives` 只数 SVG 中符合条件的图元，可能包含零面积图形，不能证明像素可见。
4. 对定向失败用例，再核对生产组件、真实编辑器和导出。需要新增用例时，在 [cases.ts](cases.ts) 中用固定输入定义可搜索的 ID，在 [check.ts](check.ts) 写出可观察的旧图预期，然后补上[清单](../../docs/worksheet-vega-parity.md)中的验收标准。
