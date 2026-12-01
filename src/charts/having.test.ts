import { describe, expect, it } from 'vitest';
import type { ColumnFilter } from '../filters/build';
import { NO_AGGREGATION, type Aggregation } from '../model/aggregation';
import type { Field, Schema } from '../model/types';
import type { TraverseOptions } from '../sdk/types';
import { havingOf, withHaving, isNarrowed, HavingConflictError, type Having } from './having';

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
    expect(havingOf(schema, ['status', 'revenue'], sum, [revenueOver], [])).toMatchObject({ filters: [sumRule], grain: { column: ['status'] } });
  });
  it('two grid keys', () => {
    expect(havingOf(schema, ['status', 'country', 'revenue'], sum, [revenueOver], [])).toMatchObject({ filters: [sumRule], grain: { column: ['status', 'country'] } });
  });
  it('a bucketed date key lands in dateTrunc', () => {
    const agg: Aggregation = { ...sum, dateTrunc: [{ column: 'day', unit: 'MONTH' }] };
    expect(havingOf(schema, ['day', 'revenue'], agg, [revenueOver], [])).toMatchObject({ filters: [sumRule], grain: { column: ['day'], dateTrunc: [{ column: 'day', unit: 'MONTH' }] } });
  });
  it('a calculated-metric rule with no function is a metric filter and adds no aggregation', () => {
    const h = havingOf(schema, ['status', 'net'], NO_AGGREGATION, [netOver], []);
    expect(h).toMatchObject({ filters: [netRule], grain: { column: ['status'] } });
  });
  it('is null without a metric filter', () => {
    expect(havingOf(schema, ['status', 'revenue'], sum, [], [])).toBeNull();
  });
  it('an ungrouped grid with a metric rule groups by every shown non-metric column', () => {
    const h = havingOf(schema, ['status', 'country', 'net'], NO_AGGREGATION, [netOver], []);
    expect(h).toMatchObject({ filters: [netRule], grain: { column: ['status', 'country'] } });
  });
  it('a joined calculated key is unsupported', () => {
    expect(havingOf(schema, ['c__margin', 'revenue'], sum, [revenueOver], [])).toEqual({ kind: 'unsupported' });
  });
  it('a key the backend cannot group is unsupported', () => {
    expect(havingOf(schema, ['tags', 'revenue'], sum, [revenueOver], [])).toEqual({ kind: 'unsupported' });
  });
});

describe('withHaving', () => {
  const h: Having = { filters: [sumRule as Having['filters'][number]], grain: { column: ['status', 'country'] }, where: [], keys: { kind: 'fallback' } };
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
    const net: Having = { filters: [netRule as Having['filters'][number]], grain: { column: ['status'] }, where: [], keys: { kind: 'fallback' } };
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
    expect((withHaving({ column: ['status'], filter: [where] }, { ...h, where: [where] }) as TraverseOptions).filter).toEqual([where, sumRule]);
  });
});

describe('withHaving on a narrowed read', () => {
  const own = { column: 'status', operator: 'eq', value: 'a' } as const;
  const key: Having['keys'] = { kind: 'read', key: 'status', options: { column: ['status', 'revenue'], limit: 501 } };
  const h: Having = { filters: [sumRule as Having['filters'][number]], grain: { column: ['status'] }, where: [own], keys: key };
  const other: TraverseOptions = { column: ['status', 'revenue'], aggregation: [{ column: 'revenue', function: 'SUM' }], filter: [own, { column: 'status', operator: 'is_not_blank' }, { column: 'status', operator: 'not_in', value: ['paid'] }] };
  const rows = (...v: string[]) => v.map((status) => ({ status }));
  it('a pie Other read is narrowed; a top read with only the table rule is not', () => {
    expect(isNarrowed(other, h)).toBe(true);
    expect(isNarrowed({ column: ['status'], filter: [own] }, h)).toBe(false);
    expect(isNarrowed({ column: ['status'] }, h)).toBe(false);
  });
  it('a top read with the table rule gets havingGroupBy', () => {
    expect(withHaving({ column: ['status'], filter: [own] }, h)).toMatchObject({ havingGroupBy: h.grain });
  });
  it('the Other read gets the in rule, no havingGroupBy, no metric filter', () => {
    const r = withHaving(other, h, rows('a', 'b')) as TraverseOptions;
    expect(r.havingGroupBy).toBeUndefined();
    expect(r.filter).toEqual([...other.filter!, { column: 'status', operator: 'in', value: ['a', 'b'] }]);
    expect(r.aggregation).toEqual(other.aggregation);
  });
  it('waits while the keys load', () => expect(withHaving(other, h, null)).toEqual({ kind: 'pending' }));
  it('no passing group is empty', () => expect(withHaving(other, h, [])).toEqual({ kind: 'empty' }));
  it('keys it cannot send are a grouping conflict', () => {
    expect(withHaving(other, h, [{ status: null }])).toEqual({ kind: 'conflict', reason: 'grouping' });
    expect(withHaving(other, { ...h, keys: { kind: 'fallback' } }, null)).toEqual({ kind: 'conflict', reason: 'grouping' });
    expect(new HavingConflictError().message).toBe("This chart can't apply the table's filters on aggregates for this grouping.");
  });
  it('the no-key case sends the read unchanged', () => {
    const none: Having = { ...h, keys: { kind: 'read', key: null, options: { column: ['revenue'], limit: 501 } } };
    expect(withHaving(other, none, [{ 'revenue | SUM': 130 }])).toBe(other);
  });
});

it('havingOf carries the table WHERE rules and the keys plan', () => {
  const where = { field: 'status', op: 'eq', value: 'a' } as ColumnFilter;
  expect(havingOf(schema, ['status', 'revenue'], sum, [revenueOver, where], [])).toMatchObject({ where: [{ column: 'status', operator: 'eq', value: 'a' }], keys: { kind: 'read', key: 'status' } });
});

it('HavingConflictError names the column', () => {
  expect(new HavingConflictError('revenue').message).toBe("This chart can't apply the table's filter on revenue: the chart groups by that column.");
});
