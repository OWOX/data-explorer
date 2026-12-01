// The grid's metric filters and the grouping they are checked at, as a chart read carries them (OWOX `havingGroupBy`).
import type { ColumnFilter } from '../filters/build';
import { isCalculatedMetric, type DateTruncRule, type Grouping } from '../model/aggregation';
import type { Field, Schema } from '../model/types';
import type { Row, TraverseFilter, TraverseOptions } from '../sdk/types';
import { buildRowQuery } from '../ui/explorer/useMartRows';
import { stable } from './answers';
import { keysOutcome, keysPlan, type KeysPlan } from './havingKeys';

export type HavingGrain = { column: string[]; dateTrunc?: DateTruncRule[] };
/**
 * `filters` holds metric filters only: rules with `function`, and rules on an aggregate-level calculated field.
 * `where` is the table's own WHERE rules and slices, as chart reads receive them: a read with any other rule is narrowed.
 * `keys` is the passing-keys read a narrowed read uses instead of `havingGroupBy`; `keyField` is the field of its group key.
 */
export type Having = { filters: TraverseFilter[]; grain: HavingGrain; where: TraverseFilter[]; keys: KeysPlan; keyField?: Pick<Field, 'category'> };
/** A chart read that cannot carry the table's filters: it groups by the filter's `column`, or (`reason: 'grouping'`) a narrowed read has no usable keys. */
export type HavingConflict = { kind: 'conflict'; column: string } | { kind: 'conflict'; reason: 'grouping' };
/** A narrowed read waiting for the keys read. */
export type HavingPending = { kind: 'pending' };
/** A narrowed read whose keys read found no passing group: it has no rows. */
export type HavingEmpty = { kind: 'empty' };
export type HavingResult = TraverseOptions | HavingConflict | HavingPending | HavingEmpty;

export const isConflict = (r: HavingResult | null): r is HavingConflict => !!r && 'kind' in r && r.kind === 'conflict';
export const isPlan = (r: HavingResult): r is TraverseOptions => !('kind' in r);

export class HavingConflictError extends Error {
  constructor(column?: string) {
    super(column === undefined ? "This chart can't apply the table's filters on aggregates for this grouping." : `This chart can't apply the table's filter on ${column}: the chart groups by that column.`);
    this.name = 'HavingConflictError';
  }
}

/** A read is narrowed when it has a WHERE rule the table does not: the backend would check the metric filters under it. */
export function isNarrowed(o: TraverseOptions, h: Having): boolean {
  const own = new Set(h.where.map(stable));
  return (o.filter ?? []).some((f) => !f.function && !own.has(stable(f)));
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
  const where = (q.filter ?? []).filter((f) => !f.function && !metrics.has(f.column));
  const keys = keysPlan(schema, shown, agg, filters, slices);
  const keyField = keys.kind === 'read' && keys.key !== null ? schema.find((f) => f.name === keys.key) : undefined;
  return { filters: metricFilters, grain: { column, ...(dateTrunc.length ? { dateTrunc } : {}) }, where, keys, ...(keyField ? { keyField } : {}) };
}

/**
 * `o` with the grid's metric filters and grouping added (`havingGroupBy`), or the conflict that stops it.
 * A narrowed read gets the passing keys as an `in` rule instead: `keys` holds the keys read's rows, null while they load.
 */
export function withHaving(o: TraverseOptions, h: Having, keys: Row[] | null = null): HavingResult {
  // A read's own HAVING would move to the grid's grouping with the rest.
  const own = (o.filter ?? []).find((f) => f.function);
  if (own) return { kind: 'conflict', column: own.column };
  if (isNarrowed(o, h)) {
    if (h.keys.kind !== 'read') return { kind: 'conflict', reason: 'grouping' };
    if (!keys) return { kind: 'pending' };
    const out = keysOutcome(h.keys.key, keys, h.keyField);
    if (out.kind === 'fallback') return { kind: 'conflict', reason: 'grouping' };
    if (out.kind === 'empty') return { kind: 'empty' };
    return out.rule ? { ...o, filter: [...(o.filter ?? []), out.rule] } : o;
  }
  const aggregation = [...(o.aggregation ?? [])];
  const aggregated = new Set(aggregation.map((a) => a.column));
  const grouped = new Set([...(o.column ?? []).filter((c) => !aggregated.has(c)), ...(o.dateTrunc ?? []).map((r) => r.column)]);
  const column = [...(o.column ?? [])];
  for (const f of h.filters) {
    if (!f.function) continue;
    // Aggregating a column the chart groups by would turn its dimension into a metric.
    if (grouped.has(f.column)) return { kind: 'conflict', column: f.column };
    // Appended last: a sort on a column sorts by its first function.
    if (!aggregation.some((a) => a.column === f.column && a.function === f.function)) aggregation.push({ column: f.column, function: f.function });
    if (!column.includes(f.column)) column.push(f.column);
  }
  return { ...o, filter: [...(o.filter ?? []), ...h.filters], ...(column.length ? { column } : {}), ...(aggregation.length ? { aggregation } : {}), havingGroupBy: h.grain };
}
