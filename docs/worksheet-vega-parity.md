# Graphic Walker 渲染能力对齐清单

**结论是 Worksheet 还没有覆盖 Vega-Lite 的全部能力。** 截至 2026-12-31，建议保留现有图表的渲染器选择，暂缓把存量 Vega-Lite 图表批量切到 Worksheet。最先要修的是会改变取数、分组、比例或导出内容，却仍然给出正常图像的问题。

在主矩阵的 1,351 组配置中，有 **112 组旧图确有可见数据，新版导出 0 张图**。还有 **29 组新版能导出 SVG，却没有达到定向验收条件**。下方将重复触发的输入和待确认的兼容策略归为 34 项。建议先处理 P0 的 10 项。

| 同一份配置 | Vega-Lite | Worksheet | 证据 |
| --- | --- | --- | --- |
| 日期轴按销售额升序取两条 | 4 月 16、2 月 23 | 1 月 36、2 月 23 | [取错月份](images/renderer-parity/sort-limit-date.png) |
| 箱线图按地区设置透明度 | 两组中位数为 3.5 和 55 | 合并为一组，中位数为 6 | [分组改变](images/renderer-parity/box-groups.png) |
| Details 同时放地区和成本 | 提示框和 CSV 有成本，A 组东区为 10 | 两处都少了成本 | [旧提示框](images/renderer-parity/tooltip-vega.png) · [新提示框](images/renderer-parity/tooltip-native.png) |
| Students 同时在行列使用聚合度量绘制柱形 | 绘出 12 根柱 | 显示不支持，导出 0 张图 | [真实示例数据](images/renderer-parity/students-agg-bars.png) |

## 存量图如何处理

- 先区分原图显式保存了 `layout.renderer = 'vega-lite'`、未写这个字段、还是已选择 `'native'`。省略字段的同一份折叠图在 v0.5.3 默认绘出 6 段，在 v0.7.0 默认拒绝绘制。即使两版都有图，[日期筛选结果也会变化](images/renderer-parity/default-date.png)。
- 对已知来自旧版本、仍依赖旧行为的图，可以在传给组件的图表副本上显式设 `layout.renderer = 'vega-lite'`。在完整编辑器中也可以通过图表设置的 Renderer 切换。实测 `fold/color/agg` 从 VegaLite 切到 Worksheet 后出现[不支持提示](images/renderer-parity/editor-switch.png)，再切回可恢复。仅设置宿主的 `defaultRenderer` 无法覆盖这批已导入的图，详见第 28 项。
- 保留明确选择过的渲染器。超过两层维度的新版图无法一律交给旧版。对于已经绘制的报表，在迁移前后抽查查询、CSV 和图中读数，优先核查限制行数、箱线图和独立坐标轴。

## 版本与判定

- 在 `v0.7.0`（`6873b184`）内固定数据、字段、图表和容器，只切换 `layout.renderer` 的 `vega-lite` 与 `native`。另外构建了默认使用 Vega-Lite 的 `v0.5.3`（`922bc236`），以相同输入在 Chrome 交叉验证。
- `v0.6.0` 起普通图表默认走 Worksheet。它接管查询计划、分面、比例尺、图形布局与交互，底层仍使用一个 Vega View 绘制图元。地图和透视表各走专用组件。选择 Worksheet 后，不支持的图不会自动转交给 Vega-Lite。
- 目标是同一份可用旧图迁移后，数据行、统计分组、数值关系、用户指定的编码、可执行操作和可用的导出结果都得以保留。允许默认配色、刻度密度和布局有合理差异。旧图本身报错、只有零面积图形或已丢弃某个通道时，单独核查。
- 下文未勾选项是待解决或待裁定的验收条件。P0 有 10 项，P1 有 18 项，P2 有 6 项。已勾选只表示列出的样例和判断条件通过。用例名可以在[对照页和自动检查](../scripts/renderer-parity/README.md)中直接定位。

## 覆盖范围与结果

| 批次 | 规模 | 实测结果 |
| --- | ---: | --- |
| 主矩阵 | 1,351 | 覆盖 12 种普通图形选项，含 Auto，另有透视表对照。包含 770 个坐标轴组合、244 个通道组合、60 个堆叠组合，以及分面、计算、迁移和异常输入 |
| 同版浏览器对比 | 每个浏览器 1,333 | Chrome、Firefox、WebKit 的逐例状态、导出图像数、采集的 SVG 元素计数及报错一致。排除了 18 个 Vega-Lite 自身因没有连续轴而编译失败的箱线图 |
| 列式计算复核 | 1,333 | Chrome 显式选择 `engine: 'columnar'`，逐例状态、导出数、SVG 元素计数和错误与这组输入的默认行式计算一致 |
| 历史构建复核 | 1,333 | `v0.5.3` 与 `v0.7.0` 的两套 Vega 基线筛出相同的 134 个零图像候选。两套基线有 5 例状态或元素计数不同，涉及四个缺失值用例和一个三层分面 |
| 两版均省略渲染器 | 1,333 | 直接传入去掉 `layout.renderer` 的图表。Chrome 中的两版默认结果与各自显式选择时逐例一致，包括 112 个可见旧图在新版无导出的用例 |
| 生产组件查询 | 每批 2,556 条 | 同版 Chrome 的行式和列式计算均与各自的源代码分析匹配。每批另有 68 条调用，包含筛选控件的查询，未计入 2,556 条。此项核对审计脚本能否复现真实组件，两个渲染器的查询本身仍可能不同 |
| 旧图可见性复核 | 165 | 三个浏览器及历史构建逐例判断一致。覆盖所有旧版有图元且新版未正常绘出数据的样例和所有定向失败样例，去除重叠 |
| 定向验收 | 122 | **70 项通过，52 项未通过**。失败中有 29 项仍能导出 SVG。此组特意集中在高风险条件上，与主矩阵重叠，不能据此估算线上失败率 |
| 复现输入回放 | 每个浏览器 141 组 | 从 JSON 重新读取输入，直接传入 `data`。三个浏览器各自的渲染状态、导出数、图元计数及提示均与传入 `computation` 的结果一致 |
| 完整编辑器 | 15 对 | 逐对调用 SVG、PNG 导出并检查返回结构。8 对实际下载 CSV，另核对悬停、点击后查看数据、缩放与滚动 |
| 仓库示例数据 | 9 个数据集、24 对 | 三个浏览器的记录一致。23 对有数据图元且所比的查询结果一致。`students/agg-bars` 拒绝绘制。`students/raw-bars` 两边都绘出 1,000 条记录 |
| Auto Viz 生成图 | 1,803 对 | 8 个字段的 256 种选法，含空选，覆盖全部 12 种普通图推荐模板。三个浏览器中 Worksheet 均能导出 1,803 张图。1,218 对两边有数据图元，其中 165 对查询结构不同。其余 585 对超过同版旧渲染器的层级限制，新版能够出图 |

### 如何从 134 个候选中找出 112 个有可见数据的旧图

初筛条件是两套 Vega 基线的 SVG 中都有非空 `role-mark` 子元素，而 Worksheet 导出 0 张图。对每张基线 SVG 在浏览器内按原尺寸绘制两次，第二次仅隐藏数据图元并保持坐标、网格、图例不变。比较每个像素的 RGBA 通道，任一通道差值大于 8 计为变化。22 例没有变化，例如[两个类别轴的面积图](images/renderer-parity/area-no-pixels.png)。其余 112 例的旧图在 Chrome 至少有 16 个像素随数据图元变化。像素检查可排除空路径，仍需结合旧图的分组和编码理解其用途。

| Worksheet 的表现 | 初筛 | 排除旧图也不可见 | 旧图可见且新图无导出 |
| --- | ---: | ---: | ---: |
| 预检拒绝 | 107 | 18 | 89 |
| 执行错误 | 4 | 0 | 4 |
| 判为空图且保持 idle | 23 | 4 | 19 |
| **合计** | **134** | **22** | **112** |

- 89 例预检拒绝按提示分为箱线图 36、柱形图 28、面积图 15、度量名称与度量值 6、角度使用维度 4。同一限制可影响多个组合。
- 程序分析共识别 24 例空图，`no-axis/trail/agg` 的旧图也没有非空数据路径，未进入 134。另有 2 例新版生成 SVG 却没有可见数据图元。`log-negative` 是确认的丢点，`missing/all` 的旧柱高也全为零，已排除。
- 52 个未通过的定向用例里，23 个已计入 112，另外 29 个有 SVG。合并去重后得到 **141 个主矩阵复查用例**。可从对照页下载 `review.csv`，按清单编号找到输入、证据和验收要求。示例数据和 Auto Viz 另计。用例数不代表独立缺陷数或用户发生率。

## P0 · 先核对数据与统计结论

以下是建议优先阻止存量迁移的差异。示例默认数据有七行，A、B、C 三类的销售额总计分别为 36、23、16，成本总计分别为 22、9、5。

- [ ] **01　连续轴排序后限制行数。** `sort-limit-date`、`sort-limit-x` 在 `limit=2` 时丢掉了查询排序。按 `sum(Sales)` 升序应取数值 16 和 23，对应 4 月和 2 月，或 X 为 4 和 2。新版直接取开头的 36 和 23。验收时同时核对查询排序步骤、结果、图与 CSV，补测转置和降序。[对比图](images/renderer-parity/sort-limit-date.png)
- [ ] **02　并列值的第二排序键。** `sort-tie`、`sort-color`、`limit-with-details` 中 A、B 的销售额同为 5，成本为 3、1。升序取一条时旧版依次比较两个度量选 B，新版只用首个度量选 A。验收应覆盖第二度量放在另一坐标轴、颜色或明细的情况。
- [ ] **03　切换图形后隐藏字段仍在分组。** `text-stale` 把 Cat 放到列，Sales 放到文本，保留前一图的 Details 区域字段 Region。旧版显示 36、23、16，新版按东区和西区拆成 6 个重叠文本，CSV 也多出 Region。验收应让隐藏字段保留在编辑历史里，同时停止参与当前查询和分组。[对比图](images/renderer-parity/text-stale.png)
- [ ] **04　箱线图吞并分组。** `box-groups` 的同一类别下分为东区 6 行和西区 5 行，Region 放在透明度。旧图给出两组分布，新图按全部 11 行计算。验收需核对每组样本数、两端须、四分位数、中位数与离群点，不能只数 SVG 路径。另测 `channel/boxplot/raw/size/Region` 和度量颜色。[对比图](images/renderer-parity/box-groups.png)
- [ ] **05　明细里的度量消失。** `details/agg`、`details/raw`、`raw-detail-only` 在 Details 中加入 Cost 或 Weight。旧版 A/East 提示 `sum(Sales)=30`、`sum(Cost)=10`，新版只保留销售额。验收需保留度量、字段名、单位、聚合方式、原值和 CSV 列，同时保持原有维度粒度。点击查看原始行仍能返回相同记录，不能替代丢失的汇总值。
- [ ] **06　直方图区间失去实际距离。** `sparse-bin` 对 0、2、22、23、24、59、60 分六箱。三个非空箱从 0、20、50 起，计数都是 2、3、2。旧版相邻起点间距比为 2∶3，新版把三箱等距排列，空箱消失。验收应保留数值边界、空区间和最后一个端点，另测 `missing/bin` 的空值分组。[对比图](images/renderer-parity/sparse-bin.png)
- [ ] **07　独立比例尺跨分面失效。** `independent/y`、`sparse-facet-y` 将 Region 放在列分面，开启独立 Y 轴。东西区最大值各为 30 和 15，新版两个面板仍共用 0 到 30。`sparse-facet-x` 是转置复现。验收需分别测试共享、独立及转置，核对每个面板的原点、上界和点的位置。[对比图](images/renderer-parity/independent-y.png)
- [ ] **08　归一化设置被忽略。** `stack/line/normalize/Sales`、`stack/point/normalize/Sales`、`stack/tick/normalize/Sales` 按 Region 分系列。旧版纵轴是 0 到 1 的累积占比，新版仍到 30。验收应逐个比较堆叠端点、百分比刻度与原值提示，保留现有柱形和面积图的归一化能力。[对比图](images/renderer-parity/stack-line-normalize-Sales.png)
- [ ] **09　全负数对数轴画空。** `log-negative` 输入 −36、−23、−16，Vega 使用负值对数域，显示 3 个点。Worksheet 建出正值域 0.001 到 1，丢掉所有点，仍报告 `idle` 和 3 个标记。验收需确认 3 个有限位置、正确负值标签和可命中的点，另分开处理零值与跨零输入。[对比图](images/renderer-parity/log-negative.png)
- [ ] **10　饼图负值被静默剔除。** `mixed-sign` 输入 5、−2、1，旧图保留三项，新图只显示 5 和 1，并按 6 算出 83.33% 和 16.67%。应先确定负数与零的产品语义。任何剔除都要显式说明影响的类别和分母，严格兼容验收还需保留旧图的表达路径。

## P1 · 恢复旧图可绘制的输入

- [ ] **11　度量名称和度量值。** `fold/color/agg` 把 Measure Values 放到 Y，Measure Names 放到颜色，折叠 Sales、Cost。旧版有 3 类 × 2 个度量共 6 段，关闭聚合后 `fold/color/raw` 为 14 段。新版预检拒绝。`fold/axis/agg`、`fold/axis/raw`、`fold/size/agg`、`fold/size/raw` 也失败。验收需保留折叠后的键、值、聚合别名、排序、图例和 CSV。[对比图](images/renderer-parity/fold-color-agg.png)
- [ ] **12　没有行列字段的图。** `text-only/agg` 只在 Text 放 Sales，旧图显示总和 75，新版静默留白且导出 0 张。`text-only/raw`、`no-axis/point/agg`、`radius-only/agg` 也被判为空图。区分真正空白画布与有有效编码的图，分别检查文本、大小、颜色、角度和半径。[对比图](images/renderer-parity/text-only-agg.png)
- [ ] **13　两个聚合度量的柱形图。** `axes/bar/agg/Sales/Cost` 把两项总和分别放在 X、Y，用 Cat 区分，旧版画出 3 根柱。`students/agg-bars` 加入行列分面后旧图为 12 根。新版都拒绝。修复后还应保留 `students/raw-bars` 的 1,000 条记录和 `raw-duplicate` 的重复记录。[对比图](images/renderer-parity/students-agg-bars.png)
- [ ] **14　没有度量轴的柱形图。** `axes/bar/agg/Cat/Region` 在两个类别轴交叉处有 6 个单元格，`axes/bar/agg/-/Cat` 是单轴输入。新版要求一条度量轴。验收看交叉位置、类别标识和点击对应的数据，特别核查只有维度的存量图。
- [ ] **15　原始日期柱和连续轴面积图。** `raw-date-bar`、`date-raw-horizontal`、`date-raw-exact`、`date-area/raw` 的日期轴与原始数值轴均被拒绝。`raw-area`、`raw-quantity-area` 也失败。即使开启聚合，[两个度量的面积图](images/renderer-parity/area-two-measures.png) `axes/area/agg/Sales/Cost` 仍被拒绝。验收需覆盖时间或连续数字为位置轴、转置、重复日期和多系列。`raw-number-bar` 与 `date-raw-aggregate` 是正对照。[日期柱](images/renderer-parity/raw-date-bar.png) · [中文暗色界面](images/renderer-parity/zh-date-raw-exact.png)
- [ ] **16　连续维度与数字分组的箱线图。** `box-numeric` 关闭聚合，以 Cost 取值 1 和 3 区分两批 Sales。旧版能在两个数值位置分别绘制完整箱体，新版只接受一个度量轴。仅在 Y 轴放连续数值维度的 `axes/boxplot/agg/-/X` 也能在[旧图中看到箱体](images/renderer-parity/box-continuous.png)。应恢复位置和统计量，另核查时间分组。无有效连续轴、旧版自身编译失败的 18 例不计入本项。
- [ ] **17　维度决定扇区角度。** `angle/agg` 在 Angle 和 Color 上都放 Cat，旧图三等分，新图只接受度量。检查 `angle/raw` 及 `channel/arc/agg/theta/Region`、`channel/arc/raw/theta/Region`，保留分类编码、原始项和图例。
- [ ] **18　局部无效值引起整图失败。** `numeric-string/raw` 的七个可解析数字字符串在旧版可画。`raw-wrong-value` 含一个 `bad`，旧版可画其余 6 点。`date-invalid` 和 `missing/empty-date` 中旧版各保留 3 个有效时间位置。新版四例都整图报错。验收时区分可转换值、空值和非法值，避免将缺失数值默认为零或缺失日期默认为 1970 年。

## P1 · 恢复指定的编码、比例尺与输出

- [ ] **19　半径和极坐标比例尺。** `radius/agg` 将 Sales 放到角度，Cost 放到半径。旧版外半径比例为 22∶9∶5，新版全部等长，Cost 也从提示和 CSV 中消失。`radius/raw`、`arc-scale`、`channel/arc/agg/radius/Region` 需同步验收，检查 `theta` 与 `radius` 指定的定义域。[对比图](images/renderer-parity/radius-agg.png)
- [ ] **20　Trail 的变宽轨迹。** `trail/agg` 三个日期的 Weight 总和为 12、70、11，旧图的宽度随之变化，新图降为一条宽度约 3.21 的折线。`trail/raw` 也要检查。验收应核实各段宽度、曲线顺序、颜色和提示。[对比图](images/renderer-parity/trail-agg.png)
- [ ] **21　连续维度的视觉编码。** `quantitative/size`、`quantitative/opacity` 把 1、2、4 当作定量维度。中间值到最小值的相对距离应为 1/3，新版是 1/2。`temporal/size`、`temporal/opacity` 同样失去真实日期间距。`quantitative/color` 和 `temporal/color` 的连续渐变变成分类色块。验收应按字段的语义类型保留连续比例和图例。[时间颜色](images/renderer-parity/temporal-color.png)
- [ ] **22　用户手绘颜色与宿主比例尺。** `paint` 的 Warm 与 Cool 在旧图中使用 `#ee1166`、`#02abce`，新版改为主题色。`custom-scale` 和 `scale-callback` 的宿主 `scales.color` 对象和函数也未生效。验收要检查图形、图例和导出颜色，以及回调是否收到正确数据与主题。[对比图](images/renderer-parity/paint.png)
- [ ] **23　显式时间范围和单侧范围。** `scale-time` 设定 2023 年 10 月至 2024 年 7 月，Worksheet 仍按 2024 年 1 月至 4 月排布。`opacity-range` 单设上限 0.4 时仍出现 1。`size-range` 单设下限 60 也未传入模型。应分别接受单侧和双侧配置，兼容已有的 `size-pair` 与 `opacity-pair`。[时间范围](images/renderer-parity/scale-time.png)
- [ ] **24　多通道图例与分面独立图例。** `legend` 在 400 像素高的容器内设 18 个颜色类别，同时编码大小和形状。新版只显示颜色列，其余图例在全图 SVG 中也未完整保留。`facet-color` 及 `independent/color`、`independent/size`、`independent/opacity`、`independent/shape` 对分类字段未按设置独立映射。验收要能查看每个通道的全部取值与所属分面。[对比图](images/renderer-parity/legend.png)
- [ ] **25　多度量原始数据的 CSV。** `matrix/raw` 在 X、Y 各放两个度量，旧版下载的是包含 Cat、Sales、Cost、Profit、Weight 的一张表，新版同一文件用空行拼接四张表。`repeat/bar/raw` 拆成两张。应保留能按原始行关联所有字段的单表导出方式，验证重复行仍能一一对应，表头只出现一次。
- [ ] **26　宿主按格导出。** `matrix/agg` 和 `matrix/raw` 的 `exportChart('svg')` 及 `exportChart('data-url')` 从 2×2 的 4 张图变为 1×1 的 1 张整表。`repeat/bar/raw` 从 2 张变为 1 张。整表模式有独立价值，存量依赖 `rowIndex`、`colIndex`、`nRows`、`nCols` 或单格图像的宿主仍需相容的获取方式。
- [ ] **27　SVG 画布与操作菜单。** `action-svg` 同时开启 `useSvg` 和 `showActions`。旧版挂载实时 SVG 与 Vega 操作菜单，新版仍用 Canvas，未挂载该菜单。验收需分别验证实时 DOM、操作入口和图像下载。当前 Worksheet 可导出 SVG，单凭这一点无法确认实时 SVG 模式可用。[对比图](images/renderer-parity/action-svg.png)
- [ ] **28　宿主默认值和存档导入。** 将 `GraphicRenderer` 的 `defaultRenderer` 设为 `vega-lite`，向 `chart` 传入未保存 `layout.renderer` 的旧图。`sort-limit-date` 仍导出 Worksheet。[折叠图](images/renderer-parity/host-default-fold.png) `fold/color/agg` 和 `raw-date-bar` 显示不支持，`text-only/agg` 留白。Chrome、Firefox 和 WebKit 中，这三例在 12 秒后宿主仍报告 `rendering`。验收应区分新建默认值、导入时的缺省值和显式逐图选择，保证无图时宿主能得到最终状态。超时是对照工具的观测窗口。

## P2 · 有意变化和待判定边界

这些差异都能复现。部分来自新增能力，另一些涉及旧实现本身的歧义，建议以老存档兼容为依据逐项决定。

- [ ] **29　Auto 选图。** `axes/auto/agg/X/Sales` 从点图变柱图，`axes/auto/agg/-/Sales` 从刻度图变柱图，`axes/auto/raw/Rank/Sales` 从柱图变刻度图。按旧规则冻结旧图最终类型，或让用户在迁移时确认。自动选图规则与 Auto Viz 推荐面板是两条不同路径。
- [ ] **30　历史字段与新增分面。** `auto-stale` 中隐藏的 Text 令点图变文本。`arc-stale` 中残留的 Region 列让一张三片饼图变成两张、共六片。新建的分面饼图可保留，旧图需区分有意启用分面和切换类型时遗留的字段。
- [ ] **31　有警告的通道。** `channel/point/agg/shape/Weight` 在旧图产生方形、三角和圆形，同时 Vega-Lite 提醒 Shape 应离散化。新版忽略该度量。`channel/area/agg/size/Region`、`channel/arc/agg/size/Region`、`channel/rect/agg/shape/Region` 的旧编译器也会丢弃对应视觉通道，但旧查询有 6 行，新版合并到 3 行。分别确认是否需要保留分组、提示和导出，不能仅根据编译警告认定缺口。
- [ ] **32　堆叠与基线。** `stack/bar/center/Sales` 和 `stack/area/center/Sales` 的中心分别落在最大总量的一半和零点。`stack/arc/none/Sales` 关闭堆叠时，Worksheet 仍把两项按 47/75 和 28/75 分配整个圆周。核对旧图预期、混合正负值和零总量，明确各图形支持哪些选项。
- [ ] **33　日期标签、数值精度和语言。** `boundary/iso_week` 中旧轴显示周号，新轴显示日期。`aggregate/variance` 第一组的提示从约 34.6666666667 变为 34.67，底层值相同。日期和数值默认精度可有不同，但要有明确格式覆盖方式。中文暗色模式下不支持图形的标题已翻译，具体原因仍为英文。
- [ ] **34　不可见的降级。** 目前不少适配器提示只进浏览器控制台。字段、变宽轨迹或比例尺被忽略时，应给出可见的具体提示和恢复路径。显式提示有助于避免误读，仍需恢复相应能力才能勾选兼容项。

## 已验证的对照项

- [x] 同版未指定渲染器的新建图进入 Worksheet。手工切换、失败重试、清空字段与跨图导出通过现有浏览器测试。未绘图时不会误导出上一张图。
- [x] `axes/bar/agg/Cat/Sales`、`axes/point/raw/Sales/Cost`、`raw-duplicate` 和 `raw-number-bar` 的查询记录与标记数一致。`nested` 的三层维度在新版可画，同版 Vega-Lite 只允许两层。
- [x] 九种聚合、十个时间下钻单位、十二种日期特征的样例，查询记录及标记数一致。`computed/agg`、`ratio`、`filter`、`having`、`filter-two`、`filter-time`、`filter-regexp`、`filter-repeat`、`sort-limit`、`sort-raw` 的相应定向条件通过。
- [x] `format-number` 和 `format-dates` 的文本内容、`time-offset` 的 +08:00 提示、`format-share` 与 `format-percent` 的归一化范围通过。显式给出上下限的 `size-pair`、`opacity-pair` 数值映射通过。
- [x] 七个非地图兼容性输入和四个 Vega-Lite 导入样例都能出图。`saved/modern` 多一个旧查询用于聚合筛选的辅助列，比较前应排除辅助列。`saved/special` 检查了中文、引号、空格和反斜线。此处比较的是导入后同一份 Graphic Walker 图表。
- [x] `details/agg` 点击 A/East 后两边的“查看数据”均返回同一对原始行。`axes/point/raw/Sales/Cost` 点击销售额 10、成本 1 的 A 类点，均只返回对应的 1 条记录。`zoom` 滚轮、拖动和双击复位均改变或恢复相应画面。`long` 的 300 个分组可以滚到末尾，整图 SVG 包含 `group-299`。
- [x] `pivot` 和地理图使用专用路径。既有浏览器测试 159 项通过，包括路由、地图、命名数据集与关联查询 93 项，导入及大数据 33 项，分页和 Shadow DOM 交互 33 项。另跑通 Graphic Walker 的 79 组、1,228 个 Jest 测试和 Worksheet 的 125 个测试及类型检查。它们不包含此处新列出的全部验收条件。

## 如何使用结果

1. 先看失败用例的实际输入、查询和结果。按[复现说明](../scripts/renderer-parity/README.md)启动对照页并选择用例。左侧是 Vega-Lite，右侧是 Worksheet。展开 `Queries and SVG` 看执行记录，展开 `Input chart and rows` 看完整输入。页面底部可以进入两种当前版编辑器。
2. 修复前先在原用例上重现，修复后跑 `node scripts/renderer-parity/run.mjs --check`。再运行完整浏览器扫描和像素检查，执行 `node scripts/renderer-parity/report.mjs --check`。两项检查的当前返回码均为 1，代表仍有条件未通过。保留失败用例和对照项，避免通过删掉基线或改用其他渲染器消掉失败。
3. 复查新的拒绝、运行错误、空图，以及能出图但结果不同的组合。对同一用例同时检查有效数据、分组、视觉编码、悬浮值、点击明细及导出。图元数量跨引擎不可直接比较，尤其是线、面积和箱线图。
4. 所有旧图能原样表达，或有经确认的等效兼容路径后，再考虑批量迁移。若产品选择保留不兼容行为，应单列为已知例外并继续允许使用旧渲染器。

### 结果的边界

- 对照 `v0.5.3` 默认计算结果时，2,556 条预期查询中有 12 条旧版 Vega 侧的返回行与当前源代码分析不同。旧版把数字字符串拼接，部分全空组求和得到 0，分箱对空值的处理也不同。新版本即便选择 Vega-Lite，计算结果仍会改变。这 12 个用例均不在 141 个主矩阵复查用例中。另有 69 条额外调用，包括旧版对 `nested` 的查询。
- 主矩阵另有 94 例查询结果或结构不同，137 例在查询记录相同的前提下图形类型不同，8 例仅命中适配器提示，953 例未命中这些初筛条件。分类按首个信号互斥。后面 953 例中仍有 15 项定向验收失败，包括分箱、独立轴和绘图颜色。
- 查询比较保留重复行、忽略行序，并将内部聚合字段别名还原。`sort-having`、`filter-having-hidden`、`saved/modern` 的辅助字段，以及原始数据多图拆表可能触发差异。`sort-limit-date` 和 `sort-tie` 则连保留的成员都改变了。
- Auto Viz 的 165 例差异中，60 例圆点视图和 60 例箱线图采用分表查询，45 例双度量饼图未带上 Size 度量。旧版编译器也可能丢弃饼图 Size 的视觉编码，不能据此声称旧版能按 Size 调整饼图半径。
- 尚未覆盖所有外部 SQL 服务、自定义主题和插件、用户私有存档、交互序列、设备和数据规模。测试也不要求支持 Graphic Walker 本身从未接收的任意 Vega 语法。存在明确反例足以否定当前的完全覆盖，有限样本全部通过也无法证明所有未来配置。

### 修复后还需补测的部署场景

这些是验证边界，尚无充分证据判定为缺陷。

| 场景 | 验收办法 |
| --- | --- |
| 外部计算服务与多数据集 | 用同一份源数据在实际服务上复测聚合筛选、排序和限制条数、重复键关联及缺失外键，按主键和分组值核对图、明细和 CSV |
| 真实存档与宿主 SDK | 抽取不同版本的存档，分别保留、移除和明确指定渲染器。检查导入、撤销重做、更新数据、连续换图、失败重试和批量导出 |
| 交互和设备 | 复测触控、键盘、读屏、高分屏、窄容器、深浅主题及跨时区导出，确认可查看被遮挡的内容并能恢复缩放 |
| 大数据图形 | 在产品接受的容量和延迟范围内复测大点图、多分面和长图导出，核对重复点、滚动后命中、内存与画布上限。已通过的大数据导入测试只验证输入链路 |

### 优先排查的实现

| 范围 | 入口 |
| --- | --- |
| 默认、拒绝与空图 | [路由](../packages/graphic-walker/src/renderer/route.ts) · [默认布局](../packages/graphic-walker/src/utils/save.ts) · [渲染器选择](../packages/graphic-walker/src/components/visualConfig/index.tsx) |
| 宿主和导入 | [默认值](../packages/graphic-walker/src/store/index.tsx) · [导入](../packages/graphic-walker/src/store/visualSpecStore.ts) · [填充缺失配置](../packages/graphic-walker/src/models/visSpecHistory.ts) · [查询状态](../packages/graphic-walker/src/renderer/hooks.ts) |
| 旧查询、折叠与通道 | [工作流](../packages/graphic-walker/src/utils/workflow.ts) · [折叠](../packages/graphic-walker/src/lib/op/fold.ts) · [编码](../packages/graphic-walker/src/vis/spec/encode.ts) · [可见字段](../packages/graphic-walker/src/models/visSpec.ts) |
| 新版字段、排序与渲染限制 | [适配器](../packages/graphic-walker/src/renderer/native/adapter.ts) · [查询编译](../packages/worksheet-renderer/src/compiler.ts) · [聚合筛选](../packages/graphic-walker/src/renderer/native/having.ts) |
| 分组、比例、路径与图例 | [数据模型](../packages/worksheet-renderer/src/model.ts) · [场景](../packages/worksheet-renderer/src/scene.ts) · [Vega 绘制后端](../packages/worksheet-renderer/src/vegaBackend.ts) |
| 宿主、提示与导出 | [入口](../packages/graphic-walker/src/renderer/index.tsx) · [控制台提示与 CSV](../packages/graphic-walker/src/renderer/native/index.tsx) · [图像返回结构](../packages/graphic-walker/src/renderer/nativeHostExport.ts) · [旧版操作菜单](../packages/graphic-walker/src/vis/react-vega.tsx) |
