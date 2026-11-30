import { renderHook, waitFor } from '@testing-library/react';
import { useLayoutEffect, type ReactNode } from 'react';
import { vi } from 'vitest';
import { stubCtx, traversalOf } from '../../api/test-ctx';
import type { Traversal, TraverseOptions } from '../../sdk/types';
import { AppServices, StoreProvider, useServices } from '../../state/store';
import { GRID_CACHE_LIMIT, buildRowQuery, forgetGridRows, useMartRows, sheetRowReadable } from './useMartRows';
import { defaultColumns } from '../../model/columns';
import type { Schema } from '../../model/types';

const f = (name: string, isPrimaryKey = false, type = 'STRING'): Schema[number] => ({ name, alias: null, type, category: type === 'STRING' ? 'string' : 'number', description: null, isPrimaryKey });
const schema: Schema = [f('id', true, 'INT64'), f('a'), f('b'), f('c'), f('customer_id', false, 'INT64'), f('e'), f('g')];

test('defaultColumns is the first 5 fields, the key left out while a text field exists', () => {
  expect(defaultColumns(schema)).toEqual(['a', 'b', 'c', 'customer_id', 'e']);
});

test('defaultColumns skips calculated fields', () => {
  const s: Schema = [f('id', true, 'INT64'), { ...f('margin'), isCalculated: true }, f('a')];
  expect(defaultColumns(s)).toEqual(['a']);
});

test('buildRowQuery adds primary keys, keeps schema order, applies complete filters only', () => {
  const q = buildRowQuery(schema, ['b', 'a', 'customer_id'], [
    { field: 'a', op: 'contains', value: 'x' },
    { field: 'b', op: 'contains', value: '' },
  ], 200);
  expect(q).toEqual({
    column: ['id', 'a', 'b', 'customer_id'],
    filter: [{ column: 'a', operator: 'contains', value: 'x' }],
    sort: [{ column: 'id', direction: 'asc' }],
    limit: 201,
  });
});

test('a joined mart kept with no column but its Unique Count is carried by the grouped query', () => {
  const s: Schema = Object.assign([f('a'), f('c__x')], { primaryKey: ['id'], joinedUniqueCount: ['c'] });
  expect(buildRowQuery(s, ['a'], [], 10, [], { aggregations: [], dateTrunc: [], uniqueCount: ['c'] })).toEqual({ column: ['a'], uniqueCount: ['c'], limit: 11 });
});

test('buildRowQuery reads and sorts by a key hidden for reporting, after the shown columns', () => {
  const s: Schema = Object.assign([f('a'), f('b')], { primaryKey: ['id'], hiddenFields: [f('id', true, 'INT64')] });
  expect(buildRowQuery(s, ['b', 'a'], [], 10, [{ field: 'b', direction: 'desc' }])).toEqual({
    column: ['a', 'b', 'id'],
    sort: [{ column: 'b', direction: 'desc' }, { column: 'id', direction: 'asc' }],
    limit: 11,
  });
});

test('buildRowQuery names a Google Sheets row number only when asked to, once, and does not sort by it', () => {
  const hidden: Schema = Object.assign([f('a'), f('b')], { primaryKey: ['id'], hiddenFields: [f('id', true, 'INT64'), f('_owox_row_number', false, 'INT64')] });
  const ask = (schema: Schema, visible: string[], filters: Parameters<typeof buildRowQuery>[2] = [], agg?: Parameters<typeof buildRowQuery>[5]) => buildRowQuery(schema, visible, filters, 10, [], agg, [], true);
  // Not asked for: the read is what it always was.
  expect(buildRowQuery(hidden, ['a'], [], 10)).toEqual({ column: ['a', 'id'], sort: [{ column: 'id', direction: 'asc' }], limit: 11 });
  expect(ask(hidden, ['a'])).toEqual({ column: ['a', 'id', '_owox_row_number'], sort: [{ column: 'id', direction: 'asc' }], limit: 11 });
  // Offered but not shown: read in schema order. As the key: named once.
  const offered: Schema = Object.assign([f('_owox_row_number', false, 'INT64'), f('a')], {});
  expect(ask(offered, ['a']).column).toEqual(['_owox_row_number', 'a']);
  const key: Schema = Object.assign([f('a')], { primaryKey: ['_owox_row_number'], hiddenFields: [f('_owox_row_number', true, 'INT64')] });
  expect(ask(key, ['a']).column).toEqual(['a', '_owox_row_number']);
  // A data mart without the field gets nothing.
  expect(ask(Object.assign([f('a')], {}), ['a']).column).toEqual(['a']);
  // Nor does a read that shows or filters by a calculated metric, which OWOX groups by its other columns. A row-level calculated field changes nothing.
  const calc: Schema = Object.assign([f('a'), { ...f('m', false, 'INT64'), isCalculated: true, calculatedLevel: 'metric' as const }, { ...f('c', false, 'INT64'), isCalculated: true, calculatedLevel: 'column' as const }], { hiddenFields: [f('_owox_row_number', false, 'INT64')] });
  expect(ask(calc, ['a', 'm']).column).toEqual(['a', 'm']);
  const onMetric = ask(calc, ['a'], [{ field: 'm', op: 'is_not_blank' }]);
  expect(onMetric.filter).toHaveLength(1);
  expect(onMetric.column).toEqual(['a']);
  expect(ask(calc, ['a', 'c'], [{ field: 'c', op: 'is_not_blank' }]).column).toEqual(['a', 'c', '_owox_row_number']);
  expect(sheetRowReadable(calc, ['a', 'm'], [])).toBe(false);
  expect(sheetRowReadable(calc, ['a'], [])).toBe(true);
  // A grouped read takes no extra column: it would split the groups.
  expect(ask(hidden, ['a', 'b'], [], { aggregations: [{ column: 'b', function: 'COUNT' }], dateTrunc: [] }).column).toEqual(['a', 'b']);
});

test('no primary key means no sort', () => {
  const noPk: Schema = [f('x'), f('cur'), f('day')];
  expect(buildRowQuery(noPk, ['x', 'cur'], [], 200)).toEqual({ column: ['x', 'cur'], limit: 201 });
});

/** `full`: a read comes back with its whole limit, so it is not the last of the rows and a bigger limit needs another read. */
const rowsOf = (full: boolean, o?: TraverseOptions) => (full ? Array.from({ length: o?.limit ?? 1 }, (_, i) => ({ id: i, a: 'x', b: 'y' })) : [{ id: 1, a: 'x', b: 'y' }]);
function hookCtx(full = false) {
  const traverseData = vi.fn(async (_id: string, o?: TraverseOptions) => traversalOf(rowsOf(full, o)));
  const ctx = stubCtx({ dataMarts: { list: vi.fn(), traverseData } });
  const wrapper = ({ children }: { children: ReactNode }) => <AppServices ctx={ctx}><StoreProvider>{children}</StoreProvider></AppServices>;
  return { traverseData, wrapper };
}
const opts = (column: string[], limit = 201): TraverseOptions => ({ column, limit });

test('hiding a column does not query again; showing a never-loaded one does', async () => {
  const { traverseData, wrapper } = hookCtx();
  const { result, rerender } = renderHook(({ o }) => useMartRows('m', o, 0), { wrapper, initialProps: { o: opts(['id', 'a', 'b']) } });
  await waitFor(() => expect(result.current.rows).toHaveLength(1));
  rerender({ o: opts(['id', 'a']) });
  expect(result.current.loading).toBe(false);
  expect(result.current.rows).toHaveLength(1);
  rerender({ o: opts(['id', 'a', 'b']) }); // shown again: it was loaded
  expect(result.current.loading).toBe(false);
  expect(traverseData).toHaveBeenCalledTimes(1);
  rerender({ o: opts(['id', 'a', 'b', 'c']) });
  await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
});

test('a changed limit, filter or version re-queries even with fewer columns', async () => {
  const { traverseData, wrapper } = hookCtx(true);
  const { result, rerender } = renderHook(({ o, v }) => useMartRows('m', o, v), { wrapper, initialProps: { o: opts(['id', 'a']), v: 0 } });
  await waitFor(() => expect(result.current.rows).toHaveLength(200));
  rerender({ o: opts(['id'], 401), v: 0 });
  await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
  rerender({ o: { ...opts(['id'], 401), filter: [{ column: 'id', operator: 'eq' as const, value: 1 }] }, v: 0 });
  await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(3));
  rerender({ o: { ...opts(['id'], 401), filter: [{ column: 'id', operator: 'eq' as const, value: 1 }] }, v: 1 });
  await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(4));
});

test('a Unique Count alone makes the query grouped: the shown columns are the keys, no primary key is added, the paths are sent, and its sort is kept', () => {
  const q = buildRowQuery(schema, ['b', 'a'], [], 200, [{ field: 'Unique Count', direction: 'desc' }, { field: 'gone', direction: 'asc' }], { aggregations: [], dateTrunc: [], uniqueCount: ['', 'customers'] });
  expect(q).toEqual({ column: ['a', 'b'], uniqueCount: ['', 'customers'], sort: [{ column: 'Unique Count', direction: 'desc' }], limit: 201 });
  // Without it the same columns read plain rows, with the key.
  expect(buildRowQuery(schema, ['b', 'a'], [], 200, [], { aggregations: [], dateTrunc: [], uniqueCount: [] }).column).toEqual(['id', 'a', 'b']);
});

test('buildRowQuery sends the reader sorts first, then the primary keys not already sorted; no sorts leaves the query as it was', () => {
  const plain = buildRowQuery(schema, ['a'], [], 200);
  expect(plain.sort).toEqual([{ column: 'id', direction: 'asc' }]);
  expect(buildRowQuery(schema, ['a'], [], 200, [])).toEqual(plain);
  const sorted = buildRowQuery(schema, ['a', 'b'], [], 200, [{ field: 'b', direction: 'desc' }, { field: 'a', direction: 'asc' }]);
  expect(sorted.sort).toEqual([{ column: 'b', direction: 'desc' }, { column: 'a', direction: 'asc' }, { column: 'id', direction: 'asc' }]);
  const onPk = buildRowQuery(schema, ['id', 'a'], [], 200, [{ field: 'id', direction: 'desc' }]);
  expect(onPk.sort).toEqual([{ column: 'id', direction: 'desc' }]);
  const noPk: Schema = [f('x'), f('y')];
  expect(buildRowQuery(noPk, ['x'], [], 200)).toEqual({ column: ['x'], limit: 201 });
  expect(buildRowQuery(noPk, ['x'], [], 200, [{ field: 'x', direction: 'asc' }]).sort).toEqual([{ column: 'x', direction: 'asc' }]);
});

test('a grid with a function or a bucket is grouped: exactly the visible columns in schema order, no primary key, no key tie-breaker, the rules sent', () => {
  const agg = { aggregations: [{ column: 'customer_id', function: 'SUM' as const }, { column: 'customer_id', function: 'MAX' as const }], dateTrunc: [{ column: 'g', unit: 'MONTH' as const, timeZone: 'UTC' }] };
  const q = buildRowQuery(schema, ['g', 'a', 'customer_id'], [{ field: 'a', op: 'eq', value: 'x' }], 200, [{ field: 'customer_id', direction: 'desc' }, { field: 'gone', direction: 'asc' }], agg);
  expect(q).toEqual({
    column: ['a', 'customer_id', 'g'],
    filter: [{ column: 'a', operator: 'eq', value: 'x' }],
    aggregation: [{ column: 'customer_id', function: 'SUM' }, { column: 'customer_id', function: 'MAX' }],
    dateTrunc: [{ column: 'g', unit: 'MONTH', timeZone: 'UTC' }],
    sort: [{ column: 'customer_id', direction: 'desc' }],
    limit: 201,
  });
});

test('rules of a column that is not asked for are not sent, and no rules means the ungrouped query as before', () => {
  const agg = { aggregations: [{ column: 'e', function: 'COUNT' as const }], dateTrunc: [] };
  expect(buildRowQuery(schema, ['a'], [], 200, [], agg)).toEqual({ column: ['a'], limit: 201 });
  expect(buildRowQuery(schema, ['a'], [], 200, [], { aggregations: [], dateTrunc: [] }).column).toEqual(['id', 'a']);
});

test('grouped: a shrinking column list re-queries, because fewer group keys are different rows', async () => {
  const { traverseData, wrapper } = hookCtx();
  const grouped = (column: string[]): TraverseOptions => ({ column, aggregation: [{ column: 'b', function: 'SUM' }], limit: 201 });
  const { result, rerender } = renderHook(({ o }) => useMartRows('m', o, 0), { wrapper, initialProps: { o: grouped(['a', 'c', 'b']) } });
  await waitFor(() => expect(result.current.rows).toHaveLength(1));
  rerender({ o: grouped(['a', 'b']) });
  expect(result.current.loading).toBe(true);
  await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.loading).toBe(false));
  // a date bucket groups too
  rerender({ o: { column: ['a', 'd'], dateTrunc: [{ column: 'd', unit: 'DAY' }], limit: 201 } });
  await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(3));
  rerender({ o: { column: ['d'], dateTrunc: [{ column: 'd', unit: 'DAY' }], limit: 201 } });
  await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(4));
});

const byFilterOf = (column: string[]): TraverseOptions => ({ column, limit: 201, filter: [{ column: 'id', operator: 'eq' as const, value: 1 }] });

test('rows of another shape are not shown while the new query is in flight; the same shape keeps its rows', async () => {
  const { wrapper } = hookCtx(true);
  const { result, rerender } = renderHook(({ o }) => useMartRows('m', o, 0), { wrapper, initialProps: { o: opts(['id', 'a']) } });
  await waitFor(() => expect(result.current.rows).toHaveLength(200));
  rerender({ o: { ...opts(['id', 'a']), limit: 401 } });
  expect(result.current.loading).toBe(true);
  expect(result.current.rows).toHaveLength(200); // a bigger page of the same rows
  rerender({ o: { column: ['a'], aggregation: [{ column: 'a', function: 'COUNT' }], limit: 401 } });
  expect(result.current.loading).toBe(true);
  expect(result.current.rows).toBeNull();
  expect(result.current.hasMore).toBe(false);
  await waitFor(() => expect(result.current.rows).toHaveLength(400));
  rerender({ o: byFilterOf(['id', 'a']) });
  expect(result.current.loading).toBe(true);
  expect(result.current.rows).toBeNull(); // and back to plain rows the cache cannot answer: the groups are not shown for them
});

test('plain rows read before are shown again on the very first render after a grouped ask', async () => {
  const { traverseData, wrapper } = hookCtx(true);
  // Every committed render is recorded (a layout effect runs before the passive one that commits a hit): `rerender` flushes the effect before it returns, so only the first render of the new key shows the lookup at render.
  const renders: { loading: boolean; rows: number | null; run: string }[] = [];
  const { result, rerender } = renderHook(({ o }) => { const r = useMartRows('m', o, 0); useLayoutEffect(() => { renders.push({ loading: r.loading, rows: r.rows?.length ?? null, run: r.run.state }); }); return r; }, { wrapper, initialProps: { o: opts(['id', 'a']) } });
  await waitFor(() => expect(result.current.rows).toHaveLength(200));
  rerender({ o: { column: ['a'], aggregation: [{ column: 'a', function: 'COUNT' }], limit: 401 } });
  await waitFor(() => expect(result.current.rows).toHaveLength(400));
  renders.length = 0;
  rerender({ o: opts(['id', 'a']) });
  expect(renders[0]).toEqual({ loading: false, rows: 200, run: 'done' });
  expect(traverseData).toHaveBeenCalledTimes(2);
});

test('the run of the last query: none, running, done with its run id, failed', async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const traverseData = vi.fn(async () => { await gate; return { ...traversalOf([{ id: 1 }]), runId: 'r-7' }; });
  const ctx = stubCtx({ dataMarts: { list: vi.fn(), traverseData } });
  const wrapper = ({ children }: { children: ReactNode }) => <AppServices ctx={ctx}><StoreProvider>{children}</StoreProvider></AppServices>;
  const options: TraverseOptions = { column: ['id'], limit: 3 };

  const none = renderHook(() => useMartRows('orders', null, 0), { wrapper });
  expect(none.result.current.run).toEqual({ state: 'none' });

  const { result } = renderHook(() => useMartRows('orders', options, 0), { wrapper });
  expect(result.current.run).toEqual({ state: 'running' });
  open();
  await waitFor(() => expect(result.current.run).toEqual({ state: 'done', runId: 'r-7' }));

  const failing = stubCtx({ dataMarts: { list: vi.fn(), traverseData: vi.fn(async () => { throw new Error('boom'); }) } });
  const failWrap = ({ children }: { children: ReactNode }) => <AppServices ctx={failing}><StoreProvider>{children}</StoreProvider></AppServices>;
  const failed = renderHook(() => useMartRows('orders', options, 0), { wrapper: failWrap });
  await waitFor(() => expect(failed.result.current.run).toEqual({ state: 'failed' }));
});

test('a host that sends no run id gives done with a null run id', async () => {
  const { wrapper } = hookCtx();
  const { result } = renderHook(() => useMartRows('orders', { column: ['id'], limit: 3 }, 0), { wrapper });
  await waitFor(() => expect(result.current.run).toEqual({ state: 'done', runId: null }));
});

test('a paused grid (Charts) reports its unread query as paused, not running, and reads nothing', async () => {
  const traverseData = vi.fn(async () => traversalOf([{ id: 1 }]));
  const ctx = stubCtx({ dataMarts: { list: vi.fn(), traverseData } });
  const wrapper = ({ children }: { children: ReactNode }) => <AppServices ctx={ctx}><StoreProvider>{children}</StoreProvider></AppServices>;
  const q: TraverseOptions = { column: ['id'], limit: 201 };
  const { result } = renderHook(() => useMartRows('m', q, 0, true), { wrapper });
  expect(result.current.run).toEqual({ state: 'paused' });
  await new Promise((r) => setTimeout(r, 0));
  expect(traverseData).not.toHaveBeenCalled();
});

describe('slices and HAVING filters in the rows query', () => {
  const joinedField = (name: string, type = 'STRING'): Schema[number] => ({ ...f(name, false, type), joined: { martId: 'customers', label: 'Customers', aliasPath: 'customers', originalName: name.slice(11), sourceType: type } });
  const s: Schema = [f('id', true, 'INT64'), f('amount', false, 'NUMERIC'), joinedField('customers__country_code')];
  const slice = { field: 'customers__country_code', op: 'eq' as const, value: 'PL' };

  test('a plain query sends its slices after its filters, with the explicit column list', () => {
    const q = buildRowQuery(s, ['id', 'customers__country_code'], [{ field: 'id', op: 'gt', value: 5 }], 200, [], undefined, [slice]);
    expect(q.column).toEqual(['id', 'customers__country_code']);
    expect(q.filter).toEqual([{ column: 'id', operator: 'gt', value: 5 }, { column: 'customers__country_code', operator: 'eq', value: 'PL', placement: 'pre-join' }]);
  });

  test('a grouped query sends a HAVING filter with its aggregation, and a slice', () => {
    const having = { field: 'amount', op: 'gt' as const, value: 100, fn: 'SUM' as const };
    const q = buildRowQuery(s, ['customers__country_code', 'amount'], [having], 200, [], { aggregations: [{ column: 'amount', function: 'SUM' }], dateTrunc: [] }, [slice]);
    expect(q.aggregation).toEqual([{ column: 'amount', function: 'SUM' }]);
    expect(q.filter).toEqual([{ column: 'amount', operator: 'gt', value: 100, function: 'SUM' }, { column: 'customers__country_code', operator: 'eq', value: 'PL', placement: 'pre-join' }]);
  });

  test('a HAVING filter of a plain (ungrouped) query is not sent', () => {
    expect(buildRowQuery(s, ['id', 'amount'], [{ field: 'amount', op: 'gt', value: 100, fn: 'SUM' }], 200).filter).toBeUndefined();
  });
});

describe('the total row count', () => {
  const asked = (traverseData: { mock: { calls: [string, TraverseOptions][] } }) => traverseData.mock.calls.map((c) => c[1].includeTotalRowCount === true);
  /** Like OWOX: a count comes only on a read that asked, and each asking read takes the next of `counts` (the last one repeats); `undefined` is a read OWOX could not count. */
  function countCtx(counts: (number | undefined)[], full = true) {
    let asks = 0;
    const traverseData = vi.fn<(id: string, o: TraverseOptions) => Promise<Traversal>>(async (_id, o) => ({ ...traversalOf(full ? rowsOf(true, o) : [{ id: 1, a: 'x' }]), ...(o.includeTotalRowCount ? { totalRowCount: counts[Math.min(asks++, counts.length - 1)] } : {}) }));
    const ctx = stubCtx({ dataMarts: { list: vi.fn(), traverseData } });
    const wrapper = ({ children }: { children: ReactNode }) => <AppServices ctx={ctx}><StoreProvider>{children}</StoreProvider></AppServices>;
    return { traverseData, wrapper };
  }
  const withSort = (column: string[], dir: 'asc' | 'desc', limit = 201): TraverseOptions => ({ column, limit, sort: [{ column: 'a', direction: dir }] });
  type Props = { o: TraverseOptions; v: number; exact?: boolean; own?: ReadonlySet<string> };
  const run = (initial: Props, counts: (number | undefined)[] = [450]) => {
    const c = countCtx(counts);
    const hook = renderHook(({ o, v, exact, own }: Props) => useMartRows('m', o, v, false, exact, 0, own), { wrapper: c.wrapper, initialProps: initial });
    return { ...c, ...hook };
  };
  const settled = (result: { current: { loading: boolean } }) => waitFor(() => expect(result.current.loading).toBe(false));

  test('a total served from a cached result is not fresh: only the read that asked is', async () => {
    const c = countCtx([450]);
    const first = renderHook(() => useMartRows('m', opts(['id', 'a']), 0), { wrapper: c.wrapper });
    await waitFor(() => expect(first.result.current.counted.fresh).toBe(true));
    const again = renderHook(() => useMartRows('m', opts(['id', 'a']), 0), { wrapper: c.wrapper });
    await waitFor(() => expect(again.result.current.counted.total).toBe(450));
    expect(again.result.current.counted.fresh).toBe(false);
    expect(c.traverseData).toHaveBeenCalledTimes(1);
  });

  test('the first read asks and total is set', async () => {
    const { traverseData, result } = run({ o: opts(['id', 'a']), v: 0 });
    await waitFor(() => expect(result.current.total).toBe(450));
    expect(asked(traverseData)).toEqual([true]);
  });

  test('Load more does not ask and keeps total, also while the bigger read is in flight', async () => {
    const { traverseData, result, rerender } = run({ o: opts(['id', 'a'], 201), v: 0 });
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: opts(['id', 'a'], 401), v: 0 });
    expect(result.current.loading).toBe(true);
    expect(result.current.total).toBe(450);
    await settled(result);
    expect(result.current.total).toBe(450);
    expect(asked(traverseData)).toEqual([true, false]);
  });

  test('a sort change does not ask', async () => {
    const { traverseData, result, rerender } = run({ o: withSort(['id', 'a'], 'asc'), v: 0 });
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: withSort(['id', 'a'], 'desc'), v: 0 });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await settled(result);
    expect(asked(traverseData)).toEqual([true, false]);
    expect(result.current.total).toBe(450);
  });

  test('a filter change asks and the new rows take the new total (or none), while the old rows keep theirs until then', async () => {
    const filtered = { ...opts(['id', 'a']), filter: [{ column: 'id', operator: 'eq' as const, value: 1 }] };
    for (const [second, expected] of [[3, 3], [undefined, null]] as const) {
      const { traverseData, result, rerender } = run({ o: opts(['id', 'a']), v: 0 }, [450, second]);
      await waitFor(() => expect(result.current.total).toBe(450));
      rerender({ o: filtered, v: 0 });
      expect(result.current.loading).toBe(true);
      expect(result.current.total).toBe(450);
      await settled(result);
      expect(result.current.total).toBe(expected);
      expect(asked(traverseData)).toEqual([true, true]);
    }
  });

  test('a version change (Refresh or Retry) asks', async () => {
    const { traverseData, result, rerender } = run({ o: opts(['id', 'a']), v: 0 });
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: opts(['id', 'a']), v: 1 });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    expect(asked(traverseData)).toEqual([true, true]);
  });

  test('a never-loaded column asks; a loaded one does not', async () => {
    const { traverseData, result, rerender } = run({ o: opts(['id', 'a']), v: 0 }, [450, 460]);
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: opts(['id', 'a', 'b']), v: 0 });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await settled(result);
    expect(result.current.total).toBe(460);
    rerender({ o: opts(['id', 'a']), v: 0 });
    expect(traverseData).toHaveBeenCalledTimes(2);
    expect(asked(traverseData)).toEqual([true, true]);
  });

  test('a new column of the main data mart reuses the count', async () => {
    const own = new Set(['id', 'a', 'b']);
    const { traverseData, result, rerender } = run({ o: opts(['id', 'a']), v: 0, own }, [450, 460]);
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: opts(['id', 'a', 'b']), v: 0, own });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await settled(result);
    expect(asked(traverseData)).toEqual([true, false]);
    expect(result.current.total).toBe(450);
  });

  test('a new column of a joined data mart asks again', async () => {
    const own = new Set(['id', 'a', 'b']);
    const { traverseData, result, rerender } = run({ o: opts(['id', 'a']), v: 0, own }, [450, 460]);
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: opts(['id', 'a', 'j__x']), v: 0, own });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await settled(result);
    expect(asked(traverseData)).toEqual([true, true]);
    expect(result.current.total).toBe(460);
  });

  test('a new calculated field asks again', async () => {
    const own = new Set(['id', 'a', 'b']);
    const { traverseData, result, rerender } = run({ o: opts(['id', 'a']), v: 0, own }, [450, 460]);
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: opts(['id', 'a', 'calc']), v: 0, exact: true, own });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await settled(result);
    expect(asked(traverseData)).toEqual([true, true]);
    expect(result.current.total).toBe(460);
  });

  test('with a calculated field, swapping a main column for another of the same count asks again', async () => {
    const own = new Set(['id', 'a', 'b']);
    const { traverseData, result, rerender } = run({ o: opts(['id', 'a', 'calc']), v: 0, exact: true, own }, [450, 460]);
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: opts(['id', 'b', 'calc']), v: 0, exact: true, own });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await settled(result);
    expect(asked(traverseData)).toEqual([true, true]);
    expect(result.current.total).toBe(460);
  });

  test('with a calculated field only in a filter, swapping a main column asks again', async () => {
    const own = new Set(['id', 'a', 'b']);
    const f = { filter: [{ column: 'calc', operator: 'eq' as const, value: 1 }] };
    const { traverseData, result, rerender } = run({ o: { ...opts(['id', 'a']), ...f }, v: 0, exact: true, own }, [450, 460]);
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: { ...opts(['id', 'b']), ...f }, v: 0, exact: true, own });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await settled(result);
    expect(asked(traverseData)).toEqual([true, true]);
    expect(result.current.total).toBe(460);
  });

  test('a grouped read with another group key asks again', async () => {
    const own = new Set(['id', 'a', 'b']);
    const g = (column: string[]): TraverseOptions => ({ column, limit: 201, aggregation: [{ column: 'id', function: 'SUM' }] });
    const { traverseData, result, rerender } = run({ o: g(['a', 'id']), v: 0, own }, [450, 460]);
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: g(['a', 'b', 'id']), v: 0, own });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await settled(result);
    expect(asked(traverseData)).toEqual([true, true]);
  });

  test('another filter with a new main column asks again', async () => {
    const own = new Set(['id', 'a', 'b']);
    const { traverseData, result, rerender } = run({ o: opts(['id', 'a']), v: 0, own }, [450, 3]);
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: { ...opts(['id', 'a', 'b']), filter: [{ column: 'id', operator: 'eq' as const, value: 1 }] }, v: 0, own });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await settled(result);
    expect(asked(traverseData)).toEqual([true, true]);
    expect(result.current.total).toBe(3);
  });

  test('hiding a column, then Load more, a sort or showing it again, never asks', async () => {
    const { traverseData, result, rerender } = run({ o: withSort(['id', 'a', 'b'], 'asc'), v: 0 });
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: opts(['id', 'a'], 401), v: 0 }); // hide b, Load more
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await settled(result);
    rerender({ o: withSort(['id', 'a'], 'desc', 401), v: 0 }); // hide b, sort
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(3));
    await settled(result);
    rerender({ o: withSort(['id', 'a', 'b'], 'desc', 601), v: 0 }); // b shown again, with more rows
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(4));
    await settled(result);
    expect(asked(traverseData)).toEqual([true, false, false, false]);
    expect(result.current.total).toBe(450);
  });

  test('hiding the sorted column and sorting by another asks nothing', async () => {
    const { traverseData, result, rerender } = run({ o: withSort(['id', 'a'], 'asc'), v: 0 });
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: { column: ['id'], limit: 201 }, v: 0 });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await settled(result);
    expect(asked(traverseData)).toEqual([true, false]);
  });

  describe('the count the cards may use (`counted`)', () => {
    test('it stays through Load more and a sort, and is none for another filter until that read answers', async () => {
      const filtered = { ...opts(['id', 'a']), filter: [{ column: 'id', operator: 'eq' as const, value: 1 }] };
      const { result, rerender } = run({ o: opts(['id', 'a'], 201), v: 0 }, [450, 3]);
      await waitFor(() => expect(result.current.counted).toEqual({ total: 450, exact: false, columns: ['id', 'a'], fresh: true }));
      rerender({ o: opts(['id', 'a'], 401), v: 0 });
      expect(result.current.loading).toBe(true);
      expect(result.current.counted.total).toBe(450);
      await settled(result);
      rerender({ o: withSort(['id', 'a'], 'desc', 401), v: 0 });
      expect(result.current.loading).toBe(true);
      expect(result.current.counted).toEqual({ total: 450, exact: false, columns: ['id', 'a'], fresh: true });
      await settled(result);
      rerender({ o: { ...filtered, limit: 401 }, v: 0 });
      expect(result.current.counted.total).toBeNull();
      await waitFor(() => expect(result.current.counted).toEqual({ total: 3, exact: false, columns: ['id', 'a'], fresh: true }));
    });
    test('a total counted by a read that named a calculated field stays exact when the field is hidden with no new read', async () => {
      const { traverseData, result, rerender } = run({ o: opts(['id', 'a', 'margin']), v: 0, exact: true }, [5]);
      await waitFor(() => expect(result.current.counted).toEqual({ total: 5, exact: true, columns: ['id', 'a', 'margin'], fresh: true }));
      rerender({ o: opts(['id', 'a']), v: 0, exact: false });
      expect(traverseData).toHaveBeenCalledTimes(1);
      expect(result.current.counted).toEqual({ total: 5, exact: true, columns: ['id', 'a', 'margin'], fresh: true });
    });
  });

  describe('with a calculated field (fewer columns are another result)', () => {
    test('hiding a column, then Load more, asks', async () => {
      const { traverseData, result, rerender } = run({ o: opts(['id', 'a', 'b']), v: 0, exact: true }, [450, 300]);
      await waitFor(() => expect(result.current.total).toBe(450));
      rerender({ o: opts(['id', 'a'], 401), v: 0, exact: true });
      await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(result.current.total).toBe(300));
      expect(asked(traverseData)).toEqual([true, true]);
    });

    test('dropping the calculated field itself, then Load more, asks', async () => {
      const { traverseData, result, rerender } = run({ o: opts(['id', 'a', 'margin']), v: 0, exact: true }, [450, 300]);
      await waitFor(() => expect(result.current.total).toBe(450));
      rerender({ o: opts(['id', 'a'], 401), v: 0, exact: false });
      await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(result.current.total).toBe(300));
      expect(asked(traverseData)).toEqual([true, true]);
    });

    test('a sort with the same columns does not ask', async () => {
      const { traverseData, result, rerender } = run({ o: withSort(['id', 'a', 'b'], 'asc'), v: 0, exact: true });
      await waitFor(() => expect(result.current.total).toBe(450));
      rerender({ o: withSort(['id', 'a', 'b'], 'desc'), v: 0, exact: true });
      await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
      await settled(result);
      expect(asked(traverseData)).toEqual([true, false]);
      expect(result.current.total).toBe(450);
    });
  });

  test('total is null while the rows on show are of another shape', async () => {
    const { result, rerender } = run({ o: opts(['id', 'a']), v: 0 });
    await waitFor(() => expect(result.current.total).toBe(450));
    rerender({ o: { column: ['a'], limit: 201, aggregation: [{ column: 'a', function: 'COUNT' as const }] }, v: 0 });
    expect(result.current.rows).toBeNull();
    expect(result.current.total).toBeNull();
  });

  test('a read without a count is not asked again on Load more or a sort, and stays without a total', async () => {
    const { traverseData, result, rerender } = run({ o: withSort(['id', 'a'], 'asc', 201), v: 0 }, [undefined]);
    await waitFor(() => expect(result.current.rows).toHaveLength(200));
    expect(result.current.total).toBeNull();
    rerender({ o: withSort(['id', 'a'], 'asc', 401), v: 0 });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await settled(result);
    rerender({ o: withSort(['id', 'a'], 'desc', 401), v: 0 });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(3));
    await settled(result);
    expect(asked(traverseData)).toEqual([true, false, false]);
    expect(result.current.total).toBeNull();
  });

  test('a failed read asks again on retry, and on a changed limit or sort at the same version', async () => {
    for (const next of [{ v: 1, o: opts(['id']) }, { v: 0, o: opts(['id'], 401) }, { v: 0, o: withSort(['id'], 'desc') }]) {
      const traverseData = vi.fn<(id: string, o: TraverseOptions) => Promise<Traversal>>(async (_id, o) => {
        if (traverseData.mock.calls.length === 1) throw new Error('boom');
        return { ...traversalOf([{ id: 1 }]), ...(o.includeTotalRowCount ? { totalRowCount: 7 } : {}) };
      });
      const ctx = stubCtx({ dataMarts: { list: vi.fn(), traverseData } });
      const wrapper = ({ children }: { children: ReactNode }) => <AppServices ctx={ctx}><StoreProvider>{children}</StoreProvider></AppServices>;
      const { result, rerender } = renderHook(({ o, v }: Props) => useMartRows('m', o, v), { wrapper, initialProps: { o: opts(['id']), v: 0 } as Props });
      await waitFor(() => expect(result.current.error).toBeTruthy());
      rerender(next);
      await waitFor(() => expect(result.current.total).toBe(7));
      expect(asked(traverseData)).toEqual([true, true]);
    }
  });

  test('an aborted read does not mark the key as asked', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const traverseData = vi.fn<(id: string, o: TraverseOptions) => Promise<Traversal>>(async (_id, o) => {
      if (traverseData.mock.calls.length === 1) await gate;
      return { ...traversalOf([{ id: 1 }]), ...(o.includeTotalRowCount ? { totalRowCount: 9 } : {}) };
    });
    const ctx = stubCtx({ dataMarts: { list: vi.fn(), traverseData } });
    const wrapper = ({ children }: { children: ReactNode }) => <AppServices ctx={ctx}><StoreProvider>{children}</StoreProvider></AppServices>;
    const { result, rerender } = renderHook(({ o }) => useMartRows('m', o, 0), { wrapper, initialProps: { o: withSort(['id', 'a'], 'asc') } });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(1));
    // A sort change while the first read is in flight: same count base, so the second read must still ask.
    rerender({ o: withSort(['id', 'a'], 'desc') });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    release();
    await waitFor(() => expect(result.current.total).toBe(9));
    expect(asked(traverseData)).toEqual([true, true]);
  });

  test('the caller options are not mutated and do not hold the flag', async () => {
    const o = opts(['id', 'a']);
    const { result } = run({ o, v: 0 });
    await waitFor(() => expect(result.current.total).toBe(450));
    expect(o).toEqual({ column: ['id', 'a'], limit: 201 });
  });
});

describe('the grid cache', () => {
  /** Returns `n` rows for every read, or what `rowsFor` says; a count comes only on a read that asked. */
  function cacheCtx(rowsFor: (o: TraverseOptions) => number | Error, total = 450) {
    const traverseData = vi.fn<(id: string, o: TraverseOptions) => Promise<Traversal>>(async (_id, o) => {
      const n = rowsFor(o);
      if (n instanceof Error) throw n;
      return { ...traversalOf(Array.from({ length: n }, (_, i) => ({ id: i, a: 'x' }))), ...(o.includeTotalRowCount ? { totalRowCount: total } : {}) };
    });
    const ctx = stubCtx({ dataMarts: { list: vi.fn(), traverseData } });
    const wrapper = ({ children }: { children: ReactNode }) => <AppServices ctx={ctx}><StoreProvider>{children}</StoreProvider></AppServices>;
    return { traverseData, wrapper };
  }
  type P = { m?: string; o: TraverseOptions; v?: number; exact?: boolean };
  const mount = (rowsFor: (o: TraverseOptions) => number | Error, initial: P, total?: number) => {
    const c = cacheCtx(rowsFor, total);
    const hook = renderHook(({ m = 'm', o, v = 0, exact }: P) => useMartRows(m, o, v, false, exact), { wrapper: c.wrapper, initialProps: initial });
    return { ...c, ...hook };
  };
  const done = (result: { current: { loading: boolean } }) => waitFor(() => expect(result.current.loading).toBe(false));
  const byFilter = (column: string[], value: number, limit = 201): TraverseOptions => ({ column, limit, filter: [{ column: 'id', operator: 'eq' as const, value }] });

  test('going back to an earlier ask shows its rows with no read (Undo)', async () => {
    const { traverseData, result, rerender } = mount(() => 3, { o: byFilter(['id', 'a'], 1) });
    await done(result);
    rerender({ o: byFilter(['id', 'a'], 2) });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await done(result);
    rerender({ o: byFilter(['id', 'a'], 1) });
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    expect(result.current.loading).toBe(false);
    expect(traverseData).toHaveBeenCalledTimes(2);
  });

  test('a smaller page is cut from a bigger read', async () => {
    const { traverseData, result, rerender } = mount((o) => o.limit!, { o: opts(['id', 'a'], 1001) });
    await done(result);
    expect(result.current.rows).toHaveLength(1000);
    rerender({ o: opts(['id', 'a'], 201) });
    await waitFor(() => expect(result.current.rows).toHaveLength(200));
    expect(result.current.hasMore).toBe(true);
    expect(traverseData).toHaveBeenCalledTimes(1);
  });

  test('a read that returned fewer rows than it asked for answers a bigger limit', async () => {
    const { traverseData, result, rerender } = mount(() => 50, { o: opts(['id', 'a'], 201) });
    await done(result);
    rerender({ o: opts(['id', 'a'], 401) });
    await waitFor(() => expect(result.current.rows).toHaveLength(50));
    expect(result.current.hasMore).toBe(false);
    expect(traverseData).toHaveBeenCalledTimes(1);
  });

  test('a full read (one row past its page) does not answer a bigger limit', async () => {
    const { traverseData, result, rerender } = mount((o) => o.limit!, { o: opts(['id', 'a'], 201) });
    await done(result);
    rerender({ o: opts(['id', 'a'], 401) });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
  });

  test('another filter, another sort or another version reads', async () => {
    const { traverseData, result, rerender } = mount(() => 3, { o: byFilter(['id', 'a'], 1) });
    await done(result);
    rerender({ o: byFilter(['id', 'a'], 2) });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    rerender({ o: { ...byFilter(['id', 'a'], 1), sort: [{ column: 'a', direction: 'desc' as const }] } });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(3));
    rerender({ o: byFilter(['id', 'a'], 1), v: 1 });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(4));
    rerender({ m: 'other', o: byFilter(['id', 'a'], 1), v: 1 });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(5));
  });

  test('a plain read answers fewer columns; not when it names a calculated field', async () => {
    const wide = (limit = 201): TraverseOptions => ({ column: ['a', 'b', 'c'], limit, sort: [{ column: 'a', direction: 'asc' }] });
    const narrow: TraverseOptions = { ...wide(), column: ['a', 'b'] };
    const plain = mount(() => 3, { o: wide() });
    await done(plain.result);
    plain.rerender({ o: { ...narrow, limit: 401 } });
    await waitFor(() => expect(plain.result.current.rows).toHaveLength(3));
    expect(plain.traverseData).toHaveBeenCalledTimes(1);
    const calc = mount(() => 3, { o: wide(), exact: true });
    await done(calc.result);
    calc.rerender({ o: { ...narrow, limit: 401 }, exact: true });
    await waitFor(() => expect(calc.traverseData).toHaveBeenCalledTimes(2));
  });

  test('a grouped read answers only the same columns in the same order', async () => {
    const grouped = (column: string[]): TraverseOptions => ({ column, aggregation: [{ column: 'b', function: 'SUM' }], limit: 201 });
    const { traverseData, result, rerender } = mount(() => 3, { o: grouped(['a', 'b']) });
    await done(result);
    rerender({ o: grouped(['a']) });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await done(result);
    rerender({ o: grouped(['a', 'b']) });
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    expect(traverseData).toHaveBeenCalledTimes(2);
  });

  test('a failed read is not cached: the same ask reads again', async () => {
    let fail = true;
    const { traverseData, result, rerender, unmount } = mount(() => (fail ? new Error('boom') : 3), { o: byFilter(['id', 'a'], 1) });
    await waitFor(() => expect(result.current.error).toBeTruthy());
    fail = false;
    rerender({ o: byFilter(['id', 'a'], 2) });
    await done(result);
    rerender({ o: byFilter(['id', 'a'], 1) });
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    expect(traverseData).toHaveBeenCalledTimes(3);
    unmount();
  });

  test('the least recently used read is dropped after GRID_CACHE_LIMIT + 1 reads', async () => {
    const { traverseData, result, rerender } = mount(() => 3, { o: byFilter(['id'], 0) });
    await done(result);
    for (let i = 1; i <= GRID_CACHE_LIMIT; i++) {
      rerender({ o: byFilter(['id'], i) });
      await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(i + 1));
      await done(result);
    }
    rerender({ o: byFilter(['id'], 0) });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(GRID_CACHE_LIMIT + 2));
    // The newest one is still cached.
    rerender({ o: byFilter(['id'], GRID_CACHE_LIMIT) });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(traverseData).toHaveBeenCalledTimes(GRID_CACHE_LIMIT + 2);
  });

  test('a hit keeps the total, and the next read of the same base does not ask for it again', async () => {
    const { traverseData, result, rerender } = mount((o) => o.limit!, { o: opts(['id', 'a'], 201) }, 450);
    await done(result);
    rerender({ o: byFilter(['id', 'a'], 2) });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await done(result);
    rerender({ o: opts(['id', 'a'], 201) });
    await waitFor(() => expect(result.current.counted).toEqual({ total: 450, exact: false, columns: ['id', 'a'], fresh: false }));
    expect(result.current.total).toBe(450);
    expect(traverseData).toHaveBeenCalledTimes(2);
    // Load more is a new read of the same base: the cached count covers it.
    rerender({ o: opts(['id', 'a'], 401) });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(3));
    expect(traverseData.mock.calls[2]![1].includeTotalRowCount).toBeUndefined();
  });

  test('the first render after the key changes to a cached ask already has its rows and is not loading', async () => {
    const c = cacheCtx(() => 3);
    const renders: { loading: boolean; rows: number | null; run: string }[] = [];
    const { traverseData } = c;
    const { result, rerender } = renderHook(({ o }: P) => { const r = useMartRows('m', o, 0); useLayoutEffect(() => { renders.push({ loading: r.loading, rows: r.rows?.length ?? null, run: r.run.state }); }); return r; }, { wrapper: c.wrapper, initialProps: { o: byFilter(['id', 'a'], 1) } });
    await done(result);
    rerender({ o: byFilter(['id', 'a'], 2) });
    await done(result);
    renders.length = 0;
    rerender({ o: byFilter(['id', 'a'], 1) });
    // The first render of the new key: rerender flushes the effect, so only this entry tells the lookup was made at render.
    expect(renders[0]).toEqual({ loading: false, rows: 3, run: 'done' });
    expect(traverseData).toHaveBeenCalledTimes(2);
  });

  test('Load more after a hit that came from a covered read does not ask for the count again', async () => {
    const { traverseData, result, rerender } = mount((o) => o.limit!, { o: opts(['id', 'a'], 201) }, 450);
    await done(result);
    rerender({ o: opts(['id', 'a'], 401) }); // covered: no count asked, stored with the total
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    await done(result);
    rerender({ o: byFilter(['id', 'a'], 2) });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(3));
    await done(result);
    rerender({ o: opts(['id', 'a'], 401) }); // a hit on the covered read
    expect(result.current.rows).toHaveLength(400);
    rerender({ o: opts(['id', 'a'], 601) });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(4));
    expect(traverseData.mock.calls[3]![1].includeTotalRowCount).toBeUndefined();
  });

  test('Refresh drops the mart\'s results: the same ask after a remount reads again', async () => {
    const c = cacheCtx(() => 3);
    const props = { o: byFilter(['id', 'a'], 1) };
    const first = renderHook(({ o, v }: { o: TraverseOptions; v: number }) => useMartRows('m', o, v), { wrapper: c.wrapper, initialProps: { ...props, v: 0 } });
    await done(first.result);
    // Refresh: the grid forgets the mart and reads at the next version.
    const ctxOf = renderHook(() => useServices(), { wrapper: c.wrapper });
    forgetGridRows(ctxOf.result.current.ctx, 'm');
    first.unmount();
    const again = renderHook(({ o, v }: { o: TraverseOptions; v: number }) => useMartRows('m', o, v), { wrapper: c.wrapper, initialProps: { ...props, v: 0 } });
    await waitFor(() => expect(c.traverseData).toHaveBeenCalledTimes(2));
    await done(again.result);
  });

  test('a mart reload (another model version) is not answered from rows read before it, even when the summed versions match', async () => {
    const c = cacheCtx(() => 3);
    const o = byFilter(['id', 'a'], 1);
    const first = renderHook(({ m }: { m: number }) => useMartRows('m', o, 0, false, false, m), { wrapper: c.wrapper, initialProps: { m: 0 } });
    await done(first.result);
    first.unmount();
    const again = renderHook(({ m }: { m: number }) => useMartRows('m', o, 0, false, false, m), { wrapper: c.wrapper, initialProps: { m: 1 } });
    await waitFor(() => expect(c.traverseData).toHaveBeenCalledTimes(2));
    await done(again.result);
  });
});
