import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, vi } from 'vitest';
import { stubCtx, traversalOf } from '../api/test-ctx';
import type { Row, TraverseOptions, Traversal } from '../sdk/types';
import { AppServices, StoreProvider } from '../state/store';
import { joinGrainOf } from './answers';
import { HavingConflictError, type Having } from './having';
import { CHART_CACHE_LIMIT, HavingContext, useChartQuery } from './useChartQuery';

const opts = (limit = 10): TraverseOptions => ({ column: ['a'], limit });

function setup(traverseData: ReturnType<typeof vi.fn>) {
  const ctx = stubCtx({ dataMarts: { list: vi.fn(), traverseData } });
  const wrapper = ({ children }: { children: ReactNode }) => <AppServices ctx={ctx}><StoreProvider>{children}</StoreProvider></AppServices>;
  return wrapper;
}

test('returns rows; an equal options object in a second hook is served from cache', async () => {
  const traverseData = vi.fn(async () => traversalOf([{ a: 1 }]));
  const wrapper = setup(traverseData);
  const one = renderHook(() => useChartQuery('m', opts(), 0), { wrapper });
  await waitFor(() => expect(one.result.current.rows).toEqual([{ a: 1 }]));
  const two = renderHook(() => useChartQuery('m', opts(), 0), { wrapper });
  await waitFor(() => expect(two.result.current.rows).toEqual([{ a: 1 }]));
  expect(traverseData).toHaveBeenCalledTimes(1);
});

test('a version bump reads again', async () => {
  const traverseData = vi.fn(async () => traversalOf([{ a: 1 }]));
  const wrapper = setup(traverseData);
  const { result, rerender } = renderHook(({ v }) => useChartQuery('m', opts(), v), { wrapper, initialProps: { v: 0 } });
  await waitFor(() => expect(result.current.rows).not.toBeNull());
  rerender({ v: 1 });
  await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.rows).not.toBeNull());
});

test('changing options while loading cancels the first read and shows only the second', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const cancel = vi.fn(async () => {});
  const slow: Traversal = { async *rowChunks() { await gate; yield [{ a: 'slow' }] as Row[]; }, cancel };
  const traverseData = vi.fn(async (_id: string, o: TraverseOptions) => (o.limit === 10 ? slow : traversalOf([{ a: 'fast' }])));
  const wrapper = setup(traverseData);
  const { result, rerender } = renderHook(({ l }) => useChartQuery('m', opts(l), 0), { wrapper, initialProps: { l: 10 } });
  await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(1));
  rerender({ l: 20 });
  await waitFor(() => expect(result.current.rows).toEqual([{ a: 'fast' }]));
  await act(async () => { release(); await Promise.resolve(); });
  await waitFor(() => expect(cancel).toHaveBeenCalled());
  expect(result.current.rows).toEqual([{ a: 'fast' }]);
});

test('an error is shown and retry reads again (failures are not cached)', async () => {
  const traverseData = vi.fn()
    .mockRejectedValueOnce(new Error('boom'))
    .mockResolvedValue(traversalOf([{ a: 1 }]));
  const wrapper = setup(traverseData);
  const { result } = renderHook(() => useChartQuery('m', opts(), 0), { wrapper });
  await waitFor(() => expect((result.current.error as Error).message).toBe('boom'));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.rows).toEqual([{ a: 1 }]));
  expect(result.current.error).toBeNull();
  expect(traverseData).toHaveBeenCalledTimes(2);
});

test('null options run nothing', () => {
  const traverseData = vi.fn(async () => traversalOf([]));
  const { result } = renderHook(() => useChartQuery('m', null, 0), { wrapper: setup(traverseData) });
  expect(result.current).toMatchObject({ rows: null, error: null, loading: false });
  expect(traverseData).not.toHaveBeenCalled();
});

test('two hooks mounted together with the same key share one read', async () => {
  const traverseData = vi.fn(async () => traversalOf([{ a: 1 }]));
  const wrapper = setup(traverseData);
  const both = renderHook(() => [useChartQuery('m', opts(), 0), useChartQuery('m', opts(), 0)] as const, { wrapper });
  await waitFor(() => expect(both.result.current[0].rows).toEqual([{ a: 1 }]));
  await waitFor(() => expect(both.result.current[1].rows).toEqual([{ a: 1 }]));
  expect(traverseData).toHaveBeenCalledTimes(1);
});

test('option objects with the same content in another key order share one read', async () => {
  const traverseData = vi.fn(async () => traversalOf([{ a: 1 }]));
  const a: TraverseOptions = { column: ['a'], limit: 5, aggregation: [{ column: 'a', function: 'SUM' }, { column: 'b', function: 'MIN' }] };
  const b: TraverseOptions = { aggregation: [{ function: 'SUM', column: 'a' }, { function: 'MIN', column: 'b' }], limit: 5, column: ['a'] };
  const both = renderHook(() => [useChartQuery('m', a, 0), useChartQuery('m', b, 0)] as const, { wrapper: setup(traverseData) });
  await waitFor(() => expect(both.result.current[1].rows).toEqual([{ a: 1 }]));
  expect(traverseData).toHaveBeenCalledTimes(1);
});

test('a shared read is cancelled only when its last reader leaves', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const cancel = vi.fn(async () => {});
  const slow: Traversal = { async *rowChunks() { await gate; yield [{ a: 1 }] as Row[]; }, cancel };
  const traverseData = vi.fn(async () => slow);
  const wrapper = setup(traverseData);
  const one = renderHook(() => useChartQuery('m', opts(), 0), { wrapper });
  const two = renderHook(() => useChartQuery('m', opts(), 0), { wrapper });
  await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(1));
  one.unmount();
  await act(async () => { await Promise.resolve(); });
  expect(cancel).not.toHaveBeenCalled();
  two.unmount();
  await act(async () => { release(); await Promise.resolve(); });
  await waitFor(() => expect(cancel).toHaveBeenCalled());
  expect(traverseData).toHaveBeenCalledTimes(1);
});

test('a rejection with no reason still ends loading with an error', async () => {
  const traverseData = vi.fn(async () => { throw undefined; });
  const { result } = renderHook(() => useChartQuery('m', opts(), 0), { wrapper: setup(traverseData) });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect((result.current.error as Error).message).toBe('Query failed');
});

test('the row cache keeps at most CHART_CACHE_LIMIT reads and drops the oldest', async () => {
  const traverseData = vi.fn(async () => traversalOf([{ a: 1 }]));
  const wrapper = setup(traverseData);
  const { rerender, result } = renderHook(({ l }) => useChartQuery('m', opts(l), 0), { wrapper, initialProps: { l: 1 } });
  for (let l = 1; l <= CHART_CACHE_LIMIT + 1; l++) {
    rerender({ l });
    await waitFor(() => expect(result.current.rows).not.toBeNull());
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(l));
  }
  // The newest view is still cached; the oldest was evicted and reads again.
  traverseData.mockClear();
  rerender({ l: CHART_CACHE_LIMIT + 1 });
  await act(async () => { await Promise.resolve(); });
  expect(traverseData).not.toHaveBeenCalled();
  rerender({ l: 1 });
  await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(1));
});

test('a reader served from the cache keeps its rows after the cache evicts its key', async () => {
  const traverseData = vi.fn(async () => traversalOf([{ a: 1 }]));
  const wrapper = setup(traverseData);
  const first = renderHook(() => useChartQuery('m', opts(1), 0), { wrapper });
  await waitFor(() => expect(first.result.current.rows).not.toBeNull());
  // A second reader of the same key is served from the cache.
  const reader = renderHook(() => useChartQuery('m', opts(1), 0), { wrapper });
  await waitFor(() => expect(reader.result.current.rows).toEqual([{ a: 1 }]));
  const other = renderHook(({ l }) => useChartQuery('m', opts(l), 0), { wrapper, initialProps: { l: 2 } });
  for (let l = 2; l <= CHART_CACHE_LIMIT + 2; l++) {
    other.rerender({ l });
    await waitFor(() => expect(other.result.current.rows).not.toBeNull());
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(l));
  }
  reader.rerender();
  expect(reader.result.current.rows).toEqual([{ a: 1 }]);
  expect(reader.result.current.loading).toBe(false);
});

test('a query for a subset of a read already made reads nothing and shows its rows on the first render', async () => {
  const traverseData = vi.fn(async () => traversalOf([{ a: 1, b: 2 }]));
  const wrapper = setup(traverseData);
  const both: TraverseOptions = { column: ['a', 'b'], aggregation: [{ column: 'a', function: 'SUM' }, { column: 'b', function: 'SUM' }] };
  const one: TraverseOptions = { column: ['a'], aggregation: [{ column: 'a', function: 'SUM' }] };
  const { result, rerender } = renderHook(({ o }) => useChartQuery('m', o, 0, { pathOf: () => undefined, keepsGrain: () => true }), { wrapper, initialProps: { o: both } });
  await waitFor(() => expect(result.current.rows).not.toBeNull());
  rerender({ o: one });
  expect(result.current.rows).toEqual([{ a: 1, b: 2 }]);
  await act(async () => { await Promise.resolve(); });
  expect(traverseData).toHaveBeenCalledTimes(1);
  // Another mart is never answered from it.
  const other = renderHook(() => useChartQuery('n', one, 0, { pathOf: () => undefined, keepsGrain: () => true }), { wrapper });
  await waitFor(() => expect(other.result.current.rows).not.toBeNull());
  expect(traverseData).toHaveBeenCalledTimes(2);
});

const JOINS = { pathOf: () => undefined, keepsGrain: () => true };
describe('reuse: a cached read that already holds what is needed answers before any read is sent', () => {
  const full = (metric: string): TraverseOptions => ({ column: [metric], aggregation: [{ column: metric, function: 'SUM' }], uniqueCount: [''], filter: [{ column: 's', operator: 'eq', value: 'x' }] });
  const counts: TraverseOptions = { uniqueCount: [''], filter: [{ column: 's', operator: 'eq', value: 'x' }] };
  test('a read for other metrics of the same rules answers the counts, so no second read goes out', async () => {
    const traverseData = vi.fn(async () => traversalOf([{ 'Unique Count': 3, amount: 9 }]));
    const wrapper = setup(traverseData);
    const one = renderHook(() => useChartQuery('m', full('amount'), 0), { wrapper });
    await waitFor(() => expect(one.result.current.rows).not.toBeNull());
    const two = renderHook(() => useChartQuery('m', full('tax'), 0, JOINS, counts), { wrapper });
    await waitFor(() => expect(two.result.current.rows).not.toBeNull());
    expect(traverseData).toHaveBeenCalledTimes(1);
  });
  test('with nothing cached for those rules it sends its own query', async () => {
    const traverseData = vi.fn(async () => traversalOf([{ 'Unique Count': 3 }]));
    const wrapper = setup(traverseData);
    const { result } = renderHook(() => useChartQuery('m', full('tax'), 0, JOINS, { ...counts, filter: [{ column: 's', operator: 'eq', value: 'y' }] }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeNull());
    expect(traverseData).toHaveBeenCalledTimes(1);
    expect(traverseData).toHaveBeenCalledWith('m', full('tax'));
  });
});

test('a held query reads nothing until the hold ends, then reads once; a flight already under way is joined', async () => {
  const traverseData = vi.fn(async () => traversalOf([{ a: 1 }]));
  const wrapper = setup(traverseData);
  const { result, rerender } = renderHook(({ hold }) => useChartQuery('m', opts(), 0, undefined, null, hold), { wrapper, initialProps: { hold: true } });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  expect(traverseData).not.toHaveBeenCalled();
  expect(result.current.rows).toBeNull();
  rerender({ hold: false });
  await waitFor(() => expect(result.current.rows).toEqual([{ a: 1 }]));
  expect(traverseData).toHaveBeenCalledTimes(1);
  rerender({ hold: true });
  rerender({ hold: false });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  expect(traverseData).toHaveBeenCalledTimes(1);
});

test('a hold set while the read is under way does not stop it', async () => {
  const traverseData = vi.fn(async () => { await new Promise((r) => setTimeout(r, 40)); return traversalOf([{ a: 1 }]); });
  const wrapper = setup(traverseData);
  const { result, rerender } = renderHook(({ hold }) => useChartQuery('m', opts(), 0, undefined, null, hold), { wrapper, initialProps: { hold: false } });
  await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(1));
  rerender({ hold: true });
  await waitFor(() => expect(result.current.rows).toEqual([{ a: 1 }]));
  expect(traverseData).toHaveBeenCalledTimes(1);
});

test('a held key whose read starts another way (options null, then the key again) is read once', async () => {
  const traverseData = vi.fn(async () => traversalOf([{ a: 1 }]));
  const wrapper = setup(traverseData);
  const { result, rerender } = renderHook(({ o, hold }: { o: TraverseOptions | null; hold: boolean }) => useChartQuery('m', o, 0, undefined, null, hold), { wrapper, initialProps: { o: opts(10) as TraverseOptions | null, hold: true } });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  rerender({ o: null, hold: true });
  rerender({ o: opts(10), hold: false });
  await waitFor(() => expect(result.current.rows).toEqual([{ a: 1 }]));
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  expect(traverseData).toHaveBeenCalledTimes(1);
});

test('a held key, another key read, then the held key again (Undo) is read once', async () => {
  const traverseData = vi.fn(async () => traversalOf([{ a: 1 }]));
  const wrapper = setup(traverseData);
  const { result, rerender } = renderHook(({ l, hold }) => useChartQuery('m', opts(l), 0, undefined, null, hold), { wrapper, initialProps: { l: 10, hold: true } });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  rerender({ l: 20, hold: false });
  await waitFor(() => expect(result.current.rows).toEqual([{ a: 1 }]));
  rerender({ l: 10, hold: false });
  await waitFor(() => expect(result.current.rows).toEqual([{ a: 1 }]));
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  expect(traverseData).toHaveBeenCalledTimes(2);
});

test('held is true only for a key whose read was skipped by the hold, and ends when the hold does', async () => {
  const traverseData = vi.fn(async () => traversalOf([{ n: 1 }]));
  const wrapper = setup(traverseData);
  const { result, rerender } = renderHook(({ l, hold }) => useChartQuery('m', opts(l), 0, undefined, null, hold), { wrapper, initialProps: { l: 1, hold: true } });
  await waitFor(() => expect(result.current.held).toBe(true));
  expect(result.current.loading).toBe(true);
  expect(traverseData).not.toHaveBeenCalled();
  rerender({ l: 1, hold: false });
  await waitFor(() => expect(result.current.rows).toEqual([{ n: 1 }]));
  expect(result.current.held).toBe(false);
  // A key that reads (no hold) is loading but not held.
  rerender({ l: 2, hold: false });
  expect(result.current.held).toBe(false);
  expect(result.current.loading).toBe(true);
  await waitFor(() => expect(result.current.rows).not.toBeNull());
});

describe('a read under way for a superset', () => {
  const grain = { pathOf: () => undefined, keepsGrain: () => true };
  const wide: TraverseOptions = { column: ['a', 'd'], aggregation: [{ column: 'a', function: 'SUM' }, { column: 'd', function: 'MIN' }] };
  const narrow: TraverseOptions = { column: ['a'], aggregation: [{ column: 'a', function: 'SUM' }] };
  const slow = () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const tr: Traversal = { async *rowChunks() { await gate; yield [{ 'a | SUM': 1, 'd | MIN': 'x' }] as Row[]; }, cancel: async () => {} };
    return { tr, release: () => release() };
  };

  test('is joined by an ask with joins: one read, the rows are the superset ones', async () => {
    const { tr, release } = slow();
    const traverseData = vi.fn(async () => tr);
    const both = renderHook(() => [useChartQuery('m', wide, 0, grain), useChartQuery('m', narrow, 0, grain)] as const, { wrapper: setup(traverseData) });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(1));
    expect(both.result.current[1].loading).toBe(true);
    await act(async () => { release(); await Promise.resolve(); });
    await waitFor(() => expect(both.result.current[1].rows).toEqual([{ 'a | SUM': 1, 'd | MIN': 'x' }]));
    expect(traverseData).toHaveBeenCalledTimes(1);
  });

  test('is not joined by an ask with no joins: it reads for itself', async () => {
    const { tr } = slow();
    const traverseData = vi.fn(async () => tr);
    renderHook(() => [useChartQuery('m', wide, 0, grain), useChartQuery('m', narrow, 0)] as const, { wrapper: setup(traverseData) });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
  });

  test('is not joined across versions or marts', async () => {
    const { tr } = slow();
    const traverseData = vi.fn(async () => tr);
    renderHook(() => [useChartQuery('m', wide, 0, grain), useChartQuery('m', narrow, 1, grain), useChartQuery('other', narrow, 0, grain)] as const, { wrapper: setup(traverseData) });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(3));
  });

  test('leaving the joined read does not cancel it while its owner stays', async () => {
    const { tr, release } = slow();
    const cancel = vi.spyOn(tr, 'cancel');
    const traverseData = vi.fn(async () => tr);
    const wrapper = setup(traverseData);
    const owner = renderHook(() => useChartQuery('m', wide, 0, grain), { wrapper });
    const joiner = renderHook(() => useChartQuery('m', narrow, 0, grain), { wrapper });
    await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(1));
    joiner.unmount();
    await act(async () => { await Promise.resolve(); });
    expect(cancel).not.toHaveBeenCalled();
    await act(async () => { release(); await Promise.resolve(); });
    await waitFor(() => expect(owner.result.current.rows).not.toBeNull());
  });
});

describe('under a HavingContext', () => {
  const grain = { column: ['status', 'country'] };
  const filter = { column: 'revenue', operator: 'gt' as const, value: 100, function: 'SUM' as const };
  const having: Having = { filters: [filter], grain, where: [], keys: { kind: 'fallback' } };
  const under = (traverseData: ReturnType<typeof vi.fn>, h: Having | null) => {
    const base = setup(traverseData);
    return ({ children }: { children: ReactNode }) => <HavingContext.Provider value={h}>{base({ children })}</HavingContext.Provider>;
  };

  test('the read carries the metric filters and the grain', async () => {
    const traverseData = vi.fn(async () => traversalOf([{ a: 1 }]));
    const { result } = renderHook(() => useChartQuery('m', { column: ['status'] }, 0), { wrapper: under(traverseData, having) });
    await waitFor(() => expect(result.current.rows).not.toBeNull());
    expect(traverseData).toHaveBeenCalledWith('m', { column: ['status', 'revenue'], aggregation: [{ column: 'revenue', function: 'SUM' }], filter: [filter], havingGroupBy: grain });
  });

  test('a conflict sends nothing and returns the error', async () => {
    const traverseData = vi.fn(async () => traversalOf([]));
    const { result } = renderHook(() => useChartQuery('m', { column: ['revenue'] }, 0), { wrapper: under(traverseData, having) });
    expect(result.current).toMatchObject({ rows: null, loading: false, held: false });
    expect(result.current.error).toBeInstanceOf(HavingConflictError);
    expect(traverseData).not.toHaveBeenCalled();
  });

  test('no context sends the options unchanged', async () => {
    const traverseData = vi.fn(async () => traversalOf([{ a: 1 }]));
    const { result } = renderHook(() => useChartQuery('m', opts(), 0), { wrapper: setup(traverseData) });
    await waitFor(() => expect(result.current.rows).not.toBeNull());
    expect(traverseData).toHaveBeenCalledWith('m', opts());
  });

  test('a cached read without havingGroupBy does not answer one with it', async () => {
    const traverseData = vi.fn(async () => traversalOf([{ a: 1 }]));
    const ctxWrap = setup(traverseData);
    const joins = joinGrainOf([]);
    const plain = renderHook(() => useChartQuery('m', { column: ['status'] }, 0, joins), { wrapper: ctxWrap });
    await waitFor(() => expect(plain.result.current.rows).not.toBeNull());
    const filtered = renderHook(() => useChartQuery('m', { column: ['status'] }, 0, joins), { wrapper: ({ children }: { children: ReactNode }) => <HavingContext.Provider value={having}>{ctxWrap({ children })}</HavingContext.Provider> });
    await waitFor(() => expect(filtered.result.current.rows).not.toBeNull());
    expect(traverseData).toHaveBeenCalledTimes(2);
  });

  describe('a narrowed read', () => {
    const keys = { kind: 'read' as const, key: 'status', options: { column: ['status', 'revenue'], limit: 501 } };
    const narrowedHaving: Having = { filters: [filter], grain: { column: ['status'] }, where: [], keys };
    const own = { column: 'status', operator: 'not_in' as const, value: ['paid'] };
    const isKeys = (o: TraverseOptions) => o.limit === 501;
    const asKeys = (rows: Row[]) => vi.fn(async (_id: string, o: TraverseOptions) => traversalOf(isKeys(o) ? rows : [{ other: 1 }]));

    test('two narrowed reads cause one keys read; each sends the in rule after it', async () => {
      const traverseData = asKeys([{ status: 'a' }, { status: 'b' }]);
      const wrapper = under(traverseData, narrowedHaving);
      const one = renderHook(() => useChartQuery('m', { column: ['x'], filter: [own] }, 0), { wrapper });
      const two = renderHook(() => useChartQuery('m', { column: ['y'], filter: [own] }, 0), { wrapper });
      await waitFor(() => expect(one.result.current.rows).not.toBeNull());
      await waitFor(() => expect(two.result.current.rows).not.toBeNull());
      expect(traverseData.mock.calls.filter(([, o]) => isKeys(o))).toHaveLength(1);
      expect(traverseData).toHaveBeenCalledWith('m', { column: ['x'], filter: [own, { column: 'status', operator: 'in', value: ['a', 'b'] }] });
    });

    test('waits for the keys read and sends nothing before it', async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => { release = r; });
      const traverseData = vi.fn(async (_id: string, o: TraverseOptions) => { if (isKeys(o)) await gate; return traversalOf(isKeys(o) ? [{ status: 'a' }] : [{ other: 1 }]); });
      const { result } = renderHook(() => useChartQuery('m', { column: ['x'], filter: [own] }, 0), { wrapper: under(traverseData, narrowedHaving) });
      await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(1));
      expect(result.current).toMatchObject({ rows: null, loading: true });
      await act(async () => { release(); await Promise.resolve(); });
      await waitFor(() => expect(result.current.rows).toEqual([{ other: 1 }]));
      expect(traverseData).toHaveBeenCalledTimes(2);
    });

    test('no passing group returns no rows and sends no read of its own', async () => {
      const traverseData = asKeys([]);
      const { result } = renderHook(() => useChartQuery('m', { column: ['x'], filter: [own] }, 0), { wrapper: under(traverseData, narrowedHaving) });
      await waitFor(() => expect(result.current).toMatchObject({ rows: [], loading: false }));
      expect(traverseData).toHaveBeenCalledTimes(1);
    });

    test('a failed keys read is the error, and retry reads the keys again', async () => {
      const traverseData = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(traversalOf([{ status: 'a' }]));
      const { result } = renderHook(() => useChartQuery('m', { column: ['x'], filter: [own] }, 0), { wrapper: under(traverseData, narrowedHaving) });
      await waitFor(() => expect((result.current.error as Error)?.message).toBe('boom'));
      act(() => result.current.retry());
      await waitFor(() => expect(traverseData).toHaveBeenCalledTimes(2));
    });

    test('a grouping the keys cannot follow is a conflict error and sends nothing', () => {
      const traverseData = vi.fn(async () => traversalOf([]));
      const { result } = renderHook(() => useChartQuery('m', { column: ['x'], filter: [own] }, 0), { wrapper: under(traverseData, { ...narrowedHaving, keys: { kind: 'fallback' } }) });
      expect(result.current.error).toBeInstanceOf(HavingConflictError);
      expect(traverseData).not.toHaveBeenCalled();
    });

    test('no narrowed read on screen sends no keys read', async () => {
      const traverseData = asKeys([{ status: 'a' }]);
      const { result } = renderHook(() => useChartQuery('m', { column: ['x'] }, 0), { wrapper: under(traverseData, narrowedHaving) });
      await waitFor(() => expect(result.current.rows).not.toBeNull());
      expect(traverseData.mock.calls.some(([, o]) => isKeys(o))).toBe(false);
    });
  });
});
