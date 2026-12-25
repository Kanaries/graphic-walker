<img src="https://ch-resources.oss-cn-shanghai.aliyuncs.com/images/lang-icons/icon128px.png" width="22px" /> [English](./README.md) | [简体中文](./README.zh-CN.md) | 日本語

![graphic-walker-banner](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/graphic-walker-banner202402.png)

# graphic-walker
![](https://img.shields.io/github/license/Kanaries/graphic-walker?style=flat-square)
![](https://img.shields.io/npm/v/@kanaries/graphic-walker?style=flat-square)
![](https://img.shields.io/github/actions/workflow/status/kanaries/graphic-walker/auto-build.yml?style=flat-square)
[![](https://img.shields.io/twitter/follow/kanaries_data?style=social)](https://twitter.com/kanaries_data)
[![](https://img.shields.io/discord/987366424634884096?color=%237289da&label=Discord&logo=discord&logoColor=white&style=flat-square)](https://discord.gg/WWHraZ8SeV)
[![](https://img.shields.io/badge/YouTube-red?style=flat-square&logo=youtube&logoColor=white)](https://www.youtube.com/@kanaries_data)
[![](https://img.shields.io/badge/Medium-grey?style=flat-square&logo=medium&logoColor=white)](https://medium.com/@observedobserver)
[![](https://img.shields.io/badge/LinkedIn-blue?style=flat-square&logo=linkedin&logoColor=white)](https://www.linkedin.com/company/kanaries-data/)

Graphic Walker は Tableau と異なる形で仕組みされて、Tableau のオープンソースの代用品です。簡単なドラッグ・アンド・ドロップ操作でデータ分析と可視化を実現します。データサイエンティストの分析需要を支援する機能を備えています。

#### Tableau との違い

Graphic Walker は React コンポーネントの形で、プラグインとして Web アプリに簡単に埋め込めます。Tableau と違って、Graphic Walker は豊かな機能でできているのではなく、基本の機能を簡単に使用できるようにデザインされている軽量なツールです。Graphic Walker を React アプリに埋め込むことは非常に簡単です ！

#### 主な機能

+ 使いやすいインタラクション。簡単な手順でデータの分析と可視化を完成できます。
+ Grammar of graphics に基づく [vega-lite](https://vega.github.io/vega-lite/) で実現する可視化。
+ データの中のパターンと期待はずれの値になったマークを解釈する情報の生成。
+ WebWorker の使用によって純粋なフロントエンドとして埋め込める高い拡張性。

> Graphic Walker は軽量なコンポーネントです。もしより多くの機能がお望みなら、同じくわたしたちのチームで開発した [RATH](https://github.com/Kanaries/Rath) という拡張分析エンジンを使い、自動的なパターン発見、洞察探索、因果分析など多様な機能が備えるツールをご覧ください。

## 手順

最初は、分析したいデータを CSV ファイルとして導入します。データを確認する際に、各列どれがディメンションか、どれがメジャーかを決めます。

> 導入できるデータソースの種類を増やす予定がありますので、追加をご希望する方は気軽に私たちに連絡または issue で教えてください。開発者には、直接にデータを props として Graphic Walker に入力することができます。[Rath](https://github.com/Kanaries/Rath) はその方法で、多くのデータソースをサポートします。また、[Rath](https://github.com/Kanaries/Rath) でデータを導入してセーブするファイルを Graphic Walker に取り込むこともできます。Graphic Walker で導入できないデータを [Rath](https://github.com/Kanaries/Rath) で処理したり、変換したりしてから Graphic Walker で分析する選択肢もあります。

![graphic walker dataset upload](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/gw-readme-202402%2Fgw-ds-import.png)

**列の読み込みルール**

Graphic Walker は、各列の値と列名から型を判定します。

- **欠損値**：数値列と日付列では、空のセルと `NA`、`N/A`、`NaN`、`null`、`none`、`-` などの表記を欠損値として扱います。0 とは見なさず、合計や平均の計算から除外します。
- **数値**：`1,234`、`$12.5`、`12%` は、それぞれ 1234、12.5、12 として読み込みます。
- **日付**：`01/02/2024` は「月/日/年」として読み込みます。ただし、12 より大きい日が列に含まれ、日が先だと分かる場合は「日/月/年」になります。どちらにも読める場合は、プレビューに表示され、その場で切り替えられます。
- **ディメンション**：年、0/1 のフラグ、ID、緯度・経度は、合計しても意味がないため、最初からディメンションになります。先頭にゼロが付くコードや非常に長い ID は、桁が失われないようテキストのまま保持します。

型が正しくない場合は、インポート前にプレビューの表ヘッダーにある型アイコンをクリックして修正できます。

確認が完了したら、『Submit』をクリックしましょう。データの各ディメンションとメジャーは左のリストに表示されます。それらをその右側のスペース（行、列、色、不透明度など）にドロップしたら、可視化が生成します。

![](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/gw-readme-202402%2Fgw-ui.png)


メジャーには、合計、平均、個数などの統計関数が利用できます。

![graphic walker bar chart](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/gw-readme-202402%2Fgw-bar01.png)


マークを設置して、グラフを別種類、例えば折れ線グラフに変更しましょう。

![graphic walker line chart](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/gw-readme-202402%2Fgw-line-02.png)


多数のメジャーを比較するために、行や列の空欄に複数のメジャーを入れましょう。

![graphic walker area chart](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/gw-readme-202402%2Fgw-area.png)

Tableau に似ていて、複数のディメンションを行や列に設置したら、複数のグラフが生成されます。

![graphic walker scatter chart](https://pub-8e7aa5bf51e049199c78b4bc744533f8.r2.dev/gw-readme-202402%2Fgw-scatter.png)

Graphic Walker は編集した結果をファイルとして保存することができます。今回の分析を続けたい時または結果を残したい時は、セーブ・アンド・ロード機能を利用しましょう。

データを探索する時に気になるとこがあったら、インサイト機能を使って補助情報をチェックしてみましょう。

例えば、bike sharing データセットを分析するとき、１月の登録者の利用数が期待された値よりあきらかに低いということに気付きました。マークをクリックしてインサイト機能を使ってみよう。

![](https://docs-us.oss-us-west-1.aliyuncs.com/images/graphic-walker/explain-data-start.png)

インサイト機能が提供した情報によると、１月には就業日の数が平均より少ないとのことです。

![](https://docs-us.oss-us-west-1.aliyuncs.com/images/graphic-walker/explain-data-result.png)

## デプロイ

デプロイより、今すぐ試すことをご希望する方は、オンラインバージョンをご利用ください：[Graphic Walker Online](https://graphic-walker.kanaries.net)

### 方法１：本リポジトリを配置

```bash
yarn install

yarn workspace @kanaries/graphic-walker build
```

### 方法２：あなたの Web アプリに実装 

Graphic Walker の埋め込みは非常に簡単です。まずはインストールです。

```bash
yarn add @kanaries/graphic-walker

# or

npm i --save @kanaries/graphic-walker
```

あなたの React アプリで：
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

もし Graphic Walker のコンフィグがある場合、`PureRenderer` コンポーネントを使ってコントロール UI なしのチャートを表示できます。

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

### 大規模データセット

Graphic Walker は大きなデータを 1 つの Web Worker の中に列単位で保持し、すべてのクエリをそこで計算します。メモリ使用量が 256 MB を超えると、ページを開いている間、Worker はデータの一部を IndexedDB に移します。設定は不要で、次のデータに自動的に適用されます：

- `DataSourceSegmentComponent` の**データセットを作成**から開いた 8 MB 以上の CSV・JSON ファイル。ページがすべての行データを保持することはありません。独自の data source provider を使う場合は、`addDataset` メソッドが必要です。
- 本パッケージの data source provider にインポートした 8 MB 以上の Graphic Walker ファイル。その中の小さなデータセットは通常の行データになります。`$schema` のない旧形式のファイルでは、すべてのデータセットが行データになります。
- セル数（行数 × フィールド数）が 200,000 以上の行の配列。`data` として渡した場合も、`getComputation` に渡した場合も対象です。

自分のコードからファイルを開くには、`openFileDataset` を使います：

```tsx
import { createRoot } from 'react-dom/client';
import { GraphicWalker, openFileDataset } from '@kanaries/graphic-walker';

async function exploreFile(file: File, container: HTMLElement) {
    const dataset = await openFileDataset(file, { format: 'csv' }); // or 'json'
    const root = createRoot(container);
    root.render(<GraphicWalker fields={dataset.meta} computation={dataset.computation} />);

    // データが不要になったら呼び出し、メモリとディスク領域を解放します。
    return () => {
        root.unmount();
        dataset.dispose();
    };
}
```

`openFileDataset` には、CSV ファイルの `encoding`、`onProgress` コールバック、中断用の `signal` も渡せます。Worker を起動できない場合は `EngineUnavailableError` で、解放済みのデータセットへのクエリは `DatasetClosedError` で reject されます。`dataset.notices` には、月/日とも日/月とも読める日付など、列について確認が必要な点が入ります。`dataset.readAs({ [fid]: { semanticType, dateOrder } })` は、指定した型でファイルを読み直し、新しいデータセットを返します。

次の制限があります：

- ファイルから開いたデータセットでは、結果が 500 万セルを超えるクエリは拒否されます。集計やフィルターを使うか、行数の上限を設定してください。
- 配列を直接書き換えた場合に備えて、大きな配列へのクエリは毎回、配列の長さと、全体から均等に選んだ最大 512 行の値を確認します。それ以外の変更は検出されないため、変更後は新しい配列を渡すか、`getComputation(rows, { engine: 'rows' })` を使ってください。`engine` の既定値は `'auto'` です。`'columnar'` にすると、小さな配列も列単位で計算します。
- `createMemoryProvider()` の `exportData()` には、大規模データセット（列単位で保持しているもの）の行データは含まれません。`onExportFile()` にはすべてが含まれます。同じ理由で、`createLocalStorageProvider()` はこれらの行データを次回の訪問まで保持しません。
- ページに Content Security Policy を設定している場合は、Graphic Walker の他の Worker と同じく、`blob:` の Worker を許可する必要があります（`worker-src blob:`）。

### TerseSpec：手書きできるチャート記述文法 🆕

Graphic Walker が内部で保存するチャート仕様（`IChart`）は、生成された id や明示的なチャネル・レイアウト項目を持つ、機械向けの冗長な形式です。**TerseSpec** はその上に載る手書き用の文法で、フィールドを*名前*で参照し、`normalize()` がどのコンポーネントでも受け付けられる完全なチャートに展開します：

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

集計ショートハンド（`mean(...)` など）、インライン計算フィールド（`computed`）、行フィルタ（`filters`）、クエリレベルの日付ドリル（`timeUnit`）などをサポートします。TerseSpec は記述専用であり、永続化とエクスポート／インポートは従来どおり canonical 形式を使うため、保存済みのチャートには一切影響しません。

👉 [playground](https://graphic-walker.kanaries.net/examples/TerseSpec) で対話的な文法サンプルを試せます。詳細な仕様は [docs/terse-spec-design.md](./docs/terse-spec-design.md) を参照してください。

### ローカルに試す (dev mode)
```bash
# packages/graphic-walker
npm run dev
```

## オープンソースコミュニティに共有
> もし [graphic walker](https://github.com/Kanaries/graphic-walker) がよいと思ったら、ぜひオープンソースコミュニティにご意見をシェアしてください。

[![GitHub Repo stars](https://img.shields.io/badge/share%20on-twitter-03A9F4?style=flat-square&logo=twitter)](https://twitter.com/share?url=https://github.com/Kanaries/graphic-walker&text=Graphic-Walker:%20A%20different%20type%20of%20open-source%20alternative%20to%20Tableau)
[![GitHub Repo stars](https://img.shields.io/badge/share%20on-facebook-1976D2?style=flat-square&logo=facebook)](https://www.facebook.com/sharer/sharer.php?u=https://github.com/Kanaries/graphic-walker)
[![GitHub Repo stars](https://img.shields.io/badge/share%20on-linkedin-3949AB?style=flat-square&logo=linkedin)](https://www.linkedin.com/shareArticle?url=https://github.com/Kanaries/graphic-walker&title=Graphic-Walker:%20A%20different%20type%20of%20open-source%20alternative%20to%20Tableau)
[![GitHub Repo stars](https://img.shields.io/badge/share%20on-hacker%20news-orange?style=flat-square&logo=ycombinator)](https://news.ycombinator.com/submitlink?u=https://github.com/Kanaries/graphic-walker)
[![GitHub Repo stars](https://img.shields.io/badge/share%20on-reddit-red?style=flat-square&logo=reddit)](https://reddit.com/submit?url=https://github.com/Kanaries/graphic-walker&title=Graphic-Walker:%20A%20different%20type%20of%20open-source%20alternative%20to%20Tableau)


## 多言語サポート

Graphic Walker は現在_英語_（コード `"en"` または `"en-US"`）と中国語（コード `"zh"` または `"zh-CN"`）を完全にサポートします。以下のように `props.i18nLang` で指定した言語が設置できます：

```typescript
const YourApp = props => {
    // ...

    const curLang = /* get your i18n language */;

    return <GraphicWalker
        data={data}
        fields={fields}
        i18nLang={curLang}
    />
}
```

### 多言語インタフェース

もしいまだにサポートされていない言語を使いたいなら、Graphic Walker はリソースを JSON として読み取ることができます。開発者は
 Graphic Walker のソースコードを変更する必要なく、多言語データを入力することで他の言語を使えます。以下のように、`props.i18nResources` を設置します。

```typescript
const yourResources = {
    'ja-JP': {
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

Graphic Walker は `i18next` に基づく `react-i18next` を使用します。多言語インタフェースについては[こちら](https://www.i18next.com/misc/json-format)で参照しましょう。また、本リポジトリにある `/locales/en-US.json` を参照して翻訳を始めることもおすすめです。

## API

Graphic Walker Props interface

```ts
export interface IGWProps {
	data?: IRow[];
	fields?: IMutField[];
	spec?: Specification;
	i18nLang?: string;
	i18nResources?: { [lang: string]: Record<string, string | any> };
	keepAlive?: boolean;
}
```

関数

+ `data`, type `Array<{[key: string]: any}>`, key-value オブジェクトの配列。
+ `fields`, type [IMutField](./packages/graphic-walker/src/interfaces.ts). 列の配列。
+ `spec`, type [Specification](./packages/graphic-walker/src/interfaces.ts). 可視化の配置データ。
+ `i18nLang`, type `string`. 言語コード。
+ `i18nResources` 多言語データ。
+ `keepAlive`, type `boolean`. `true` に設置したら、Graphic Walker はコンポーネントが削除されても、また使う必要のあるデータをセーブします。

## つづく

Graphic Walker は主に基本的な分析任務をサポートします。複雑なデータを分析するには、少し足りない部分があるかも知れません。その時に [Rath](https://github.com/Kanaries/Rath) がおすすめです。

## LICENSE

Please refer to [LICENSE](./LICENSE) and [LICENSE2](./LICENSE2) file.