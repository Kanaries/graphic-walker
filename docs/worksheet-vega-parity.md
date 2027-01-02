# Graphic Walker 渲染能力对齐清单

原清单 34 项均已修复并合入 `main`。复测基于 [f8274760](https://github.com/Kanaries/graphic-walker/commit/f82747608c90c94be6f733e6e982111a5b9e2071)，覆盖常用图表、分组和计算、筛选与排序、交互、存档和宿主导出。浏览器全量回归使用 [394de2f3](https://github.com/Kanaries/graphic-walker/commit/394de2f3056a785e7bfd49fc782e78c396ed2949) 的完整文件树，与对照版本仅相差一份日期箱线图测试。

## 核心验收结果

对同一张图保留数据、编码、查询参数和容器尺寸，仅切换 `layout.renderer` 的 `vega-lite` 与 `native`。新版采用 Worksheet 的查询、布局和交互逻辑，底层仍通过 Vega View 绘制图元。地图和透视表分别使用独立组件，未计入两种图表引擎的能力差异。矩阵中的透视表用例只核对是否正确使用专用组件。

在 `v0.7.0` 上，112 例旧图有可见数据，Worksheet 却没有导出图像。52 例未通过定向断言，其中 23 例也在这 112 例中，另 29 例有图像。去重后共 141 个问题输入。修复后，Chrome、Firefox 和 WebKit 均能重放并导出这 141 个输入。定向断言从 70/122 提升至 122/122。

- **核对业务数据。** 1,351 例中有 18 个缺少连续数值轴的箱线图输入无法在同版 Vega-Lite 编译。其余 1,333 例中，1,328 例返回相同记录，比较时忽略行序和键序并保留重复行。`sort-having`、`filter-having-hidden`、`saved/modern` 仅在旧版结果中多了一列用于聚合筛选的辅助值。两侧都执行筛选，去掉该列后数据一致。剩下两例是旧版只显示层级提示的多级表头和使用专门组件的透视表。
- **核对图表和导出。** 除透视表外的 1,332 例均能导出 SVG。空数据和筛选后无记录的输入保留空图。`missing/all` 的销售额全部缺失，三类记录在导出表中保留空值。仅有分类字段的 16 例面积图保留坐标与 CSV，添加数值字段后才绘制面积。
- **复查空白图。** 在三个浏览器中，把这 141 个输入的 Worksheet SVG 画到画布，再隐藏图中的数据并重绘。每例都有像素变化。另用 18 个无记录或只显示分类轴的输入对照，均没有变化。此检查使用默认测试主题，只验证是否有可见数据。
- **核对宿主。** 三个浏览器各跑了完整对照，Chrome 另跑一遍列式计算。每轮 2,673 条预期查询的工作流、限制和结果均与各自引擎的预期一致。两侧各有 34 条附加调用，逐条配对后也相符。
- **复查存档与切换。** Chrome 中省略图表的渲染器字段，由宿主指定默认值。1,333 例的状态、导出数量、图元计数和查询结果均与显式选择相符。新版的导出张数也与留存的 v0.5.3 旧图记录相符。完整编辑器中另查了 15 组 SVG 和 PNG 导出，4 组在两种引擎之间往返切换。下载的 28 份 CSV 覆盖 10 组输入。旧版在 `saved/modern` 中重复输出一列相同的日期，去掉该列后核对字段和记录均一致。
- **核对常用示例。** 9 个公开数据集的 24 例均可绘制和导出。Chrome 中 1,803 个 Auto Viz 输入均有数据图元，共导出 2,728 张 SVG。其中 1,218 例两侧记录一致，585 例在旧版只显示层级提示。
- **回归测试。** Graphic Walker 的 2,125 项测试和 Worksheet 的 629 项测试通过。Playwright 全量回归在 Chromium、Firefox、WebKit 上共 941 项通过，无失败或重试。两项依赖 Chromium 滚动条样式的测试在另两个浏览器各跳过一次，共 4 次。折线和日期箱线图的点击测试在读取坐标时检查图元是否仍在页面上，保留单次点击和明细断言。[#663](https://github.com/Kanaries/graphic-walker/pull/663) · [#665](https://github.com/Kanaries/graphic-walker/pull/665)

| 核心场景 | v0.7.0 的 Worksheet | 修复后应观察到的结果 |
| --- | --- | --- |
| [按销售额升序取两个月](images/renderer-parity/sort-limit-date.png) | 取出 1 月 36 和 2 月 23 | [选出 4 月 16 和 2 月 23，再按日期显示](images/renderer-parity/fixed/sort-limit-date.png) |
| [按地区区分箱线图](images/renderer-parity/box-groups.png) | 合并为一组，中位数 6 | [两组中位数为 3.5 和 55](images/renderer-parity/fixed/box-groups.png) |
| [在详细信息中加入成本](images/renderer-parity/tooltip-native.png) | 提示和 CSV 均遗漏成本 | A 组东区在两处都能查到 10 |
| [学生示例的双度量柱图](images/renderer-parity/students-agg-bars.png) | 被拒绝，导出 0 张 | [恢复分面中的 12 根柱和图片导出](images/renderer-parity/fixed/students-agg-bars.png) |

第一列是修复前的截图，第三列是同一输入复测后的截图或读数。截图展示当前视口，分面总数和柱数按完整导出核对。[原始清单和截图](https://github.com/Kanaries/graphic-walker/blob/9ed71e8f09e17fe72ffa0309cd97e2612319187c/docs/worksheet-vega-parity.md)保留了 v0.7.0 与 v0.5.3 的对照、像素统计和复现步骤。验收看实际返回的记录、统计值、编码、交互和导出。不同图形可以有不同的配色、刻度密度和布局。

### 在图表旁说明原因和修正方法

在[销售额包含一条无效数值的散点图](images/renderer-parity/fixed/raw-wrong-value.png)中，编辑器显示略过的字段和数量，其余 6 个点仍可查看。[只有分类字段的面积图](images/renderer-parity/fixed/axes-area-agg-Cat-Rank.png)保留坐标轴，提示添加连续度量。两例都可用键盘展开详情并打开图表设置，按 Esc 后焦点返回原按钮。清除提示后立即导出，首张图也保留完整可用宽度。长图例仍需要滚动条时，导出保留相应的间距。[#664](https://github.com/Kanaries/graphic-walker/pull/664)

## 存量图和宿主 SDK

- **渲染器选择。** 已保存的 `layout.renderer` 优先。存档未指定时，依次采用宿主的 `defaultConfig.layout.renderer`、`defaultRenderer`。三者都未指定时，普通图表默认使用 Worksheet。需要保留旧行为的图可显式设置 `layout.renderer = 'vega-lite'`。[#563](https://github.com/Kanaries/graphic-walker/pull/563)
- **折线、面积与轨迹。** 详细信息默认保留记录和提示字段。之前用这些字段拆分路径的原生图，请勾选“按详细信息拆分路径”，对应 `layout.splitPathsByDetails = true`。[#616](https://github.com/Kanaries/graphic-walker/pull/616)
- **饼图分面。** 旧原生存档缺少明确标记时，无法判断行列字段曾用于拆分饼图还是从其他图形遗留。打开时默认展示一张饼图，字段仍保留。勾选“按行和列拆分饼图”或保存 `layout.pieFacets = true` 可恢复分面。导入带显式分面的 Vega-Lite 图时保留分面意图。[#635](https://github.com/Kanaries/graphic-walker/pull/635) · [#639](https://github.com/Kanaries/graphic-walker/pull/639)
- **多度量导出。** 重复视图默认在 `charts` 按行优先返回各格图像。同一视图里的维度分面仍在一起。使用 `combinedData` 取得整图，或调用 `exportChart('svg', { worksheet: 'combined' })` 只生成整图。PNG 对应 `'data-url'`。离屏单元格的 `canvas()` 可能返回 `null`。原始数据 CSV 按宽表导出。[#566](https://github.com/Kanaries/graphic-walker/pull/566) · [#560](https://github.com/Kanaries/graphic-walker/pull/560)
- **联动和明细。** 点击折线的点查看单条记录或一个聚合组，点击线段按系列查看图中的分组。行数限制和聚合筛选仍生效。对于关闭聚合、折叠多个度量并限制行数的组合，如果无法唯一定位原始行，线段明细会提示无法识别分组。[#651](https://github.com/Kanaries/graphic-walker/pull/651)
- **比例尺。** 宿主设置的行列、大小、透明度、角度和半径比例尺可以是对象或回调。分箱字段的大小和透明度按实际区间映射。[#653](https://github.com/Kanaries/graphic-walker/pull/653) · [#656](https://github.com/Kanaries/graphic-walker/pull/656)

## 逐项验收

下列编号和优先级沿用原清单。勾选表示列出的行为已经验证。每项都能从对应 PR 追溯测试和审查提交。可用[对照工具](../scripts/renderer-parity/README.md)按用例名复测。

## P0 · 数据与统计结论

- [x] **01　连续轴排序后限制行数。** 先按度量排序，再限制行数。按销售额升序取两个月，选出 4 月的 16 和 2 月的 23，绘图时按日期从左到右显示 2 月和 4 月。 `sort-limit-date` · `sort-limit-x` · [#554](https://github.com/Kanaries/graphic-walker/pull/554)
- [x] **02　并列值的第二排序键。** 首个度量相等时按其余有效度量继续比较。销售额同为 5、成本分别为 3 和 1 时，升序取一条保留成本为 1 的 B。 `sort-tie` · `sort-color` · `limit-with-details` · [#565](https://github.com/Kanaries/graphic-walker/pull/565)
- [x] **03　切换图形后隐藏字段仍在分组。** 保存图中未使用的字段，不让隐藏字段继续拆分数据。切到文本后显示三组销售额 36、23 和 16。 `text-stale` · [#555](https://github.com/Kanaries/graphic-walker/pull/555)
- [x] **04　箱线图吞并分组。** 箱线图按实际的颜色、透明度和大小分组。东、西两组样本数为 6 和 5，中位数分别为 3.5 和 55。 `box-groups` · `channel/boxplot/raw/size/Region` · [#573](https://github.com/Kanaries/graphic-walker/pull/573)
- [x] **05　明细里的度量消失。** 详细信息中的度量进入查询、提示和导出。A 组东区的成本为 10。 `details/agg` · `details/raw` · `raw-detail-only` · [#559](https://github.com/Kanaries/graphic-walker/pull/559)
- [x] **06　直方图区间失去实际距离。** 按区间两端绘制直方图，空箱保留空隙。起点为 0、20、50 的三个非空箱间距比为 2∶3。 `sparse-bin` · `missing/bin` · [#579](https://github.com/Kanaries/graphic-walker/pull/579)
- [x] **07　独立比例尺跨分面失效。** 独立坐标轴按分面取域。可单独查看最大值为 30 和 15 的两组数据。 `independent/y` · `sparse-facet-y` · `sparse-facet-x` · [#556](https://github.com/Kanaries/graphic-walker/pull/556)
- [x] **08　归一化设置被忽略。** 归一化改变图形位置和刻度。提示和导出仍保留原始度量。 `stack/line/normalize/Sales` · `stack/point/normalize/Sales` · `stack/tick/normalize/Sales` · [#564](https://github.com/Kanaries/graphic-walker/pull/564)
- [x] **09　全负数对数轴画空。** 全负数对数轴保留负号，−36、−23、−16 均可见。 `log-negative` · [#558](https://github.com/Kanaries/graphic-walker/pull/558)
- [x] **10　饼图负值被静默剔除。** 正负扇区围绕同一零点绘制。5、−2、1 按绝对值总和 8 显示 62.5%、25%、12.5%，提示保留原值。零值不虚构角度。 `mixed-sign` · [#557](https://github.com/Kanaries/graphic-walker/pull/557)

## P1 · 可绘制的输入

- [x] **11　度量名称和度量值。** 折叠后的度量名称和度量值配对。三类数据、两个度量可分别显示六项，筛选和行数限制仍在原查询粒度生效。 `fold/color/agg` · `fold/color/raw` · `fold/axis/agg` · `fold/axis/raw` · `fold/size/agg` · `fold/size/raw` · [#561](https://github.com/Kanaries/graphic-walker/pull/561)
- [x] **12　没有行列字段的图。** 没有行列字段时也能绘制文本、点、刻度和只编码半径的饼图。只在文本上放销售额时显示总和 75，只在半径上放成本时提示总和 36。 `text-only/agg` · `text-only/raw` · `no-axis/point/agg` · `radius-only/agg` · [#580](https://github.com/Kanaries/graphic-walker/pull/580)
- [x] **13　两个聚合度量的柱形图。** 两个聚合度量可同时定位柱形，保留系列、分面和选取值。 `axes/bar/agg/Sales/Cost` · `students/agg-bars` · `students/raw-bars` · `raw-duplicate` · [#569](https://github.com/Kanaries/graphic-walker/pull/569)
- [x] **14　没有度量轴的柱形图。** 单分类轴或双分类轴均能画柱。空交叉单元格保持为空。 `axes/bar/agg/Cat/Region` · `axes/bar/agg/-/Cat` · [#562](https://github.com/Kanaries/graphic-walker/pull/562)
- [x] **15　原始日期柱和连续轴面积图。** 支持用原始日期、时间周期和连续数值定位柱形及面积。转置、多系列、双度量面积图和同一天内多条记录均可绘制。 `raw-date-bar` · `date-raw-horizontal` · `date-raw-exact` · `date-area/raw` · `raw-area` · `raw-quantity-area` · `axes/area/agg/Sales/Cost` · `raw-number-bar` · `date-raw-aggregate` · [#578](https://github.com/Kanaries/graphic-walker/pull/578)
- [x] **16　连续维度与数字分组的箱线图。** 支持在连续维度上分组计算箱体，分开核对组内原始数据和统计量。 `box-numeric` · `axes/boxplot/agg/-/X` · [#577](https://github.com/Kanaries/graphic-walker/pull/577)
- [x] **17　维度决定扇区角度。** 允许分类、数字及时间维度控制角度。三个分类成员可以等分整圆。 `angle/agg` · `angle/raw` · `channel/arc/agg/theta/Region` · `channel/arc/raw/theta/Region` · [#568](https://github.com/Kanaries/graphic-walker/pull/568)
- [x] **18　局部无效值引起整图失败。** 可解析的数值字符串参与计算。销售额含一个无效值时仍可看到 6 个点，日期无效时保留 3 个有效时间位置。提示说明略去的记录。 `numeric-string/raw` · `raw-wrong-value` · `date-invalid` · `missing/empty-date` · [#590](https://github.com/Kanaries/graphic-walker/pull/590)

## P1 · 编码、比例尺与导出

- [x] **19　半径和极坐标比例尺。** 角度与半径分别编码，可独立设定范围。成本为 22、9、5 的外半径按其比例变化。提示和 CSV 均保留成本。 `radius/agg` · `radius/raw` · `arc-scale` · `channel/arc/agg/radius/Region` · [#582](https://github.com/Kanaries/graphic-walker/pull/582)
- [x] **20　Trail 的变宽轨迹。** 轨迹宽度按各顶点的大小变化，保留系列、日期顺序和原始值。 `trail/agg` · `trail/raw` · [#576](https://github.com/Kanaries/graphic-walker/pull/576)
- [x] **21　连续维度的视觉编码。** 按定量或时间维度的实际距离映射大小、透明度和渐变颜色。1、2、4 中第二项距起点为全距的三分之一。 `quantitative/size` · `quantitative/opacity` · `temporal/size` · `temporal/opacity` · `quantitative/color` · `temporal/color` · [#592](https://github.com/Kanaries/graphic-walker/pull/592)
- [x] **22　用户手绘颜色与宿主比例尺。** 支持手绘颜色及宿主的色域、色板和回调。排序后分类颜色保持一致。 `paint` · `custom-scale` · `scale-callback` · [#594](https://github.com/Kanaries/graphic-walker/pull/594)
- [x] **23　显式时间范围和单侧范围。** 支持日期范围与只设一端的范围。显式将日期限制在 2023 年 10 月到 2024 年 7 月时保留两端。单独设定的透明度上限 0.4 和大小下限 60 各自生效。 `scale-time` · `opacity-range` · `size-range` · `size-pair` · `opacity-pair` · [#571](https://github.com/Kanaries/graphic-walker/pull/571)
- [x] **24　多通道图例与分面独立图例。** 颜色、大小、透明度和形状图例可以同时展示。独立比例尺在相应分面显示，图例随整图导出。 `legend` · `facet-color` · `independent/color` · `independent/size` · `independent/opacity` · `independent/shape` · [#597](https://github.com/Kanaries/graphic-walker/pull/597)
- [x] **25　多度量原始数据的 CSV。** 原始数据多度量视图导出一张宽表，保留重复记录和所有有效字段。 `matrix/raw` · `repeat/bar/raw` · [#560](https://github.com/Kanaries/graphic-walker/pull/560)
- [x] **26　宿主按格导出。** 宿主按重复视图取得行列位置、尺寸和图像。2×2 返回四张图，也可单独取得整图。 `matrix/agg` · `matrix/raw` · `repeat/bar/raw` · [#566](https://github.com/Kanaries/graphic-walker/pull/566)
- [x] **27　SVG 画布与操作菜单。** 支持切换实时 SVG 与 Canvas 和使用操作菜单。向外部编辑器发送数据前需要用户确认。 `action-svg` · [#572](https://github.com/Kanaries/graphic-walker/pull/572)
- [x] **28　宿主默认值和存档导入。** 已明确保存的渲染器优先。没有该字段的存档使用宿主默认值，编辑器和查看器规则一致。 `sort-limit-date` · `fold/color/agg` · `raw-date-bar` · `text-only/agg` · [#563](https://github.com/Kanaries/graphic-walker/pull/563)

## P2 · 自动选图和存档兼容

- [x] **29　Auto 选图。** 每个重复视图按有效字段自动选图。两条数值轴显示点，单个数值显示刻度，原始排名与销售额一起使用时显示柱。 `axes/auto/agg/X/Sales` · `axes/auto/agg/-/Sales` · `axes/auto/raw/Rank/Sales` · [#632](https://github.com/Kanaries/graphic-walker/pull/632)
- [x] **30　历史字段与新增分面。** 隐藏文本不再改变自动选图。历史饼图默认保留一张，主动启用行列分面后按字段拆分。 `auto-stale` · `arc-stale` · [#635](https://github.com/Kanaries/graphic-walker/pull/635)
- [x] **31　有警告的通道。** 形状通道上的度量可按离散成员区分。面积图、饼图不绘制的大小和矩形图不绘制的形状仍参与分组。样例保留 6 行、地区提示和 CSV，并说明视觉编码的限制。 `channel/point/agg/shape/Weight` · `channel/area/agg/size/Region` · `channel/arc/agg/size/Region` · `channel/rect/agg/shape/Region` · [#603](https://github.com/Kanaries/graphic-walker/pull/603)
- [x] **32　堆叠与基线。** 线性数值轴上，居中堆叠以最大组总量的一半对齐。关闭堆叠时各系列独立计算，饼图的 47 和 28 不会被强制分摊整个圆周。 `stack/bar/center/Sales` · `stack/area/center/Sales` · `stack/arc/none/Sales` · [#638](https://github.com/Kanaries/graphic-walker/pull/638)
- [x] **33　日期标签、数值精度和语言。** 轴、表头和悬浮值使用统一的 ISO 周和显示时区。保留显式日期格式、数值有效位和中英日三种语言。 `boundary/iso_week` · `aggregate/variance` · [#574](https://github.com/Kanaries/graphic-walker/pull/574)
- [x] **34　不可见的降级。** 图表内显示具体的省略原因和恢复办法。编辑器支持键盘打开设置，查看器及隐藏设置的宿主只显示说明，展开说明不缩小导出图像。 `axes/area/agg/Cat/Rank` · [图表提示测试](../packages/graphic-walker/src/renderer/native/warnings.test.tsx) · [整图导出测试](../packages/graphic-walker/tests/e2e/worksheet-image-export.spec.ts) · [#661](https://github.com/Kanaries/graphic-walker/pull/661)

## 如何复测

1. 按[复现说明](../scripts/renderer-parity/README.md)准备依赖和生产构建，在对应提交的独立输出目录中运行 `node scripts/renderer-parity/run.mjs --check`，核对主矩阵和定向断言。
2. 运行浏览器扫描。复测 141 个历史输入时，在重建报告前按说明加载原来的 `review.json` 和 `inputs/`，并运行 `--replay`。完成像素检查后执行 `node scripts/renderer-parity/report.mjs --check`。检查图像数量，也要核对聚合结果、分组和悬浮值。像素检查确认旧图是否有可见数据，不要求两套引擎逐像素一致。
3. 对影响业务的图，打开实际编辑器，依次验证筛选、切图、点击明细、保存重开、图像和 CSV。宿主使用列式数据或远端计算服务时，核对发送的工作流、行数限制和返回值。

## 覆盖边界

本次优先验证常用图表和会改变分析结果的操作。没有穷举客户私有存档、所有远端计算实现、自定义主题、设备组合或超大画布。导出通过只说明生成了图像，具体读数和分组以定向断言与实际操作为准。跨版本迁移时还需留意空值和数字字符串的计算规则，旧发行版与同版 Vega-Lite 的结果可能不同。

### 实现入口

| 范围 | 入口 |
| --- | --- |
| 默认、拒绝与空图 | [路由](../packages/graphic-walker/src/renderer/route.ts) · [默认布局](../packages/graphic-walker/src/utils/save.ts) · [渲染器选择](../packages/graphic-walker/src/components/visualConfig/index.tsx) |
| 宿主和导入 | [默认值](../packages/graphic-walker/src/store/index.tsx) · [导入](../packages/graphic-walker/src/store/visualSpecStore.ts) · [填充缺失配置](../packages/graphic-walker/src/models/visSpecHistory.ts) · [查询状态](../packages/graphic-walker/src/renderer/hooks.ts) |
| 旧查询、折叠与通道 | [工作流](../packages/graphic-walker/src/utils/workflow.ts) · [折叠](../packages/graphic-walker/src/lib/op/fold.ts) · [编码](../packages/graphic-walker/src/vis/spec/encode.ts) · [可见字段](../packages/graphic-walker/src/models/visSpec.ts) |
| 新版字段、排序与渲染限制 | [适配器](../packages/graphic-walker/src/renderer/native/adapter.ts) · [查询编译](../packages/worksheet-renderer/src/compiler.ts) · [聚合筛选](../packages/graphic-walker/src/renderer/native/having.ts) |
| 分组、比例、路径与图例 | [数据模型](../packages/worksheet-renderer/src/model.ts) · [场景](../packages/worksheet-renderer/src/scene.ts) · [Vega 绘制后端](../packages/worksheet-renderer/src/vegaBackend.ts) |
| 宿主、提示与导出 | [入口](../packages/graphic-walker/src/renderer/index.tsx) · [提示与 CSV](../packages/graphic-walker/src/renderer/native/index.tsx) · [图像返回结构](../packages/graphic-walker/src/renderer/nativeHostExport.ts) · [旧版操作菜单](../packages/graphic-walker/src/vis/react-vega.tsx) |
