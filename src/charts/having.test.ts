import { describe, expect, it } from 'vitest';
import type { ColumnFilter } from '../filters/build';
import { NO_AGGREGATION, type Aggregation } from '../model/aggregation';
import type { Field, Schema } from '../model/types';
import type { TraverseOptions } from '../sdk/types';
import { havingOf, withHaving, HavingConflictError, type Having } from './having';

const f = (name: string, category: Field['category'], type = 'STRING'): Field => ({ name, type, category, isPrimaryKey: false } as unknown as Field);
const schema: Schema = [
  f('status', 'string'), f('country', 'string'), f('day', 'date'), f('revenue', 'number', 'NUMERIC'), f('tags', 'other', 'ARRAY'),
  { ...f('net', 'number', 'NUMERIC'), isCalculated: true, calculatedLevel: 'metric' } as Field,
  { ...f('c__margin', 'number', 'NUMERIC'), isCalculated: true, calculatedLevel: 'column', joined: { martId: 'x', label: 'C', aliasPath: 'c' } } as Field,
];
const sum: Aggregation = { aggregations: [{ column: 'revenue', function: 'SUM' }], dateTrunc: [] };
const revenueOver: ColumnFilter = { field: 'revenue', op: 'gt', value: 100, fn: 'SUM' };
const netOver: ColumnFilter = { field: 'net', op: 'gt', value: 100 };
const sumRule = { column: 'revenue', operator: 'gt', value: 100, function: 'SUM' };
const netRule = { column: 'net', operator: 'gt', value: 100 };

describe('havingOf', () => {
  it('one grid key', () => {
    expect(havingOf(schema, ['status', 'revenue'], sum, [revenueOver], [])).toEqual({ filters: [sumRule], grain: { column: ['status'] } });
  });
  it('two grid keys', () => {
    expect(havingOf(schema, ['status', 'country', 'revenue'], sum, [revenueOver], [])).toEqual({ filters: [sumRule], grain: { column: ['status', 'country'] } });
  });
  it('a bucketed date key lands in dateTrunc', () => {
    const agg: Aggregation = { ...sum, dateTrunc: [{ column: 'day', unit: 'MONTH' }] };
    expect(havingOf(schema, ['day', 'revenue'], agg, [revenueOver], [])).toEqual({ filters: [sumRule], grain: { column: ['day'], dateTrunc: [{ column: 'day', unit: 'MONTH' }] } });
  });
  it('a calculated-metric rule with no function is a metric filter and adds no aggregation', () => {
    const h = havingOf(schema, ['status', 'net'], NO_AGGREGATION, [netOver], []);
    expect(h).toEqual({ filters: [netRule], grain: { column: ['status'] } });
  });
  it('is null without a metric filter', () => {
    expect(havingOf(schema, ['status', 'revenue'], sum, [], [])).toBeNull();
  });
  it('an ungrouped grid with a metric rule groups by every shown non-metric column', () => {
    const h = havingOf(schema, ['status', 'country', 'net'], NO_AGGREGATION, [netOver], []);
    expect(h).toEqual({ filters: [netRule], grain: { column: ['status', 'country'] } });
  });
  it('a joined calculated key is unsupported', () => {
    expect(havingOf(schema, ['c__margin', 'revenue'], sum, [revenueOver], [])).toEqual({ kind: 'unsupported' });
  });
  it('a key the backend cannot group is unsupported', () => {
    expect(havingOf(schema, ['tags', 'revenue'], sum, [revenueOver], [])).toEqual({ kind: 'unsupported' });
  });
});

describe('withHaving', () => {
  const h: Having = { filters: [sumRule as Having['filters'][number]], grain: { column: ['status', 'country'] } };
  const read = (o: TraverseOptions) => withHaving(o, h);
  it('appends the missing pair to the end of aggregation and adds the column', () => {
    expect(read({ column: ['status', 'cost'], aggregation: [{ column: 'cost', function: 'AVG' }] })).toEqual({
      column: ['status', 'cost', 'revenue'], aggregation: [{ column: 'cost', function: 'AVG' }, { column: 'revenue', function: 'SUM' }],
      filter: [sumRule], havingGroupBy: h.grain,
    });
  });
  it('does not duplicate a pair the read has', () => {
    const r = read({ column: ['status', 'revenue'], aggregation: [{ column: 'revenue', function: 'SUM' }] }) as TraverseOptions;
    expect(r.aggregation).toEqual([{ column: 'revenue', function: 'SUM' }]);
    expect(r.column).toEqual(['status', 'revenue']);
  });
  it('a records count read gains the column and aggregation and keeps its count', () => {
    expect(read({ uniqueCount: [''] })).toEqual({ uniqueCount: [''], column: ['revenue'], aggregation: [{ column: 'revenue', function: 'SUM' }], filter: [sumRule], havingGroupBy: h.grain });
  });
  it('a metric rule with no function adds no column and no aggregation', () => {
    const net: Having = { filters: [netRule as Having['filters'][number]], grain: { column: ['status'] } };
    expect(withHaving({ column: ['status'] }, net)).toEqual({ column: ['status'], filter: [netRule], havingGroupBy: net.grain });
  });
  it('conflicts when the read groups by the filter column', () => {
    expect(read({ column: ['revenue'] })).toEqual({ kind: 'conflict', column: 'revenue' });
    expect(read({ column: ['day'], dateTrunc: [{ column: 'revenue', unit: 'DAY' }] })).toEqual({ kind: 'conflict', column: 'revenue' });
  });
  it('conflicts when the read carries its own function rule', () => {
    const own = { column: 'cost', operator: 'gt', value: 1, function: 'SUM' } as const;
    expect(read({ column: ['cost'], aggregation: [{ column: 'cost', function: 'SUM' }], filter: [own] })).toEqual({ kind: 'conflict', column: 'cost' });
  });
  it('keeps the read own filters ahead of the grid ones', () => {
    const where = { column: 'status', operator: 'eq', value: 'a' } as const;
    expect((read({ column: ['status'], filter: [where] }) as TraverseOptions).filter).toEqual([where, sumRule]);
  });
});

it('HavingConflictError names the column', () => {
  expect(new HavingConflictError('revenue').message).toBe("This chart can't apply the table's filter on revenue: the chart groups by that column.");
});
