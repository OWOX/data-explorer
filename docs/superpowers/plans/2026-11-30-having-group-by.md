# Charts follow the grid's metric filters with `havingGroupBy`

**Goal.** Charts keep the groups the grid's metric filters let through in one read per chart. Each chart read carries the grid's metric filters plus `havingGroupBy` (the grid's grouping), and OWOX 0.46.0 checks the filters at that grouping. The two-step workaround in `src/charts/havingKeys.ts` (read the passing keys, then send an `in` rule) goes away.

**Spec.** No separate spec file. The authority is the OWOX docs for `havingGroupBy` (owox-data-marts `docs/api/api-client.md` at commit 8018e7e43, PR OWOX/owox-data-marts#1940, issue #1921). The rules that matter here:

1. `havingGroupBy: { column: string[]; dateTrunc?: DateTruncRule[] }`. OWOX finds the groups of that grouping that pass the read's metric filters (with the read's WHERE filters and slices applied), keeps their rows, and groups the kept rows by the read's own columns.
2. Every metric filter of the read moves to that grouping. The read's own query has no HAVING left. A metric filter is a rule with `function`, or a rule on an aggregate-level calculated field (no `function`).
3. A rule with `function` still needs its `(column, function)` pair in the read's own `aggregation` (backend error `HAVING_FILTER_NOT_AGGREGATED`). A rule on an aggregate-level calculated field needs no aggregation and no `column` entry.
4. A key can be a native column, a visible joined column (`<alias path>__<field>`), or a row-level calculated field of the main mart. It does not have to be in the read's `column` list. An aggregate-level calculated field key, a joined calculated field key and an ARRAY/STRUCT/JSON/GEOGRAPHY key are rejected. An empty `column` list checks the filters on the total.
5. The read's own `dateTrunc` does not apply to the grouping; buckets go in `havingGroupBy.dateTrunc`, one rule per key.
6. The read must have a metric filter, or OWOX answers `HAVING_GROUP_BY_REQUIRES_METRIC_FILTER`. Never send `havingGroupBy` without one.
7. A `NULL` key matches a `NULL` key. A read with no grouping columns returns one row with `NULL` metrics (COUNT 0) when no group passes. Run totals count only the kept rows.
8. A server older than 0.46.0 ignores the parameter silently. The user confirmed the hosted server runs 0.46.0+ and no self-hosted install uses this plugin.

**Global constraints.**

1. `@owox/plugin-sdk` goes from `^0.45.0` to `^0.46.0` (its `@owox/api-client@0.46.0` encodes `havingGroupBy` as base64url JSON). Update `package-lock.json` with `npm install`.
2. Tests: Vitest capped at 4 threads: `npx vitest run --poolOptions.threads.maxThreads=4 <files>`. Never run tests unbounded.
3. Code comments follow the repo's style: one plain sentence of why, no em dashes in new text.
4. Charts must match the table's data (team rule): a chart never silently shows groups the grid filtered out. Where a chart read cannot carry the grid's metric filters, it says so, never draws unfiltered numbers silently.
5. No changes to `owox-data-marts`.
6. Commit after each task on branch `feat/having-group-by`. Do not push.

## Task 1: the `Having` value and how a chart read carries it

Files: `package.json`, `package-lock.json`, `src/sdk/types.ts`, new `src/charts/having.ts`, new `src/charts/having.test.ts`, `src/charts/useChartQuery.ts`, `src/charts/useChartQuery.test.tsx`.

1. Bump `@owox/plugin-sdk` to `^0.46.0`. Add to `TraverseOptions` in `src/sdk/types.ts`: `havingGroupBy?: { column: string[]; dateTrunc?: DateTruncRule[] };` with a one-line doc comment (grouping at which the metric filters are checked; needs OWOX 0.46.0).
2. New `src/charts/having.ts`:
   - `export type Having = { filters: TraverseFilter[]; grain: { column: string[]; dateTrunc?: DateTruncRule[] } };` where `filters` holds only metric filters (rules with `function`, and rules with no `function` on an aggregate-level calculated field).
   - `export function havingOf(schema, shown, agg, filters, slices): Having | { kind: 'unsupported' } | null`. Build the grid's own rows query with `buildRowQuery(schema, shown, filters, 0, [], agg, slices)` (same call as `keysPlan` does today in `src/charts/havingKeys.ts`, so the list of filters matches what the grid sends). Metric filters = rules of `q.filter` with `function`, plus rules without `function` whose column is a calculated metric (`isCalculatedMetric`). None: return `null`. Grain `column` = `q.column` minus calculated metrics minus columns that have an aggregation rule in `q.aggregation`. Grain `dateTrunc` = the rules of `q.dateTrunc` whose column is in the grain (omit the key when empty). This holds for an ungrouped grid too: the backend groups by every selected column when only an aggregate calculated field is filtered. Return `{ kind: 'unsupported' }` when a grain key is a joined calculated field (check how `Field` marks one: `joined` plus a calculated flag; read `src/model/types.ts` and the schema builder) or its `category` is not groupable (the backend's `other` class; see `src/model/types.ts` for the category names).
   - `export function withHaving(o: TraverseOptions, h: Having): TraverseOptions | HavingConflict`. Result: `o` plus `filter: [...(o.filter ?? []), ...h.filters]`, plus each `{ column, function }` pair of `h.filters` that `o.aggregation` lacks appended to the END of `o.aggregation` (order matters: a sort on a column sorts by its first function), plus the column of each appended pair added to `o.column` if missing, plus `havingGroupBy: h.grain`. A read with no `column` list and only `uniqueCount` (a records count) is fine: it gains the column and the aggregation, and stays one total row. Conflict (`{ kind: 'conflict'; column: string }`): a metric filter with `function` names a column that the read uses as a key (in `o.column` with no aggregation rule in `o.aggregation`, or in `o.dateTrunc`), because adding the aggregation would turn the chart's dimension into a metric. Also a conflict when `o.filter` already holds a rule with `function` (the read's own HAVING would move to the grid's grouping; see Task 2 for the Sankey).
   - `export class HavingConflictError extends Error` with message: `This chart can't apply the table's filter on <column label or name>: the chart groups by that column.` Use the plain column name; no schema lookup needed.
3. `src/charts/useChartQuery.ts`: add a React context `HavingContext` (default `null`, type `Having | null`), exported with a provider component or the context itself. `useChartQuery` reads it and applies `withHaving` to `options` and to `reuse` before computing keys. On a conflict, the hook sends nothing and returns `{ rows: null, error: new HavingConflictError(...), loading: false, held: false, retry }` (keep the error object stable per key with `useMemo` so renders do not loop). The cache key and `partsOf` must see the final options, so two reads with different `havingGroupBy` never share a cache entry (`partsOf` keeps `filter` and `havingGroupBy` in `rest`, which is compared exactly; check `src/charts/answers.ts` and add a test that a cached read without `havingGroupBy` does not answer one with it).
4. Tests in `src/charts/having.test.ts` (pure functions):
   - `havingOf`: one grid key; two grid keys (e.g. `status`, `country`); a date key bucketed by MONTH lands in `grain.dateTrunc`; a calculated-metric rule with no function counts as a metric filter and does not add an aggregation; no metric filter gives `null`; an ungrouped grid with only a calculated-metric rule gives a grain of every shown non-metric column; a joined calculated key gives `unsupported`.
   - `withHaving`: appends pairs at the end of `aggregation`; adds a missing column; does not duplicate a pair the read already has; records count read (no `column`, `uniqueCount: ['']`) gains column and aggregation and `havingGroupBy`; conflict when the read groups by the filter's column; conflict when the read carries its own `function` rule.
5. Tests in `src/charts/useChartQuery.test.tsx` (the existing file's mock `ctx`): with the context set, `traverseData` receives `havingGroupBy` equal to the grain for a two-column grain, and the metric filters; a conflict sends no read and returns the error; no context sends the options unchanged.

## Task 2: wire it into the grid and delete the workaround

Files: `src/ui/explorer/MartGrid.tsx`, `src/charts/ChartsBody.tsx`, `src/charts/queries.ts`, `src/charts/kinds/sankey.tsx` (only if needed), delete `src/charts/havingKeys.ts` and `src/charts/havingKeys.test.ts`, update `src/charts/charts-body.test.tsx` and any other test that imports from `havingKeys` or uses the `gate` / `havingNote` props. Docs: replace references to `havingKeys.ts` in `docs/` only where they describe current behaviour (`grep -rn havingKeys docs src`); old dated plans stay as they are.

1. `MartGrid.tsx`: replace `keysPlan` / `useHavingKeys` / `keyField` / `usesKeysNow` / the `having.rule` filter with `const having = useMemo(() => havingOf(schema, shown, gridAgg, Object.values(filters), Object.values(slices)), [...])`. `chartFilter` becomes `traverseFilters` again (no `in` rule). Pass `having` to `ChartsBody` as a prop. `hasChartFilters`: a metric filter counts when `having` is a `Having` (it filters the charts), not when it is `unsupported`. Remove `usesKeys` and anything only the keys read used (check `chartSets` / `usesKeys` callers; delete dead code).
2. `ChartsBody.tsx`: take `having?: Having | { kind: 'unsupported' } | null` instead of `gate` and `havingNote`. Wrap the chart cards (and scorecards) in `HavingContext` with the `Having` value (or `null` when it is `null` or `unsupported`). Keep the existing note "Charts can't apply filters on aggregates for this grouping." for `unsupported`. Remove the gate rendering (loading/empty/error stand-ins for the keys read). An empty result now arrives from each chart's own read; the charts already show "No rows match the filters." when `hasFilters` is set.
3. `queries.ts`: the comment on `fit` says charts show the data before HAVING. Update it: grid metric filters reach chart reads through `withHaving`, not through `fit`, which still drops rules with `function`.
4. Sankey: `sankeyLowQuery` adds its own HAVING `is_not_blank` rule, which `withHaving` treats as a conflict. Under `HavingContext` (read it in `sankey.tsx` with `useContext`), build the low read without the `notBlank` rule. Residual risk to state in a comment: when the flow read is capped and five or more left-out flows sum to `NULL`, the low read may not see the smallest real sum. Add a test that under the context the low read sends no rule with `function` and does carry `havingGroupBy`.
5. Delete `src/charts/havingKeys.ts`, `src/charts/havingKeys.test.ts`, the `IN_LIST_MAX` constant and every import of them. No `in` rule built from passing keys is left anywhere (`grep -rn "IN_LIST_MAX\|keysOutcome\|useHavingKeys\|keysPlan" src` is empty).
6. Tests (update `src/charts/charts-body.test.tsx` and the MartGrid wiring test it holds):
   - a grid grouped by two columns with a SUM filter: a chart read sends `havingGroupBy.column` equal to both columns and the SUM filter, and its aggregation holds the SUM pair;
   - a `NULL` group: the read carries the grain unchanged (the backend keeps `NULL` groups); assert the chart draws the `(blank)`/null value the mock returns for it;
   - run totals: a scorecard (records count) read sends `havingGroupBy` and the metric filter and shows the count the mock returns;
   - `unsupported` shows the note and sends no `havingGroupBy`;
   - no metric filter: no read carries `havingGroupBy`.
7. Run `npm run lint`, `npx tsc -b`, and the full suite with `npx vitest run --poolOptions.threads.maxThreads=4`. All pass.

## Task 3: narrowed chart reads keep the passing-keys read

Why: OWOX 0.46.0 checks the metric filters with the read's own WHERE rules (`renderKeptGroupsJoin` in owox-data-marts `sql-clause-renderer.ts` renders `renderWhere(opts.filters)` inside the kept-groups subquery). A chart read that adds WHERE rules of its own (pie/bar "Other" and "(blank)", stacked series layers, heatmap axes) would change which groups pass, and its numbers would silently differ from the table. Example: table grouped by `country`, `SUM(revenue) > 100`; DE paid 90 + refunded 30, FR paid 40 + cancelled 70. The pie "Other" read (`status not_in ['paid']`) checks DE = 30 and FR = 70, none pass, "Other" is empty instead of 100. Follow-up for a clean fix: OWOX/owox-data-marts#1971.

Rule: a chart read is **narrowed** when its `filter` holds a rule with no `function` that is not one of the table's own WHERE rules (the `filter` the chart was given, which is `traverseFilters` in MartGrid). A narrowed read never gets `havingGroupBy`. It gets the passing-keys `in` rule instead, as on `main`. Every other read keeps `havingGroupBy`.

Files: `src/charts/having.ts`, `src/charts/having.test.ts`, `src/charts/useChartQuery.ts`, `src/charts/useChartQuery.test.tsx`, `src/charts/ChartsBody.tsx`, `src/ui/explorer/MartGrid.tsx` (only if the props change), `src/charts/queries.ts` (JSDoc only), `src/charts/charts-body.test.tsx`.

1. `Having` gains `where: TraverseFilter[]` (the table's WHERE rules and slices that chart reads receive) and `keys: KeysPlan` (the passing-keys plan). Restore `keysPlan`, `keysOutcome`, `numberKey`, `isUnsafeKey` and `IN_LIST_MAX` from `git show 78d7800:src/charts/havingKeys.ts` into `src/charts/having.ts` (or a sibling `src/charts/havingKeys.ts` if that keeps files focused) with their tests from `git show 78d7800:src/charts/havingKeys.test.ts`. Drop the `off` kind's role in deciding whether `havingGroupBy` is used: `havingOf` still decides that.
2. `withHaving(o, h, keys)`: if `o` is narrowed (compare rules with a stable JSON of each rule against `h.where`), do not add metric filters, aggregation pairs or `havingGroupBy`. Instead:
   1. keys plan `fallback`, or outcome `fallback` (more than 500 keys, a NULL key, mixed types): return `{ kind: 'conflict', reason: 'grouping' }`. The error message: `This chart can't apply the table's filters on aggregates for this grouping.`
   2. keys still loading: return a `pending` result; `useChartQuery` sends nothing and reports `loading: true`.
   3. keys read failed: `useChartQuery` returns that error with the keys read's `retry`.
   4. outcome `empty` (no group passes): `useChartQuery` sends nothing and returns `rows: []`.
   5. outcome `rule`: send `o` with the `in` rule appended (or `o` unchanged when the rule is null, the no-key case).
   Keep the existing conflict for a read that groups by a metric-filter column (not narrowed case) and its message.
3. `useChartQuery`: run the keys read through the same cache/flight path (an inner `useChartQuery`-style read with the plan's options, `null` when no narrowed read needs it), so many narrowed reads share one keys read and nothing is read when no narrowed read is on screen. Respect `hold` the same way for the keys read.
4. `ChartsBody` / `MartGrid`: pass what `Having` needs (`where`, keys plan). The `unsupported` note stays as is.
5. Fix the `sankeyLowQuery` JSDoc in `queries.ts`: it must say the `is_not_blank` rule is left out under a `Having`.
6. Tests:
   1. `having.test.ts`: a pie Other read (`is_not_blank` + `not_in`) is narrowed and gets the `in` rule, no `havingGroupBy`, no added metric filter; a plain top-values read with the table's own WHERE rule is not narrowed and gets `havingGroupBy`; each keys outcome (fallback, empty, rule, null rule) maps as in step 2.
   2. `useChartQuery.test.tsx`: two narrowed reads under one context cause exactly one keys read; a narrowed read waits for the keys read and then sends the `in` rule; outcome empty returns `rows: []` and sends no read; no narrowed read on screen sends no keys read.
   3. `charts-body.test.tsx`: with a grid grouped by one column and a SUM filter and a pie/bar whose "Other" is read, the Other read carries `status not_in` plus the `in` rule on the grid key and no `havingGroupBy`; the top read carries `havingGroupBy`.
7. `npm run lint`, `npx tsc -b`, full suite `npx vitest run --maxWorkers=4`.
