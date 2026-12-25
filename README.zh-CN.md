<img src="https://ch-resources.oss-cn-shanghai.aliyuncs.com/images/lang-icons/icon128px.png" width="22px" /> [English](./README.md) | 简体中文 | [日本語](./README.ja-JP.md)

![graphic-walker-banner](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/graphic-walker-banner202402.png)

# graphic-walker
![](https://img.shields.io/github/license/Kanaries/graphic-walker)
![](https://img.shields.io/npm/v/@kanaries/graphic-walker)
![](https://img.shields.io/github/actions/workflow/status/kanaries/graphic-walker/auto-build.yml)


Graphic Walker 是一个非常规的tableau的开源替代，它可以帮助数据科学家或分析师们使用简单的拖拉拽操作就可以探索数据并制作可视化图表。

##### 为什么是非常规的？

因为`graphic-walker`在诞生之初并不想作为一个重型的BI系统或应用。而是作为一个轻量级的可嵌入式的插件而开发的。将他集成在自己的应用中如同安装一个插件/组件一样简单。


##### 主要特性

+ 一个简单易用的只需拖拉拽即可生成可视化的图形交互界面。
+ 一个基于图形语法的可视化搭建系统，相比于传统的基于图表的搭建工具，能够更好的支持数据分析的场景，并在可视化探索中更加灵活。
+ 一个提供数据中异常模式的归因解释器（tableau数据解释器/salesforce einstein）。
+ 极其简单的嵌入方式，你可以像引入一个react组件一样简单的将graphic-walker嵌入到你的应用中。
+ graphic-walker将重型计算放入web-worker中，充分利用客户端算力，使得其可以支持纯客户端部署。
+ 可手写的图表描述文法（TerseSpec）：按字段名 + `agg(field)` 简写描述图表，经 `normalize()` 展开为完整图表。🆕

> Graphic Walker 是一个轻量级的可嵌入的可视化分析组件。 如果你对更未来的数据分析工具感兴趣，可以了解我们在做的另一个开源工具 [RATH](https://github.com/Kanaries/Rath), 一个增强分析BI应用，支持全自动的数据洞察发现，因果分析和智能可视化生成。


## 使用

首先，上传你的CSV文件，预览数据，并根据需求对数据的分析类型进行调整（列属于维度还是度量）

> 我们正在开发更多的数据源支持类型，欢迎在issue中提出你希望支持的数据源类型，或参与开发贡献。如果你是一位开发者，由于Graphic Walker可以被当做嵌入系统直接使用，所以你可以通过参数传递的方式为Graphic Walker直接传递数据源，这样就无需单独为gw适配您自己的数据源类型，而是直接与当前的系统集成。

![graphic walker dataset upload](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/gw-readme-202402%2Fgw-ds-import.png)

**数据列的识别规则**

Graphic Walker 会根据每一列的取值和列名判断它的类型：

- **缺失值**：在数值列和日期列中，空单元格以及 `NA`、`N/A`、`NaN`、`null`、`none`、`-` 等标记都视为缺失。缺失值不会被当作 0，求和与求平均时会跳过。
- **数值**：`1,234`、`$12.5`、`12%` 分别读取为 1234、12.5、12。
- **日期**：`01/02/2024` 默认按“月/日/年”读取；如果该列中有大于 12 的日，能看出是日在前，则按“日/月/年”读取。两种读法都成立时，预览页会给出提示，并可一键切换。
- **维度**：年份、0/1 标记、ID 和经纬度默认作为维度，因为对它们求和没有意义。带前导零的编码和很长的 ID 会保留为文本，不会丢失数字。

如果类型识别有误，可以在导入前点击预览表头中的字段类型图标进行修改。

当数据准备好后，点击确认按钮。进入分析界面。在分析界面的左侧，字段列表中列出来所有的可选字段类型，这些字段都来源于数据源中的列。你可以通过简单的拖拉拽来将他们拖入你想要的视觉通道中（如行、列、颜色、大小等）来通过可视化的方式分析他们。

![](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/gw-readme-202402%2Fgw-ui.png)


通过简单的拖拉拽来快速可视化你的数据并进行分析，对于度量，你可以自由的选择适合的聚合类型（如求和、平均等）。

![graphic walker bar chart](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/gw-readme-202402%2Fgw-bar01.png)

你可以调整标记类型来尝试不同的展示形式，如折线图等。

![graphic walker line chart](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/gw-readme-202402%2Fgw-line-02.png)


如果你想比对多个不同的度量，你可以将他们都拖到行或列中来创建拼接视图。这种视图可以将不同的度量平行的展示来获得更清晰的视觉比对。

![graphic walker area chart](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/gw-readme-202402%2Fgw-area.png)


你也可以为一张图表拖入额外的维度作为行或列，这样可以生成分面视图：根据维度的不同成员值将视图划分为若干的子视图，以方便更清晰的比对不同维度成员的表现情况。

![graphic walker scatter chart](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/gw-readme-202402%2Fgw-scatter.png)

当你完成探索，可以选择将结果导出到文件，这样你下次在分析时，可以快速的导入之前分析的结果。

有时你可能会有更深的问题，比如为什么12月份的销量会高，等等。

下面是一个例子，在共享单车数据集中，为什么注册用户在1月份的租用量会低于预期。数据解释器会给出潜在的解释（比如一月份的假期占比高）

![](https://docs-us.oss-us-west-1.aliyuncs.com/images/graphic-walker/explain-data-start.png)

![](https://docs-us.oss-us-west-1.aliyuncs.com/images/graphic-walker/explain-data-result.png)

## 部署


如果你想将graphic-walker作为分析工具直接使用，那可以使用我们为你构建好的在线版本。[点击这里](https://graphic-walker.kanaries.net)

如果你是一位工程师，想要继承graphic-walker，可以根据情况选择适合你的方式
### 方法一：作为独立应用使用

按照应用的构建步骤依次执行。

```bash
yarn install

yarn workspace @kanaries/graphic-walker build:app
```

###  方法二：作为嵌入模块使用

#### 在React中使用

`graphic-walker`提供了非常简单易用的集成方式，你只需要像引入react组件一样，将其引入，即可立即开始使用。

```bash
yarn add @kanaries/graphic-walker

# or

npm i --save @kanaries/graphic-walker
```

在你的React App中：
```typescript
import { GraphicWalker } from '@kanaries/graphic-walker';

const YourEmbeddingApp: React.FC = props => {
    const { data, fields } = props;
    return <GraphicWalker
        data={data}
        fields={fields}
        spec={graphicWalkerSpec}
        i18nLang={langStore.lang}
    />
}

export default YourEmbeddingApp;
```

如果你已经有了一个GraphicWalker图表的配置，那么你可以使用`PureRenderer`来渲染它，从而可以只显示图表而不包含控制和工具的UI
```typescript
import { PureRenderer } from '@kanaries/graphic-walker';

const YourChart: React.FC = props => {
    const { rawData, visualState, visualConfig } = props;
    return <GraphicWalker
        rawData={rawData}
        visualState={visualState}
        visualConfig={visualConfig}
    />
}

export default YourChart;
```

#### 在Vue3中使用

虽然`graphic-walker`是一个React组件，但我们还是可以通过一些技巧在Vue3中使用它，比如利用`veaury`。

首先安装`graphic-walker`：
```bash
yarn add @kanaries/graphic-walker

# or

npm i --save @kanaries/graphic-walker
```
然后安装必须的支持：
```bash
npm i veaury -S
```

在你的Vue3 App中创建组件：
```vue
<script setup lang="ts">
    import { applyPureReactInVue } from 'veaury'
    import { GraphicWalker } from '@kanaries/graphic-walker'

    const VueGraphicWalker = applyPureReactInVue(GraphicWalker)
</script>
<template>
    <VueGraphicWalker i18nLang="zh-CN" />
</template>
```

完成。

### 大数据集

Graphic Walker 会把较大的数据按列保存在同一个 web worker 中，所有查询都由它完成。内存占用超过 256 MB 后，worker 会在页面打开期间把一部分数据转存到 IndexedDB。无需任何配置，以下数据会自动使用这种方式：

- 在 `DataSourceSegmentComponent` 中通过**创建数据集**打开的 8 MB 及以上的 CSV 或 JSON 文件，页面不会持有它们的全部行数据。如果你使用自己实现的 data source provider，它需要提供 `addDataset` 方法。
- 导入到本包自带 data source provider 的 8 MB 及以上的 Graphic Walker 文件，其中较小的数据集仍会成为普通的行数据，没有 `$schema` 的旧格式文件则全部成为行数据。
- 单元格数（行数 × 字段数）达到 200,000 的行数组，无论是作为 `data` 传入，还是传给 `getComputation`。

在自己的代码中打开文件，可以使用 `openFileDataset`：

```tsx
import { createRoot } from 'react-dom/client';
import { GraphicWalker, openFileDataset } from '@kanaries/graphic-walker';

async function exploreFile(file: File, container: HTMLElement) {
    const dataset = await openFileDataset(file, { format: 'csv' }); // or 'json'
    const root = createRoot(container);
    root.render(<GraphicWalker fields={dataset.meta} computation={dataset.computation} />);

    // 不再需要数据时调用，释放内存和磁盘空间。
    return () => {
        root.unmount();
        dataset.dispose();
    };
}
```

`openFileDataset` 还支持 `encoding`（CSV 文件的编码）、`onProgress` 回调和用于取消的 `signal`。worker 无法启动时，它会以 `EngineUnavailableError` 拒绝；对已释放的数据集发起查询，会以 `DatasetClosedError` 拒绝。`dataset.notices` 列出各列中不确定的地方，例如既可能是月/日也可能是日/月的日期。`dataset.readAs({ [fid]: { semanticType, dateOrder } })` 会按你选择的类型重新读取文件，并返回一个新的数据集。

需要注意的限制：

- 对从文件打开的数据集，结果超过 500 万个单元格的查询会被拒绝。请先聚合、筛选或设置行数上限。
- 为了发现对行数组的原地修改，对大数组的每次查询都会检查数组长度，以及均匀分布的最多 512 行的值。其他修改不会被发现，所以修改后请传入新数组，或使用 `getComputation(rows, { engine: 'rows' })`。`engine` 默认为 `'auto'`；设为 `'columnar'` 时，小数组也会按列计算。
- `createMemoryProvider()` 的 `exportData()` 不包含大数据集（按列保存的数据集）的行数据，`onExportFile()` 则包含全部内容。出于同样的原因，`createLocalStorageProvider()` 不会为下次访问保留这些行数据。
- 如果页面设置了 Content Security Policy，需要允许 `blob:` worker（`worker-src blob:`），这与 Graphic Walker 的其他 worker 相同。

### TerseSpec：可手写的图表描述文法 🆕

Graphic Walker 内部存储图表使用的是一种冗长的、面向机器的规范格式（`IChart`）：字段带生成的 id，每个通道、字段池、布局项都是显式的。**TerseSpec** 是叠在它上面的一层可手写文法——按字段*名*引用，由 `normalize()` 展开为任何组件都能接受的完整图表：

```typescript
import { GraphicRenderer, normalize } from '@kanaries/graphic-walker';

const YourChart = ({ data, fields }) => {
    const chart = normalize(
        {
            mark: 'bar',
            x: 'Manufacturer',
            y: 'mean(Price_in_thousands)',
            color: 'Vehicle_type',
        },
        fields
    );
    return <GraphicRenderer data={data} fields={fields} chart={[chart]} />;
};
```

文法速览：

| 语法 | 含义 |
| --- | --- |
| `"x": "Manufacturer"` | 按字段名引用 |
| `"y": "mean(Price_in_thousands)"` | 聚合简写：`sum` / `mean` / `count` / `median` / `min` / `max` / `variance` / `stdev` |
| `"x": "fid:col_0_64"` | `fid:` 前缀绕过按名解析 |
| `{ "field", "aggregate", "sort", "timeUnit" }` | 通道级选项的对象形式；`timeUnit` 是真正的查询级日期钻取 |
| `"computed": [{ "name", "expr" \| "bin" \| "log" }]` | 内联计算字段；`expr` 里的字段引用需加引号，如 `'"Horsepower" / "Curb_weight"'` |
| `"filters": [{ "field", "oneOf" \| "notIn" \| "range" \| "timeRange" }]` | 行过滤；`timeRange` 只接受 epoch 毫秒 |
| `"aggregate": false` / `"stack"` / `"limit"` / `"sort"` | 图表级开关 |
| `"config"` / `"layout"` | canonical 直通逃生舱，最后合并、优先级最高 |

`normalize(input, fields)` 是统一入口：除 TerseSpec 外也接受完整图表、部分图表、旧版持久化格式与 Vega-Lite 风格输入，始终返回带 `$schema` 的完整 `IChart`，并顺带校验计算字段引用——未知字段名会快速报错并附近似候选。

TerseSpec 只用于书写。持久化与导入导出仍使用 canonical 格式，已保存的图表不受任何影响。

👉 在 [playground](https://graphic-walker.kanaries.net/examples/TerseSpec) 里试玩交互式文法示例；完整契约见 [docs/terse-spec-design.md](./docs/terse-spec-design.md)；JSON Schema：`https://graphic-walker.kanaries.net/tersespec_v1.json`。

### 本地测试
```bash
# packages/graphic-walker
npm run dev
```


## I18n 多语言支持

GraphicWalker 现在支持 _英语_ (as `"en"` or `"en-US"`) and _中文_ (as `"zh"` or `"zh-CN"`) 。其内置了多语言模块，你可以简单的通过一个语言参数来控制整个组件界面展示的语言`props.i18nLang`。具体实现可以参考下面的案例

```typescript
const YourApp = props => {
    // ...

    const curLang = /* 这里是你的语言标签 */;

    return <GraphicWalker
        data={data}
        fields={fields}
        i18nLang={curLang}
    />
}
```

### 自定义语言

如果你想要自定义组件的语言标签，可以按照对应的标签结构传入一个你的语言配置项`props.i18nResources`。如下所示

```typescript
const yourResources = {
    'de-DE': {
        'key': 'value',
        ...
    },
    'fr-FR': {
        ...
    },
};

const YourApp = props => {
    // ...

    const curLang = /* get your i18n language */;

    return <GraphicWalker
        data={data}
        fields={fields}
        i18nLang={curLang}
        i18nResources={yourResources}
    />
}
```

`graphic-walker` 使用了 `react-i18next`作为多语言模块，其是基于`i18next`实现的，所以建议参考其文档[格式](https://www.i18next.com/misc/json-format)。或者你也可以fork或clone此项目后，直接怼
GraphicWalker uses `react-i18next` to support i18n, which is based on `i18next`, so your translation resources `/locales/en-US.json`进行复制并修改。

## LICENSE

请参考 [LICENSE](./LICENSE) 和 [LICENSE2](./LICENSE2) 文件.
