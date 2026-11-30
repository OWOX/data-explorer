// The grid's metric filters and the grouping they are checked at, as a chart read carries them (OWOX `havingGroupBy`).
import type { ColumnFilter } from '../filters/build';
import { isCalculatedMetric, type DateTruncRule, type Grouping } from '../model/aggregation';
import type { Schema } from '../model/types';
import type { TraverseFilter, TraverseOptions } from '../sdk/types';
import { buildRowQuery } from '../ui/explorer/useMartRows';

export type HavingGrain = { column: string[]; dateTrunc?: DateTruncRule[] };
/** `filters` holds metric filters only: rules with `function`, and rules on an aggregate-level calculated field. */
export type Having = { filters: TraverseFilter[]; grain: HavingGrain };
/** A chart read that cannot carry the filter on `column`: it groups by that column. */
export type HavingConflict = { kind: 'conflict'; column: string };

export const isConflict = (r: TraverseOptions | HavingConflict): r is HavingConflict => 'kind' in r;

export class HavingConflictError extends Error {
  constructor(column: string) {
    super(`This chart can't apply the table's filter on ${column}: the chart groups by that column.`);
    this.name = 'HavingConflictError';
  }
}

/** The grid's metric filters with their grouping, null when it has none, or `unsupported` when a grouping key cannot go in `havingGroupBy`. */
export function havingOf(schema: Schema, shown: string[], agg: Grouping, filters: ColumnFilter[], slices: ColumnFilter[]): Having | { kind: 'unsupported' } | null {
  // The grid's own rows query decides which filters are sent, so a chart carries exactly the same list.
  const q = buildRowQuery(schema, shown, filters, 0, [], agg, slices);
  const metrics = new Set(schema.filter(isCalculatedMetric).map((f) => f.name));
  const metricFilters = (q.filter ?? []).filter((f) => f.function || metrics.has(f.column));
  if (!metricFilters.length) return null;
  const aggregated = new Set((q.aggregation ?? []).map((a) => a.column));
  const column = (q.column ?? []).filter((c) => !metrics.has(c) && !aggregated.has(c));
  // The backend rejects a joined calculated key and a key it cannot group (ARRAY, STRUCT, JSON, GEOGRAPHY: category `other`).
  for (const name of column) {
    const field = schema.find((f) => f.name === name);
    if (field && ((field.joined && field.isCalculated) || field.category === 'other')) return { kind: 'unsupported' };
  }
  const dateTrunc = (q.dateTrunc ?? []).filter((r) => column.includes(r.column));
  return { filters: metricFilters, grain: { column, ...(dateTrunc.length ? { dateTrunc } : {}) } };
}

/** `o` with the grid's metric filters and grouping added, or the conflict that stops it. */
export function withHaving(o: TraverseOptions, h: Having): TraverseOptions | HavingConflict {
  // A read's own HAVING would move to the grid's grouping with the rest.
  const own = (o.filter ?? []).find((f) => f.function);
  if (own) return { kind: 'conflict', column: own.column };
  const aggregation = [...(o.aggregation ?? [])];
  const aggregated = new Set(aggregation.map((a) => a.column));
  const keys = new Set([...(o.column ?? []).filter((c) => !aggregated.has(c)), ...(o.dateTrunc ?? []).map((r) => r.column)]);
  const column = [...(o.column ?? [])];
  for (const f of h.filters) {
    if (!f.function) continue;
    // Aggregating a column the chart groups by would turn its dimension into a metric.
    if (keys.has(f.column)) return { kind: 'conflict', column: f.column };
    // Appended last: a sort on a column sorts by its first function.
    if (!aggregation.some((a) => a.column === f.column && a.function === f.function)) aggregation.push({ column: f.column, function: f.function });
    if (!column.includes(f.column)) column.push(f.column);
  }
  return { ...o, filter: [...(o.filter ?? []), ...h.filters], ...(column.length ? { column } : {}), ...(aggregation.length ? { aggregation } : {}), havingGroupBy: h.grain };
}
