import type { Field } from '../model/types';
import type { TraverseOptions } from '../sdk/types';
import { isConflict, withHaving } from './having';
import { sankeyColumnQuery, sankeyFlowQuery, sankeyLowQuery, SANKEY_COLUMN_LIMIT, SANKEY_FLOW_LIMIT, SANKEY_LOW_LIMIT, type Measure } from './queries';

const fld = (name: string): Field => ({ name, alias: null, type: 'STRING', category: 'string', description: null, isPrimaryKey: false });
const [src, dst, chan] = [fld('source'), fld('status'), fld('channel')];
const sum: Measure = { kind: 'metric', metric: { field: { ...fld('amount'), type: 'FLOAT', category: 'number' }, fn: 'SUM' } };
const recs: Measure = { kind: 'records', aliasPath: '', recordsId: 'records:M' };
const base = [{ column: 'country', operator: 'eq' as const, value: 'US' }];

test('the flow read groups on every column with the measure, largest first, capped', () => {
  expect(sankeyFlowQuery([src, dst, chan], sum, base)).toEqual({
    column: ['source', 'status', 'channel', 'amount'], aggregation: [{ column: 'amount', function: 'SUM' }],
    sort: [{ column: 'amount', direction: 'desc' }], limit: SANKEY_FLOW_LIMIT, filter: base,
  });
  expect(SANKEY_FLOW_LIMIT).toBe(5000);
});

test('a records flow read counts uniquely and sorts by that count', () => {
  const o = sankeyFlowQuery([src, dst], recs, []);
  expect(o.column).toEqual(['source', 'status']);
  expect(o.uniqueCount).toEqual(['']);
  expect(o.sort).toEqual([{ column: 'Unique Count', direction: 'desc' }]);
  expect(o.filter).toBeUndefined();
});

test('a column read groups on its dimension alone, with no top limit but a high cap', () => {
  expect(sankeyColumnQuery(src, sum, base)).toEqual({
    column: ['source', 'amount'], aggregation: [{ column: 'amount', function: 'SUM' }],
    sort: [{ column: 'amount', direction: 'desc' }], limit: SANKEY_COLUMN_LIMIT, filter: base,
  });
  expect(SANKEY_COLUMN_LIMIT).toBeGreaterThan(100);
});

test('pre-join slices are kept (the reads name columns) and HAVING rules are dropped', () => {
  const slice = { column: 'a', operator: 'eq' as const, value: 1, placement: 'pre-join' as const };
  const having = { column: 'b', operator: 'gt' as const, value: 1, function: 'SUM' as const };
  expect(sankeyFlowQuery([src, dst], recs, [slice, having], fld('id')).filter).toEqual([slice]);
  expect(sankeyColumnQuery(src, recs, [slice, having], fld('id')).filter).toEqual([slice]);
});

test('the low read is the flow read sorted the other way, a few rows', () => {
  expect(sankeyLowQuery([src, dst], sum, base)).toEqual({
    column: ['source', 'status', 'amount'], aggregation: [{ column: 'amount', function: 'SUM' }],
    sort: [{ column: 'amount', direction: 'asc' }], limit: SANKEY_LOW_LIMIT, filter: [...base, { column: 'amount', operator: 'is_not_blank', function: 'SUM' }],
  });
  expect(sankeyLowQuery([src, dst], recs, []).sort).toEqual([{ column: 'Unique Count', direction: 'asc' }]);
  // A count has no NULL sum: no HAVING.
  expect(sankeyLowQuery([src, dst], recs, []).filter).toBeUndefined();
});

test('a calculated metric\'s low read keeps NULL sums out with a rule of no function, as a filter on the metric is sent', () => {
  const calc: Measure = { kind: 'metric', metric: { field: { ...fld('total'), type: 'FLOAT', category: 'number', isCalculated: true, calculatedLevel: 'metric', rollupAggregations: ['SUM'] }, fn: null } };
  const low = sankeyLowQuery([src, dst], calc, base);
  expect(low.aggregation).toBeUndefined();
  expect(low.filter).toEqual([...base, { column: 'total', operator: 'is_not_blank' }]);
  expect(sankeyLowQuery([src, dst], calc, base, null, true).filter).toEqual(base);
});

test('under the grid\'s metric filters the low read has no rule with a function, and withHaving gives it havingGroupBy', () => {
  const low = sankeyLowQuery([src, dst], sum, base, null, true);
  expect(low.filter ?? []).toEqual(base);
  const sent = withHaving(low, { filters: [{ column: 'price', operator: 'gt', value: 5, function: 'SUM' }], grain: { column: ['source'] }, where: base, keys: { kind: 'fallback' } });
  expect(isConflict(sent)).toBe(false);
  const o = sent as TraverseOptions;
  expect(o.filter!.filter((f) => f.function)).toEqual([{ column: 'price', operator: 'gt', value: 5, function: 'SUM' }]);
  expect(o.havingGroupBy).toEqual({ column: ['source'] });
});

test('fan-out reads one pair at a time: two columns plus the measure, capped like the flow read, with its own few-row read', () => {
  const o = sankeyFlowQuery([src, dst], sum, base);
  expect(o).toEqual({ column: ['source', 'status', 'amount'], aggregation: [{ column: 'amount', function: 'SUM' }], sort: [{ column: 'amount', direction: 'desc' }], limit: SANKEY_FLOW_LIMIT, filter: base });
  const low = sankeyLowQuery([dst, chan], sum, base);
  expect(low.column).toEqual(['status', 'channel', 'amount']);
  expect(low.sort).toEqual([{ column: 'amount', direction: 'asc' }]);
  expect(low.limit).toBe(SANKEY_LOW_LIMIT);
});
