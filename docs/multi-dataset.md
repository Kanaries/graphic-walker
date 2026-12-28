# Multi-dataset charts in Graphic Walker 0.7

Graphic Walker requires React and React DOM 19 or later. A single array of rows and fields without a dataset keep their existing query shape. For a chart with several sources, give each field a dataset ID and describe the foreign keys between tables.

```tsx
import { GraphicWalker, type IMutField } from '@kanaries/graphic-walker';

const fields: IMutField[] = [
    { dataset: 'customers', fid: 'id', analyticType: 'dimension', semanticType: 'nominal' },
    { dataset: 'customers', fid: 'name', analyticType: 'dimension', semanticType: 'nominal' },
    { dataset: 'orders', fid: 'customer', analyticType: 'dimension', semanticType: 'nominal',
      foreign: { dataset: 'customers', fid: 'id' } },
    { dataset: 'orders', fid: 'name', analyticType: 'dimension', semanticType: 'nominal' },
    { dataset: 'orders', fid: 'total', analyticType: 'measure', semanticType: 'quantitative' },
];

const data = {
    customers: [{ id: 1, name: 'Jo' }],
    orders: [{ customer: 1, name: 'Figs', total: 10 }, { customer: 1, name: 'Figs', total: 20 }],
};

export function Purchases() {
    return <GraphicWalker fields={fields} data={data}
        datasetNames={{ customers: 'Customers', orders: 'Orders' }}
        defaultUIConfig={{ panels: { autoViz: { expanded: false } } }} />;
}
```

Place both name fields on Rows and total on Columns. The result is Jo, Figs, 30. To define a relationship interactively, use **Link field to** on the source key and pick the target table and field. The Data tab and TableWalker show one source at a time.

## Remote computation

Pass `computation` in place of `data`. Each named query includes `datasets`. For a multi-source query, execute the leading `join` step before the other steps. Each inner join uses a pair of keys with `dataset`, `field` and `as`. Qualify the columns of each input as `alias.fid` using the supplied aliases. Return the output keys requested by the view, including aggregate aliases. A query using just one table keeps its column names. A remote service must authorize every requested source and field.

Use `getFieldIdentifier(field)` to compare fields and match the first argument of `onMetaChange`. Named fields use the JSON encoding of `[originalFid ?? fid, dataset]`. Unnamed fields retain the original ID. Saved `joinPath` entries point from the field's table toward the logical base. When absent, the planner uses the shortest available foreign-key path. For ambiguous relationships, supply an explicit path on the encoding. A missing link prevents the query.

## Save and reopen

```ts
import { DEFAULT_DATASET, chartToQuery, type VizSpecStore } from '@kanaries/graphic-walker';

function save(store: VizSpecStore) {
    const { workflow, datasets, limit } = store.query;
    return {
        chart: store.currentVis,
        rawFields: store.meta,
        workflow,
        limit,
        joinIdList: datasets.filter((id) => id !== DEFAULT_DATASET),
    };
}
```

Persist the chart, metadata and any display names together. To reopen, call `store.setMeta(rawFields)` followed by `store.importCode([chart])` or pass the fields and chart props. Generate a query without a store using `chartToQuery(chart)`. Handle errors before committing a save so a missing relationship leaves the editable chart intact.

For hosts migrating from the earlier multi-dataset branch, replace reads of the query object on `store.workflow` with `store.query`. The mainline `store.workflow` remains a step array. The new `IDatasetQuery` always includes a dataset list. General `IDataQueryPayload` allows unnamed and auxiliary queries without it. Group requests with `(payload.datasets ?? [DEFAULT_DATASET]).slice().sort()`. Keep the entire workflow when batching. Exhaustive switches over workflow steps should handle `join`.

The local implementation supports inner equality joins. For large joins, use a remote computation. SQL computed fields should reference columns in their own dataset. The dataset map expects stable, unguarded field keys.
