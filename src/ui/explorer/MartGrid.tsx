import { Box, RefreshCw, RotateCcw } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AUTO, keepsUnit } from '../../format/formats';
import { useColumnFormats } from '../../format/useColumnFormats';
import { PAGE_SIZE } from '../../config';
import { columnLetter } from './columnLetters';
import { emptyText, isNumericType, rowsLabel, rawText } from '../format';
import { withJoined, type JoinedSource } from '../../api/blendable';
import { applyDraft, draftOf, isCalculatedMetric, isGrouped, keepVisible, NO_AGGREGATION, outputsOf, outputType, sanitizeAggregation, ungroupableColumn, type Aggregation, type Grouping, type AggregationDraft, type Output } from '../../model/aggregation';
import { forgetSheetSources, isSheetTechnicalField, joinedSheetRowOf, SHEET_ROW_FIELD, sheetRowsWanted, sheetSourceKnown, wantSheetRows, sheetCellLink, sheetRowOf, sheetSourceOf, type SheetSource } from '../../api/sheet-source';
import { columnTitle } from '../../model/fieldLabel';
import { keepEmpty } from '../../model/empty-paths';
import { dropUniqueSorts, keepUnique, uniqueField, uniqueKey, uniquePathsOf, withUniqueColumns } from '../../model/unique-count';
import { ruleNewColumns } from '../../charts/fields';
import { chartSetsOf, usesKeys } from '../../charts/chartSets';
import { keysPlan, useHavingKeys } from '../../charts/havingKeys';
import { readRows } from '../../api/rows';
import { canSuggest, valuesOf, valuesQuery } from '../../filters/valueSuggest';
import { dropOrphanHaving, toTraverseFilters, type ColumnFilter } from '../../filters/build';
import { sliceField } from '../../filters/slice';
import { cardRules, mainOnly, type GridRules } from '../../filters/card-rules';
import { filteredKey } from '../../api/filtered-counts';
import { ChartsBody } from '../../charts/ChartsBody';
import type { MenuItem } from '../../charts/ChartMenu';
import { ConfigMenuSlot } from '../../charts/menuSlot';
import { dropPicksOf } from '../../charts/listMenu';
import { useWidth } from '../../charts/useWidth';
import { cycleSort, defaultSort, sortsOnColumns, type SortDirection, type SortKey } from '../../model/sort';
import { groupMap, moveColumn, moveColumnBy, orderColumns, ownInSchemaOrder } from '../../state/column-order';
import { buildJoinTree, joinableUnder } from '../../state/join-tree';
import { inUsePaths, joinedMartIds, pathTitle, shownOfMart } from '../../state/join-plan';
import type { Field, Model, Schema } from '../../model/types';
import { hasPrimaryKey, keyIsGrouped, primaryKeys } from '../../records/relationships';
import type { Row } from '../../sdk/types';
import type { SavedView } from '../../api/grid-columns';
import { sourceOfModel, useServices, useStore, type GridState } from '../../state/store';
import { ErrorBox, errorMessage } from '../ErrorBox';
import { linkOf } from '../link';
import { Toast } from '../Toast';
import { removedAggregation, unappliedFilter } from './unapplied';
import { Skeleton } from '../Skeleton';
import { Hint } from '../Tooltip';
import { BandTools, BandToolsSlot } from '../bands/BandTools';
import { CardClickContext } from '../bands/CardClick';
import { useLatest } from '../useLatest';
import { PickedIcon } from '../bands/picked';
import type { GridSelection } from './copySelection';
import { ColumnDragLayer } from './ColumnDrag';
import { ColumnMenuEnvContext, type ColumnMenuEnv, type RuleKind } from './ColumnMenu';
import { ConfigMenu, type ConfigMart } from './ConfigMenu';
import { GroupFieldsButton, GroupFieldsPanel } from './GroupFieldsButton';
import { RuleBadges, type RuleMart } from './RuleBadges';
import { ExportMenu } from './ExportMenu';
import { forgetValues, suggestFromSearch } from '../../search/valueMatch';
import { forgetSeenRows, rememberRow } from '../../records/seen-rows';
import { buildRowQuery, forgetGridRows, sheetRowReadable, useMartRows } from './useMartRows';
export { MartGrid } from './SeededGrid';
import { useGridSelection } from './useGridSelection';
import { Gutter, GridRow, HeaderCell, maxWidthOf, outputLabel, sortOf, type ColumnView, type RowActs } from './GridParts';

// The config button that takes focus when a grid mounts: asked for when the main mart is removed and the next mart is promoted,
// because the grid then remounts (DataBand keys it by mart) and the focused button is gone.
let pending: string | null = null;

const askFocusFor = (martId: string | null) => { pending = martId; };
const dropFocusFor = (martId: string) => { if (pending === martId) pending = null; };
/** True once, for the mart that was asked for. */
function takeFocusFor(martId: string): boolean {
  if (pending !== martId) return false;
  pending = null;
  return true;
}
const isFocusAskedFor = (martId: string) => pending === martId;

/** `compute` with its answers kept per path. */
const memoPerPath = <T,>(compute: (path: string) => T) => {
  const kept = new Map<string, T>();
  return (path: string): T => {
    if (!kept.has(path)) kept.set(path, compute(path));
    return kept.get(path)!;
  };
};

/** What a Cmd+click says while the sheet's tab, columns or row numbers are read. It stays up, with the grid's progress bar, until the sheet opens or the wait ends another way. */
const SHEET_LOADING = 'Loading the Google Sheets data…';
/** What the grid says while a shown column cannot be grouped. */
const blockedText = (field: Field) => `"${columnTitle(field)}" can't be grouped: hide it. Array, JSON and struct fields take no aggregation.`;

/** A stable empty sort list, so a memo on it does not rerun each render. */
const NO_SORTS: SortKey[] = [];

/** `saved` is the grid as the reader left it; `filters` only changes when a followed link asks a mounted grid to re-seed. */
type GridSeed = { filters?: ColumnFilter[]; saved?: GridState };

/** Why a grid is a preview: the mart has no primary key, or a part of its key is one a read cannot name (inside a RECORD, or calculated). */
export type NoKey = false | 'missing' | 'hidden';
/** What the page hands the grid: the mart, what it opens with, and where its changes go. */
export type GridProps = { martId: string; model: Model; seed: GridSeed; onChange: (state: GridState, edit?: boolean) => void; onRows?: (label: string | null, grouped?: boolean, noKey?: NoKey, stale?: boolean) => void; /** The rules each card of the report counts, by alias path ('' is the main mart); null when the grid goes away. Told again only when they change. */ onCardRules?: (byPath: ReadonlyMap<string, GridRules> | null) => void; /** The grid begins holding its saves for the saved view: edits from now on are recorded on defaults. */ onHold?: () => void; /** The late saved view replaced parts of the grid a held edit was recorded on: Undo's "before" takes them too. */ onRebase?: (parts: Partial<GridState>) => void; /** The hold ends with nothing to rebase (the grid unmounted, or there was no saved view). */ onRelease?: () => void; /** The grid's total row count, when it is also the main data mart's unfiltered count (a plain read with no main rule: COUNT(*) of the mart, no key needed). */ onTotal?: (total: number, unique: boolean) => void; /** The same total when the read has main rules: the count of those rules (`filteredKey` of them), for the main card. */ onFilteredTotal?: (key: string, n: number, unique: boolean) => void; /** Refresh: the filtered counts of this mart are forgotten and read again. */ onForgetFiltered?: (awaitMain: boolean) => void; /** A Refresh that the grid's own total will answer: the card's count is dimmed until it arrives (no read). */ onCardHold?: () => void; /** Refresh when the grid's next read cannot refresh the card's record count, or a held Refresh whose total did not arrive: the card is counted again. */ onRecount?: () => void };

export const aggOf = (g: GridState | undefined): Aggregation => (g && (g.aggregations?.length || g.dateTrunc?.length) ? { aggregations: g.aggregations ?? [], dateTrunc: g.dateTrunc ?? [] } : NO_AGGREGATION);

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const byField = (m: Record<string, ColumnFilter> | undefined) => Object.entries(m ?? {}).sort(([a], [b]) => a.localeCompare(b));
const stable = (g: GridState) => JSON.stringify([g.columns, byField(g.filters), byField(g.slices), g.sorts, g.limit, g.aggregations ?? [], g.dateTrunc ?? [], g.uniqueCount ?? [], g.emptyPaths ?? [], g.view ?? 'table']);
const sameGrid = (a: GridState, b: GridState) => stable(a) === stable(b);

/** The rules on fields the schema offers (or, with `offered` false, the parked ones on fields it does not). */
const pickOffered = (rules: Record<string, ColumnFilter>, schema: Schema, offered = true) => Object.fromEntries(Object.entries(rules).filter(([k]) => schema.some((f) => f.name === k) === offered));

/** The map with one entry set, or taken out when the value is undefined. */
const withEntry = (m: Record<string, ColumnFilter>, key: string, value: ColumnFilter | undefined) => { const n = { ...m }; if (value) n[key] = value; else delete n[key]; return n; };

/** The member's sorts after a menu choice. With none of their own (null) a choice replaces the default; after that it sets the field's direction where it stands in the order of precedence, or adds it last. Removing drops the field (the member's own empty list is no sort at all). */
const nextSorts = (field: string, direction: SortDirection | null) => (cur: SortKey[] | null): SortKey[] | null => {
  if (direction === null) return cur === null ? [] : cur.filter((s) => s.field !== field);
  if (cur === null) return [{ field, direction }];
  return cur.some((s) => s.field === field) ? cur.map((s) => (s.field === field ? { field, direction } : s)) : [...cur, { field, direction }];
};

const toFilterMap = (list: ColumnFilter[]): Record<string, ColumnFilter> => Object.fromEntries(list.map((f) => [f.field, f]));

export function Grid({ martId, model, schema: native, seed, holdView, lateView, initialColumns, initialSources, initialAgg, onChange, onHold, onRebase, onRelease, onRows, onCardRules, onTotal, onFilteredTotal, onForgetFiltered, onCardHold, onRecount, paused, onRefresh, refreshError }: GridProps & { schema: Schema; paused: boolean; onRefresh: () => void; refreshError: unknown; /** The member's saved view is still being read: its saves wait. */ holdView: boolean; /** The saved view, once a late read delivers it: parts the member has not touched since the grid opened take its values. */ lateView: SavedView | null | undefined; initialColumns: string[]; initialAgg: Aggregation; initialSources: JoinedSource[] | null }) {
  const { columnStore, blendable, chartSettings } = useServices();
  // Set by the open charts body: the hidden columns whose card picks it drops (it holds the loaded settings).
  const pruneCards = useRef<((hidden: string[]) => boolean) | null>(null);
  const pruneChain = useRef<Promise<void>>(Promise.resolve());
  const slot = useContext(BandToolsSlot);
  // The joined marts are read when the mart becomes the main one (the page asks the same loader, so it is one read).
  const [sources, setSources] = useState<JoinedSource[]>(initialSources ?? []);
  // The joined marts are known to this grid (opened with them, or read since): a joined Unique Count is judged only then, until then it is parked.
  const [sourcesRead, setSourcesRead] = useState(!!initialSources);
  // Reading the joined marts failed (cleared when a read starts or succeeds).
  const [joinsFailed, setJoinsFailed] = useState(false);
  // Refresh raises the tick: the joined marts are read again (the loader's entry was dropped), even when the grid opened with them.
  const [refreshTick, setRefreshTick] = useState(0);
  useEffect(() => {
    if (initialSources && refreshTick === 0) return;
    let live = true;
    blendable.get(martId).then((s) => { if (live) { setSources(s); setSourcesRead(true); } }, () => { if (live) setJoinsFailed(true); });
    return () => { live = false; };
  }, [blendable, martId, initialSources, refreshTick]);
  const schema = useMemo(() => withJoined(native, sources), [native, sources]);
  // Create Data Mart reads the joins only once they are known: a mart without joins is an empty list, not an unread one.
  const joinsRead = !!blendable.peek(martId);
  const martStorage = useMemo(() => { const sid = model.marts.get(martId)?.storageId; return model.storages.find((x) => x.id === sid); }, [model, martId]);
  const martTitles = useMemo(() => new Map([...model.marts].map(([id, m]) => [id, m.title])), [model.marts]);
  const { formatOf, memberFormat, setMember: setFormat } = useColumnFormats(martId, schema, model.marts.get(martId)?.title);
  const [{ modelVersion, linkCharts, charts: storeCharts }, dispatch] = useStore();
  // The columns, filters and page the reader left this mart with (a followed link has already written its filters there).
  const [visible, setVisible] = useState(initialColumns);
  // Cell or whole-column selection (see below); a changed column order or set drops it.
  const [selected, setSelected] = useState<GridSelection | null>(null);
  // The functions and date buckets on columns: any of them groups the rows.
  const [agg, setAgg] = useState<Aggregation>(initialAgg);
  // Every rule the member has, applied or not. A filter on a field this visit does not offer (a joined field whose marts could not be read, or one a Refresh
  // took away) is parked: it stays here and is written back with the live ones, but `filters` below leaves it out. When the offered fields change,
  // parked filters on fields now offered are applied after all, and filters on fields no longer offered are parked. Slices (the pre-join rules on joined fields) work the same way.
  const offeredNow = (name: string) => schema.some((f) => f.name === name);
  const [allFilters, setAllFilters] = useState<Record<string, ColumnFilter>>(() => seed.saved?.filters ?? {});
  const [allSlices, setAllSlices] = useState<Record<string, ColumnFilter>>(() => seed.saved?.slices ?? {});
  const filters = useMemo(() => pickOffered(allFilters, schema), [allFilters, schema]);
  // A rule does not need its field on the grid: a filter or slice on a hidden field of the main mart, or of a joined mart in the report (with a shown column or none), applies,
  // because the schema offers every field of the joined marts. A joined mart whose last shown column goes stays in the report with its rules (changeColumns); only Remove from report takes them.
  // Only a field this visit does not offer is parked (the joined marts could not be read, or a Refresh removed the field).
  const slices = useMemo(() => pickOffered(allSlices, schema), [allSlices, schema]);
  const offeredKey = schema.map((f) => f.name).join('\u0000');
  const [seenOffered, setSeenOffered] = useState({ key: offeredKey, schema });
  // What this render has to tell the member (said once, in the toast below).
  const said: string[] = [];
  if (seenOffered.key !== offeredKey) {
    setSeenOffered({ key: offeredKey, schema });
    // The rules that were applied under the old field list and are parked under the new one.
    const goneFrom = (rules: Record<string, ColumnFilter>) => Object.keys(rules).filter((k) => seenOffered.schema.some((f) => f.name === k) && !offeredNow(k));
    const pausedNote = (noun: string, names: string[]) => {
      const titles = names.map((k) => { const was = seenOffered.schema.find((f) => f.name === k); return was ? columnTitle(was) : k; });
      const many = titles.length > 1;
      return `The ${many ? `${noun}s` : noun} on ${titles.join(', ')} ${many ? 'are' : 'is'} paused: ${many ? 'those fields are' : 'that field is'} no longer offered.`;
    };
    const goneSlices = goneFrom(allSlices);
    const gone = goneFrom(allFilters);
    if (goneSlices.length) said.push(pausedNote('slice', goneSlices));
    if (gone.length) said.push(pausedNote('filter', gone));
  }
  // What the member applied that the request leaves out, said once in a toast: an incomplete filter, a function the field no longer allows, a failed Refresh.
  // `stay`: the notice does not hide itself (a wait that ends by its own event, not by a timer).
  const [note, setNote] = useState<{ text: string; stay?: boolean } | null>(null);
  const [seenFailure, setSeenFailure] = useState(refreshError);
  if (seenFailure !== refreshError) {
    setSeenFailure(refreshError);
    if (refreshError) said.push(`Refresh failed: ${errorMessage(refreshError)}. The grid shows what was read before.`);
  }
  // The data marts whose Unique Count is a column (alias paths, '' is the main mart), as the member set them: one that is not offered now is parked here and left out below.
  const [uc, setUc] = useState<string[]>(() => seed.saved?.uniqueCount ?? []);
  // The joined marts kept in the report with no column (alias paths), as the member left them: while the joined marts are unread every path is parked here; once they are read, a path they do not offer (or that has a column) is dropped from this list.
  const [ep, setEp] = useState<string[]>(() => seed.saved?.emptyPaths ?? []);
  // null: the member has set no sort, so rows open newest date first. The default is judged once, from the columns the grid opened with.
  // A Unique Count column is sorted by its row key, so its key counts as a shown column.
  const [own, setOwn] = useState<SortKey[] | null>(() => {
    const sorts = seed.saved?.sorts;
    if (!sorts) return null;
    const kept = sortsOnColumns(sorts, [...visible, ...(seed.saved?.uniqueCount ?? []).map(uniqueKey)]);
    return kept.length || !sorts.length ? kept : null;
  });
  const [fallback] = useState(() => defaultSort(native, visible));
  const sorts = own ?? fallback;
  const [limit, setLimit] = useState(() => seed.saved?.limit ?? PAGE_SIZE);
  // Table or charts. The page (the switch, Undo, a view link) changes it; it is saved with the rest of the view.
  const [view, setView] = useState<GridState['view']>(() => seed.saved?.view);
  const [ownVersion, setVersion] = useState(0);
  // Retry on the grid's error box re-reads the rows only: it must not change the version, which is part of every chart key.
  const [rowsRetry, setRowsRetry] = useState(0);
  // Set by a change the member makes to what the grid shows (a filter, a sort, an aggregation, columns, Reset): the save that follows is one Undo step.
  // Paging, seeding and what is adopted from the page are not edits. The counter is bumped in the handler that makes the change, so both
  // land in one render; the save effect compares it with the last value it saw (an edit that changed nothing saves an identical grid the store drops).
  const [editSeq, setEditSeq] = useState(0);
  const seenSeq = useRef(0);
  const markEdit = useCallback(() => setEditSeq((n) => n + 1), []);
  // A change to what the grid shows: one Undo step, and the rows start again from the first page.
  const edit = useCallback((change: () => void) => { markEdit(); change(); setLimit(PAGE_SIZE); }, [markEdit, setLimit]);
  // A model reload re-reads what is shown too: its counter joins the grid's own, and each only ever goes up.
  const version = ownVersion + modelVersion;
  // Re-seed the filters when a followed link asks for new ones on this same mart (adjust state during render).
  const [seededFrom, setSeededFrom] = useState(seed.filters);
  if (seededFrom !== seed.filters) {
    setSeededFrom(seed.filters);
    if (seed.filters) {
      setAllFilters(toFilterMap(seed.filters));
      // A followed link replaces the member's rules with its own filters: the slices of the old view do not carry over.
      setAllSlices({});
      setLimit(PAGE_SIZE);
    }
  }

  // The grid as the store keeps it: the parked rules are in it, and the empty lists are left out.
  const current = useMemo<GridState>(() => ({
    columns: visible, filters: allFilters, ...(Object.keys(allSlices).length ? { slices: allSlices } : {}), sorts: own, limit,
    ...(agg.aggregations.length ? { aggregations: agg.aggregations } : {}), ...(agg.dateTrunc.length ? { dateTrunc: agg.dateTrunc } : {}), ...(uc.length ? { uniqueCount: uc } : {}), ...(ep.length ? { emptyPaths: ep } : {}), ...(view ? { view } : {}),
  }), [visible, allFilters, allSlices, own, limit, agg, view, uc, ep]);

  // The page changes this grid too (a card click adds or takes out a joined mart's columns, Undo puts them back): what the store
  // holds is adopted when it is not what the grid already shows. The grid's own changes reach the store through the effect below.
  const [seenSaved, setSeenSaved] = useState(seed.saved);
  // Columns adopted from the page (Undo, Redo, a card click) are the member's columns now: they are saved like a picker change.
  // Each adoption is a fresh array (and below a fresh object), so two in a row with equal content still re-run the save effect.
  const [adopted, setAdopted] = useState<string[] | null>(null);
  // An aggregation adopted alone (Undo of a function or bucket) is persisted too, so a reopened plugin does not read the stale one.
  const [adoptedAgg, setAdoptedAgg] = useState<Aggregation | null>(null);
  if (seed.saved !== seenSaved) {
    setSeenSaved(seed.saved);
    const saved = seed.saved;
    if (saved && saved.columns.length > 0 && !sameGrid(saved, current)) {
      setView(saved.view);
      setVisible(saved.columns);
      setAgg(aggOf(saved));
      setUc(saved.uniqueCount ?? []);
      setEp(saved.emptyPaths ?? []);
      if (!sameList(saved.columns, visible)) { setAdopted([...saved.columns]); setSelected(null); }
      else if (JSON.stringify(aggOf(saved)) !== JSON.stringify(agg)) setAdoptedAgg({ ...aggOf(saved) });
      setAllFilters(saved.filters);
      setAllSlices(saved.slices ?? {});
      setOwn(saved.sorts);
      setLimit(saved.limit);
    }
  }

  useEffect(() => { if (adopted) { columnStore.save(martId, adopted); columnStore.saveAggregation(martId, agg); } }, [adopted, columnStore, martId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (adoptedAgg) columnStore.saveAggregation(martId, adoptedAgg); }, [adoptedAgg, columnStore, martId]);

  // An edit made while the saved view was still being read waits for it, then is saved.
  useEffect(() => { if (holdView) onHold?.(); }, [holdView]); // eslint-disable-line react-hooks/exhaustive-deps
  // A grid that goes away ends its hold: nothing is left to rebase.
  useEffect(() => () => onRelease?.(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const heldView = useRef<SavedView | null>(null);
  const viewKey = useRef<string | null>(null);
  // The parts of the view as the grid opened with them: a part still equal to this is one the member has not changed.
  const [opened] = useState(() => ({ filters: JSON.stringify(allFilters), slices: JSON.stringify(allSlices), sorts: JSON.stringify(own), limit, view: JSON.stringify(view ?? null), uc: JSON.stringify(uc), ep: JSON.stringify(ep) }));
  // When the late saved view arrives, the parts the member has not touched take its values and their own parts stay (adjusted during render, like the seed above).
  const [mergedLate, setMergedLate] = useState<{ view: SavedView | null; /** The parts that took the saved view's values (the member had not changed them). */ taken?: Partial<GridState> } | null>(null);
  if (!holdView && lateView !== undefined && !mergedLate) {
    if (!lateView) setMergedLate({ view: null });
    else {
      const f = JSON.stringify(allFilters) !== opened.filters ? allFilters : lateView.filters;
      const sl = JSON.stringify(allSlices) !== opened.slices ? allSlices : (lateView.slices ?? {});
      // The saved sorts are held to the columns shown, as the on-time seed does.
      const lateKeys = [...visible, ...(lateView.uniqueCount ?? []).map(uniqueKey)];
      const lateSorts = lateView.sorts && (sortsOnColumns(lateView.sorts, lateKeys).length || !lateView.sorts.length ? sortsOnColumns(lateView.sorts, lateKeys) : null);
      const so = JSON.stringify(own) !== opened.sorts ? own : lateSorts;
      const lim = limit !== opened.limit ? limit : lateView.limit;
      const vw = JSON.stringify(view ?? null) !== opened.view ? view : lateView.view;
      const un = JSON.stringify(uc) !== opened.uc ? uc : (lateView.uniqueCount ?? []);
      const emp = JSON.stringify(ep) !== opened.ep ? ep : (lateView.emptyPaths ?? []);
      setAllFilters(f); setAllSlices(sl); setOwn(so); setLimit(lim); setView(vw); setUc(un); setEp(emp);
      const taken: Partial<GridState> = {};
      if (f !== allFilters) taken.filters = f;
      if (sl !== allSlices) taken.slices = Object.keys(sl).length ? sl : undefined;
      if (JSON.stringify(own) === opened.sorts) taken.sorts = so;
      if (limit === opened.limit) taken.limit = lim;
      if (JSON.stringify(view ?? null) === opened.view) taken.view = vw;
      if (JSON.stringify(uc) === opened.uc) taken.uniqueCount = un.length ? un : undefined;
      if (JSON.stringify(ep) === opened.ep) taken.emptyPaths = emp.length ? emp : undefined;
      setMergedLate({ view: { filters: f, ...(Object.keys(sl).length ? { slices: sl } : {}), sorts: so, limit: lim, ...(vw ? { view: vw } : {}), ...(un.length ? { uniqueCount: un } : {}), ...(emp.length ? { emptyPaths: emp } : {}) }, taken });
    }
  }
  // The held edit is saved once the hold ends: as it stands if the saved view never came, else merged over it. An edit still held when the grid
  // unmounts is dropped, not saved: it was made on defaults and would erase the saved view. (Declared before the save effect below, so the merged key is known to it.)
  useEffect(() => {
    if (!mergedLate) return;
    const held = heldView.current;
    heldView.current = null;
    if (mergedLate.view) viewKey.current = JSON.stringify(mergedLate.view);
    const out = mergedLate.view ?? held;
    if (held && out) columnStore.saveView(martId, out);
    // The held edit was recorded on top of the defaults: Undo of it returns to the saved view, not to the defaults that would be saved over it.
    if (mergedLate.taken) onRebase?.(mergedLate.taken);
    else onRelease?.();
  }, [mergedLate]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every change to what the grid shows is saved with the columns (after the same pause); what the grid opened with is not written back.
  useEffect(() => {
    const v: SavedView = { filters: current.filters, ...(current.slices ? { slices: current.slices } : {}), sorts: current.sorts, limit: current.limit, ...(current.view ? { view: current.view } : {}), ...(current.uniqueCount ? { uniqueCount: current.uniqueCount } : {}), ...(current.emptyPaths ? { emptyPaths: current.emptyPaths } : {}) };
    const key = JSON.stringify(v);
    const last = viewKey.current;
    viewKey.current = key;
    if (last !== null && last !== key) { if (holdView) heldView.current = v; else columnStore.saveView(martId, v); }
  }, [current, columnStore, martId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const edit = editSeq !== seenSeq.current; seenSeq.current = editSeq; onChange(current, edit); }, [current, editSeq]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every data mart's columns sit together: the main mart's own, then each joined mart's in the order it was added.
  const shown = useMemo(() => orderColumns(visible, sources), [visible, sources]);
  // The marts kept with no column that apply: some field of the mart is offered by the path and no column of the grid is one of them. With the joined marts unread, a path is parked, not dropped.
  const epNow = useMemo(() => (sourcesRead ? keepEmpty(ep, schema, shown) : ep), [sourcesRead, ep, schema, shown]);
  if (sourcesRead && !sameList(epNow, ep)) setEp(epNow);
  /** The joined marts the band shows as selected: those with a field among the columns, then the ones kept with none. */
  const joinedMarts = useMemo(() => joinedMartIds(shown, sources, epNow).map((id) => ({ id, title: model.marts.get(id)?.title ?? id })), [shown, sources, epNow, model.marts]);
  if (!sameList(shown, visible)) setVisible(shown);
  // The shown columns and the empty marts as the latest edit left them, before the render that shows them.
  const shownNow = useRef(shown);
  const emptyNow = useRef(epNow);
  useLayoutEffect(() => { shownNow.current = shown; emptyNow.current = epNow; });
  // Rules of a column that is no longer shown go with it; any function or bucket left groups the rows (no default order then: it may name nothing shown).
  const keptAgg = useMemo(() => keepVisible(agg, shown), [agg, shown]);
  const aggNow = useMemo(() => sanitizeAggregation(keptAgg, schema), [keptAgg, schema]);
  // The Unique Counts that apply: the mart offers the metric and (for a joined mart) a column of it is shown, or the report keeps it with no column. With the joined marts unread, a joined path is parked, not dropped.
  const ucNow = useMemo(() => keepUnique(uc, schema, shown, epNow), [uc, schema, shown, epNow]);
  if (sourcesRead && !sameList(ucNow, uc)) {
    setUc(ucNow);
    // A metric dropped here (a Refresh changed what a mart offers) takes the member's sort on its column with it.
    const lost = uc.filter((p) => !ucNow.includes(p));
    if (lost.length) setOwn(dropUniqueSorts(own, lost));
  }
  // A Unique Count groups the rows, like a function does.
  const gridAgg = useMemo<Grouping>(() => (ucNow.length ? { ...aggNow, uniqueCount: ucNow } : aggNow), [aggNow, ucNow]);
  // A rule that was applied and is dropped now (a Refresh narrowed the functions the field allows) is not silent: the toast says it was removed.
  const removed = removedAggregation(keptAgg, aggNow, schema);
  const [seenRemoved, setSeenRemoved] = useState('');
  if (seenRemoved !== (removed?.key ?? '')) {
    setSeenRemoved(removed?.key ?? '');
    if (removed) {
      said.push(removed.text);
      // A HAVING filter on a function that was just removed goes with it, in the same render as the toast.
      // A parked filter belongs to a field this visit does not offer, so aggNow never holds its rule: it is checked against the raw rules, minus the ones just removed.
      const dropped = keptAgg.aggregations.filter((r) => !aggNow.aggregations.includes(r));
      const parkedRules = agg.aggregations.filter((r) => !dropped.includes(r));
      setAllFilters((cur) => {
        const applied = pickOffered(cur, schema);
        const parked = pickOffered(cur, schema, false);
        const kept = dropOrphanHaving(applied, aggNow.aggregations);
        const keptParked = dropOrphanHaving(parked, parkedRules);
        return kept === applied && keptParked === parked ? cur : { ...keptParked, ...kept };
      });
    }
  }
  if (said.length) setNote({ text: said.join(' ') });
  const grouped = isGrouped(gridAgg);
  // Grouped with no sort of the member's own: the first group key ascending, so "Load more" pages never reshuffle.
  // From the schema's order, not the grid's: moving a column must not change the query.
  const firstKey = schema.find((f) => shown.includes(f.name) && !aggNow.aggregations.some((r) => r.column === f.name))?.name;
  const gridSorts = useMemo<SortKey[]>(() => (grouped ? (own?.length ? own : firstKey ? [{ field: firstKey, direction: 'asc' }] : []) : sorts), [grouped, own, sorts, firstKey]);
  const pks = primaryKeys(native);
  const wanted = useMemo(() => shown.flatMap((name) => schema.find((f) => f.name === name) ?? []), [shown, schema]);
  // A shown array, JSON or struct column with no rule would be a GROUP BY key the warehouse or the backend refuses: no grouped query goes out until it is hidden.
  const blocked = ungroupableColumn(wanted, gridAgg);
  // The grid's reads name the Google Sheets row number only once a Cmd+click needed it (kept for the session): until then no read carries it. The tick shows the change to this grid.
  const { ctx: sheetCtx } = useServices();
  const [, setSheetTick] = useState(0);
  const sheetRows = sheetRowsWanted(sheetCtx, martId);
  const query = useMemo(() => buildRowQuery(schema, shown, Object.values(filters), limit, gridSorts, gridAgg, Object.values(slices), sheetRows), [schema, shown, filters, slices, gridSorts, limit, gridAgg, sheetRows]);
  // A folded band reads nothing: the query it last read stays, and a change made meanwhile is read once it opens.
  const [asked, setAsked] = useState(query);
  if (!paused && !blocked && asked !== query) setAsked(query);
  // Charts read their own queries: the grid's rows query is paused (not dropped, which would change its key and re-read on the way back to Table).
  const charts = view === 'charts';
  // Charts take the box the table last had (at most 32rem), so switching modes does not move the bands below.
  // A grid that opens in Charts has never measured a table: it takes the full 32rem.
  const frame = useRef<HTMLDivElement>(null);
  // A ref, not state: a re-render on every resize of the table would reach an open column menu and drop its Apply.
  const tableHeight = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = frame.current;
    if (charts || !el) return;
    // Full screen stretches the frame: that height is not the table's, so it is not kept.
    const measure = () => { const h = el.getBoundingClientRect().height; if (h > 0 && !el.closest('.dm-full')) tableHeight.current = h; };
    measure();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [charts]);
  const calculated = useMemo(() => new Set(schema.filter((f) => f.isCalculated).map((f) => f.name)), [schema]);
  const calculatedMetrics = useMemo(() => new Set(schema.filter(isCalculatedMetric).map((f) => f.name)), [schema]);
  // Opening Export in Charts reads the grid's rows for that query, so Copy to clipboard and Copy SQL work there; a later change to the query pauses it again.
  // While the menu is open it follows the query (an Undo there reads again); reopening it after a failed read tries again.
  const [exportFor, setExportFor] = useState<typeof asked | undefined>(undefined);
  const [exportOpen, setExportOpen] = useState(false);
  // A blocked grid unmounts the menu without a close: it counts as closed.
  if (blocked && exportOpen) setExportOpen(false);
  // The mart's own stored columns, the hidden ones a read names (its key) included: none adds a join or a grouping.
  const ownPlain = useMemo(() => new Set([...native.filter((f) => !f.isCalculated), ...(native.hiddenFields ?? [])].map((f) => f.name)), [native]);
  const { rows: read, loading: reading, error, hasMore, run, errorRunId, total, counted } = useMartRows(martId, asked, version + rowsRetry, charts && !exportOpen && exportFor !== asked, !!asked?.column?.some((c) => calculated.has(c)) || !!asked?.filter?.some((r) => calculatedMetrics.has(r.column)), modelVersion, ownPlain);
  const failed = !!error;
  const onExportOpen = (open: boolean) => {
    setExportOpen(open);
    // On close too: a read the open menu started for a newer query is not aborted by the close.
    setExportFor(asked);
    if (open && charts && failed) setRowsRetry((v) => v + 1);
  };
  const rows = blocked || charts ? null : read;
  const loading = reading && !blocked && !charts;
  const byName = useMemo(() => new Map(schema.map((f) => [f.name, f])), [schema]);
  // One output per column, or one per function of an aggregated column.
  // A mart's Unique Count column follows that mart's own columns (they are together, in group order).
  const outputs = useMemo(() => {
    const base = outputsOf(wanted.map((f) => f.name), aggNow);
    if (!ucNow.length) return base;
    const make = (path: string): Output => ({ key: uniqueKey(path), column: uniqueKey(path), unique: path, sortable: true });
    // A joined mart kept with no column shows its Unique Count alone, after the marts with columns; the main mart's leads when it has no column.
    return withUniqueColumns(base, (o) => byName.get(o.column)?.joined?.aliasPath ?? '', ucNow, make);
  }, [wanted, aggNow, ucNow, byName]);
  // The stand-in fields of the Unique Count columns, by row key.
  const uniqueFields = useMemo(() => new Map(ucNow.map((p) => { const src = sources.find((x) => x.aliasPath === p); return [uniqueKey(p), uniqueField(p, src && { martId: src.martId, label: src.label })] as const; })), [ucNow, sources]);
  const fieldOf = useCallback((o: Output) => (o.unique !== undefined ? uniqueFields.get(o.key)! : byName.get(o.column)!), [uniqueFields, byName]);
  // A HAVING filter on a function that was just taken off goes in the same step, and the new rules are remembered.
  const applyAgg = useCallback((next: Aggregation) => {
    setAgg(next);
    setAllFilters((cur) => dropOrphanHaving(cur, next.aggregations));
    columnStore.saveAggregation(martId, next);
  }, [columnStore, martId]);
  const changeAgg = useCallback((column: string, draft: AggregationDraft) => edit(() => applyAgg(applyDraft(column, draft, agg))), [agg, applyAgg, edit]);
  // Shown columns that cannot take part in a grouped query: another column's Apply would group the rows and strand them.
  const blockers = useMemo(() => wanted.filter((f) => f.category === 'other').map((f) => ({ name: f.name, title: columnTitle(f) })), [wanted]);
  // What the header and each cell read of a column, resolved once per column: the type after any function, and the format that type allows.
  const columnViews = useMemo<ColumnView[]>(() => outputs.map((o) => {
    const field = fieldOf(o);
    if (o.unique !== undefined) return { output: o, field, lead: true, type: field.type, format: AUTO, maxWidth: maxWidthOf(field), numeric: true };
    const type = outputType(field, o.fn);
    return { output: o, field, lead: outputs.find((x) => x.column === o.column) === o, type, format: keepsUnit(o.fn) ? formatOf(o.column, type) : AUTO, maxWidth: maxWidthOf(field), numeric: !o.bucket && isNumericType(type) };
  }), [outputs, fieldOf, formatOf]);

  // While the member has no sort of their own, a click replaces the default with that column ascending (the
  // default's own column included), so a default never rides along as a second sort; after that the normal cycle.
  const toggleSort = useCallback((field: string) => edit(() => setOwn((cur) => (cur === null ? [{ field, direction: 'asc' }] : cycleSort(cur, field)))), [edit, setOwn]);
  // The menu's sort choices. With no sort of the member's own, a choice replaces the default (as a title click does); after that it sets the
  // column's direction where it stands in the order of precedence, or adds it last, which is what the title's first click does. Removing
  // drops the column, and removing the default's own column leaves the member's own empty list (no sort at all).
  const setSort = useCallback((field: string, direction: SortDirection | null) => edit(() => setOwn(nextSorts(field, direction))), [edit, setOwn]);
  // The implicit first-key sort is sent and exported but not shown: no arrow, no aria-sort, so the first click is not a no-op.
  const shownSorts = useMemo(() => (grouped ? (own ?? []) : gridSorts), [grouped, own, gridSorts]);
  // A mart's Unique Count on or off: one Undo step. Off, its sort goes with it, so no ordering is left that the reader cannot see.
  const setUnique = useCallback((path: string, on: boolean) => edit(() => {
    // From the member's own list, so a joined path parked until its marts are read stays.
    setUc(on ? [...uc.filter((p) => p !== path), path] : uc.filter((p) => p !== path));
    if (!on) setOwn((cur) => { const kept = cur && cur.filter((x) => x.field !== uniqueKey(path)); return cur && cur.length > 0 && kept!.length === 0 ? null : kept; });
  }), [edit, uc, setUc, setOwn]);
  const toggleUnique = useCallback((path: string) => setUnique(path, !ucNow.includes(path)), [setUnique, ucNow]);
  const removeUnique = useCallback((path: string) => setUnique(path, false), [setUnique]);
  // A hidden column's sort is dropped with it, so no ordering is left that the reader cannot see.
  const changeColumns = useCallback((picked: string[], more?: (cur: Aggregation) => Aggregation) => {
    const cols = orderColumns(picked, sources);
    markEdit();
    // A card's saved pick of a column the member hides goes with it: through the open charts body, else straight in the store. Never from a load, so a failed or late read keeps every pick.
    const hidden = visible.filter((n) => !cols.includes(n));
    if (hidden.length > 0) {
      if (!pruneCards.current?.(hidden)) {
        // One load then save at a time per mart, so two quick hides do not both start from the same saved doc. The read is the server's (it waits for this tab's own saves): another tab's newer doc is never written over. The store copy follows, with no Undo step.
        const fromLink = linkCharts[martId] ? storeCharts[martId] : undefined;
        const read = () => (fromLink ? Promise.resolve(fromLink) : chartSettings.load(martId));
        pruneChain.current = pruneChain.current.then(read).then((cur) => { const next = dropPicksOf(cur, new Set(hidden)); if (next !== cur) { dispatch({ type: 'saveCharts', martId, settings: next }); chartSettings.save(martId, next); } }).catch(() => {});
      }
    }
    shownNow.current = cols;
    setVisible(cols);
    const nextAgg = keepVisible(more ? more(agg) : agg, cols);
    // A HAVING filter on a hidden column's function goes with it, in the same step.
    if (nextAgg !== agg) applyAgg(nextAgg);
    // A joined mart that has no column left stays in the report, kept empty (from any way of hiding its last column); one that got a column leaves the empty paths.
    // Its filters, slices and Unique Count stay and are still sent.
    const lost = [...inUsePaths(visible, sources)].filter(Boolean).filter((p) => !inUsePaths(cols, sources).has(p));
    const nextEp = sourcesRead ? keepEmpty([...ep, ...lost], schema, cols) : ep;
    emptyNow.current = nextEp;
    if (!sameList(nextEp, ep)) setEp(nextEp);
    // The Unique Count of a joined mart that no longer has a column or a place in the report goes (kept as it is while the joined marts are unread).
    const ucKept = sourcesRead ? keepUnique(uc, schema, cols, nextEp) : uc;
    if (!sameList(ucKept, uc)) setUc(ucKept);
    setOwn((cur) => { const kept = cur && sortsOnColumns(cur, [...cols, ...ucKept.map(uniqueKey)]); return cur && cur.length > 0 && kept!.length === 0 ? null : kept; });
    // A joined mart that has no column left remembers what it was showing, as its own field names. No empty pick is saved: it would wipe the pick it came with.
    const left = joinedMartIds(visible, sources).filter((m) => !joinedMartIds(cols, sources).includes(m));
    columnStore.save(martId, cols);
    for (const m of left) columnStore.saveLastShown(m, shownOfMart(visible, uc, sources, m));
    return !sameList(cols, visible);
  }, [shownNow, sources, markEdit, agg, applyAgg, visible, columnStore, chartSettings, dispatch, martId, setVisible, setOwn, setUc, setEp, sourcesRead, uc, ep, schema, linkCharts, storeCharts]);
  // A moved column keeps its sorts, filters and functions: only the order changes, and it is one Undo step. The cell selection is dropped (its columns moved).
  const reorder = useCallback((cols: string[]) => {
    if (cols === shown) return;
    markEdit();
    setVisible(cols);
    columnStore.save(martId, cols);
    setSelected(null);
  }, [shown, markEdit, columnStore, martId]);
  const rowsAmount = rows ? rowsLabel(rows.length, hasMore, total) : null;
  // The Data band's title row shows the no-primary-key warning, so it is told whether this grid is a plain preview.
  // `hidden`: the mart has a key but a read cannot name it, so no row can be opened by it. Only `missing` is warned about.
  const noKey: NoKey = grouped || pks.length > 0 ? false : hasPrimaryKey(native) ? 'hidden' : 'missing';
  // A layout effect, so the label dims and undims in the frame the grid does. Dimmed only while a read runs.
  const rowsRunning = loading;
  useLayoutEffect(() => { onRows?.(rowsAmount, grouped, noKey, rowsRunning); }, [rowsAmount, grouped, noKey, rowsRunning]); // eslint-disable-line react-hooks/exhaustive-deps
  const cardClick = useContext(CardClickContext);
  // One cell per data mart over its columns, main first; only when a joined mart is on screen.
  const groups = useMemo(() => {
    // A group is a mart at one alias path ('' for the main mart), so a mart joined under two parents is two groups.
    const inUse = [...inUsePaths(shown, sources, epNow)].filter(Boolean);
    const out: { id: string; path: string; title: string; icon: string | null | undefined; description: string | null | undefined; span: number; main: boolean }[] = [];
    for (const o of outputs) {
      const f = fieldOf(o);
      const id = f.joined?.martId ?? martId;
      const path = f.joined?.aliasPath ?? '';
      const source = f.joined ? sources.find((x) => x.aliasPath === path) : undefined;
      const last = out[out.length - 1];
      if (last && last.path === path) last.span += 1;
      else out.push({ id, path, title: (f.joined ? (source ? pathTitle(source, inUse, sources) : f.joined.label) : model.marts.get(id)?.title) ?? id, icon: model.marts.get(id)?.icon, description: model.marts.get(id)?.description, span: 1, main: !f.joined });
    }
    return out;
  }, [outputs, fieldOf, model, martId, shown, sources, epNow]);
  // The tree of the report, shared by the path marts and what can join under each path.
  const tree = useMemo(() => buildJoinTree(martId, shown, sources, epNow), [martId, shown, sources, epNow]);
  // The marts the report joins through or keeps without a column of theirs: the menus list their fields too. Titled against every path of the tree, so two paths to one mart read apart.
  // `empty` marks the ones kept on purpose: the config menu lists those with the report's marts, and they can be removed.
  const pathMarts = useMemo(() => {
    const treePaths = [...tree.nodes.keys()];
    return [...tree.nodes.values()].flatMap((n) => {
      const source = (n.bare || n.empty) && sources.find((x) => x.aliasPath === n.path);
      return source ? [{ path: n.path, martId: n.martId, title: pathTitle(source, treePaths, sources), icon: model.marts.get(n.martId)?.icon, description: model.marts.get(n.martId)?.description, fields: source.fields, empty: !!n.empty }] : [];
    });
  }, [tree, sources, model.marts]);
  // Which rules some field of a data mart carries, for the marks on its row in the config menu. A slice only counts on a joined field, an aggregation only on a shown column.
  const rulesOf = useCallback((fields: Field[]) => ({
    filter: fields.some((f) => !!allFilters[f.name]),
    slice: fields.some((f) => !!allSlices[f.name] && !!f.joined),
    aggregate: fields.some((f) => aggNow.aggregations.some((r) => r.column === f.name) || aggNow.dateTrunc.some((r) => r.column === f.name)),
  }), [allFilters, allSlices, aggNow]);
  // What can join one hop under a path, as config menu rows (only the marts the member can read). Each path is worked out once per input, when the menu first asks:
  // it asks again for every parent on every render. A candidate is titled against the tree and its sibling candidates, so two joins to one mart under one parent read apart.
  const joinable = useMemo(() => memoPerPath((path: string): ConfigMart[] => {
    const offered = joinableUnder(tree, sources, path).filter((x) => model.marts.get(x.martId)?.accessible === true);
    const titled = [...tree.nodes.keys(), ...offered.map((x) => x.aliasPath)];
    return offered.map((x) => ({
      path: x.aliasPath, title: pathTitle(x, titled, sources), icon: model.marts.get(x.martId)?.icon, description: model.marts.get(x.martId)?.description,
      main: false, shown: false, fields: x.fields, rules: rulesOf(x.fields),
    }));
  }), [tree, sources, model.marts, rulesOf]);
  // A remove button is off while its click is being applied, so a second click cannot put the mart back.
  const [removing, setRemoving] = useState(false);
  const head = useRef<HTMLTableSectionElement>(null);
  // The fields panel a group cell's (+) opened, by the mart's path. Held here, not in the cell: unticking the mart's last column takes the cell away.
  const [addFields, setAddFields] = useState<{ path: string; anchor: HTMLElement } | null>(null);
  const reanchorAddFields = useCallback((b: HTMLElement) => setAddFields((cur) => (cur && cur.anchor !== b && b.dataset.groupAdd === cur.path ? { ...cur, anchor: b } : cur)), []);
  const addButton = useCallback(() => (addFields ? head.current?.querySelector<HTMLElement>(`[data-group-add="${CSS.escape(addFields.path)}"]`) ?? null : null), [addFields]);
  const remove = (g: { id: string; path: string; main: boolean }) => {
    // Taking the main mart away promotes the next one and the grid remounts (DataBand keys it by mart): the new grid focuses its config button.
    // The columns as they are now: a change may have gone out just before (a Clear or an untick), and the render's groups know nothing of it.
    const promoted = g.main ? joinedMartIds(shownNow.current, sources, emptyNow.current)[0] ?? null : null;
    askFocusFor(promoted);
    setRemoving(true);
    // A joined group takes only its own columns: the marts joined through it keep theirs and stay joined through it. The main group deselects the main mart.
    (g.main ? cardClick(g.id, { only: 'deselect' }) : cardClick(g.id, { removePaths: [g.path] })).catch(() => undefined).finally(() => {
      setRemoving(false);
      // Nothing remounted (the click did nothing): the request must not wait for a later mount.
      if (promoted) setTimeout(() => dropFocusFor(promoted), 1000);
    });
  };
  const configSlot = useContext(ConfigMenuSlot);
  useEffect(() => {
    if (!isFocusAskedFor(martId)) return;
    const button = configSlot?.querySelector<HTMLElement>('[data-config-button]');
    if (button && takeFocusFor(martId)) button.focus();
  }, [groups, martId, configSlot]);
  // The marts kept with no column count too: with one, the main mart can be removed. Its last own column stays only while another mart has columns.
  // One that shows a Unique Count column is a group of the grid already.
  const emptyMarts = pathMarts.filter((m) => m.empty && !groups.some((g) => g.path === m.path));
  // The main mart is in the report even with no column (Clear, or its last one unticked): it has no group then, but is listed and removable like the rest.
  const mainEmpty = !groups.some((g) => g.main);
  const several = groups.length + emptyMarts.length + (mainEmpty ? 1 : 0) > 1;
  const ownNames = useMemo(() => new Set(native.map((f) => f.name)), [native]);
  // The data marts that offer a Unique Count (a hidden or composite key counts): their panel in the config menu has the row for it.
  const uniqueOffered = useMemo(() => new Set(uniquePathsOf(schema)), [schema]);
  const fieldsOf = (g: { main: boolean; path: string }) => (g.main ? native : sources.filter((x) => x.aliasPath === g.path).flatMap((x) => x.fields));
  // The config menu's data marts: the ones with a column in grid order, then the ones kept with none (listed with them, and removable), then the ones the report only joins through.
  const mainGroup = { id: martId, path: '', title: model.marts.get(martId)?.title ?? martId, icon: model.marts.get(martId)?.icon, description: model.marts.get(martId)?.description, span: 0, main: true };
  const configMarts: ConfigMart[] = [
    ...(mainEmpty ? [mainGroup, ...groups] : groups).map((g): ConfigMart => ({
      path: g.path, title: g.title, icon: g.icon, description: g.description, main: g.main, shown: true, fields: fieldsOf(g), rules: rulesOf(fieldsOf(g)),
      unique: uniqueOffered.has(g.path) ? { on: ucNow.includes(g.path), onToggle: () => toggleUnique(g.path) } : undefined,
      // `remove` reads the latest columns ref, but only when the menu calls it, never while rendering.
      // eslint-disable-next-line react-hooks/refs
      remove: several || !g.main ? { onRemove: () => remove(g), disabled: removing } : undefined,
    })),
    ...emptyMarts.map((m): ConfigMart => ({
      path: m.path, title: m.title, icon: m.icon, description: m.description, main: false, shown: true, fields: m.fields, rules: rulesOf(m.fields),
      // eslint-disable-next-line react-hooks/refs
      remove: { onRemove: () => remove({ id: m.martId, path: m.path, main: false }), disabled: removing },
    })),
    ...pathMarts.filter((m) => !m.empty).map((m): ConfigMart => ({ path: m.path, title: m.title, icon: m.icon, description: m.description, main: false, shown: false, fields: m.fields, rules: rulesOf(m.fields) })),
  ];
  const configByPath = new Map(configMarts.map((m) => [m.path, m]));
  // A mart taken out of the report closes its fields panel.
  const addMart = addFields ? configByPath.get(addFields.path) : undefined;
  if (addFields && !addMart) setAddFields(null);
  // The marts the rule badges list fields under: the report's marts in grid order, then the joined marts that are not in the report but still hold a rule
  // (it can be left over after the main mart changed): it is still sent, so the member must be able to see and take it off.
  const ruleMarts = ((): RuleMart[] => {
    const reportPaths = new Set(configMarts.filter((m) => m.shown).map((m) => m.path));
    const holding = sources.filter((x) => !reportPaths.has(x.aliasPath) && x.fields.some((f) => allFilters[f.name] || allSlices[f.name]));
    const titled = [...tree.nodes.keys(), ...holding.map((x) => x.aliasPath)];
    return [
      ...configMarts.filter((m) => m.shown),
      ...holding.map((x): RuleMart => ({ path: x.aliasPath, title: pathTitle(x, titled, sources), icon: model.marts.get(x.martId)?.icon, fields: x.fields })),
    ];
  })();
  /** Takes every rule of a kind off the grid, as one Undo step. Removing the aggregations takes the HAVING filters on them too; a Unique Count is not an aggregation here and stays. */
  const removeRules = (kind: RuleKind) => edit(() => {
    if (kind === 'filter') setAllFilters({});
    else if (kind === 'slice') setAllSlices({});
    else applyAgg(NO_AGGREGATION);
  });
  // One menu per view, at one place in the tree (here in Table, in the charts body in Charts), so an open menu survives a re-render; a view switch closes it.
  const renderConfig = (chartItems?: MenuItem[]): ReactNode => configSlot && createPortal(
    <>
      <ConfigMenu marts={configMarts} joinable={joinable} visible={shown} onChange={changeColumns} chartItems={chartItems} />
      <RuleBadges marts={ruleMarts} filters={allFilters} slices={allSlices} offered={(name) => byName.has(name)} onRemove={removeRules} />
    </>, configSlot,
  );
  const hasFilters = Object.keys(filters).length > 0;
  const hasSorts = own !== null;
  const hasSlices = Object.keys(allSlices).length > 0;
  // A rule on a field of a data mart that is not in the report joins the mart with no column (its path goes to the empty paths); a mart already in the report adds nothing.
  const joinEmpty = useCallback((names: string[]) => {
    const cur = emptyNow.current;
    const inUse = inUsePaths(shownNow.current, sources, cur);
    const add = [...new Set(names.flatMap((n) => { const p = byName.get(n)?.joined?.aliasPath; return p !== undefined && !inUse.has(p) ? [p] : []; }))];
    if (!add.length) return;
    emptyNow.current = [...cur, ...add];
    setEp(emptyNow.current);
  }, [sources, byName, setEp, emptyNow, shownNow]);
  /** A click on a chart mark: the same step as a filter edit (so Undo covers it), one filter per column. */
  const applyChartFilters = (add: ColumnFilter[]) => {
    // A filter the column cannot take as it stands (a blank value) is left out, with the same note a filter edit gives.
    const usable = add.filter((f) => { const field = schema.find((x) => x.name === f.field); const unapplied = unappliedFilter(f, field); if (unapplied) setNote({ text: unapplied }); return !!field && !unapplied; });
    if (!usable.length) return;
    edit(() => { joinEmpty(usable.map((f) => f.field)); setAllFilters((cur) => ({ ...cur, ...Object.fromEntries(usable.map((f) => [f.field, f])) })); });
  };
  /** One slice per joined field; an unusable one (a blank value, a field that is not joined) is left out with the same note a filter edit gives. */
  const setSlice = useCallback((name: string, f: ColumnFilter | undefined) => {
    const field = schema.find((x) => x.name === name);
    // A slice only makes sense on a joined field (the backend refuses one on the main mart), so nothing else is stored.
    if (f && !field?.joined) return;
    const unapplied = f && field ? unappliedFilter(f, sliceField(field)) : null;
    if (unapplied) setNote({ text: unapplied });
    edit(() => setAllSlices((cur) => withEntry(cur, name, f)));
  }, [schema, edit, setNote]);
  const setFilter = useCallback((name: string, f: ColumnFilter | undefined) => {
    const unapplied = f ? unappliedFilter(f, schema.find((x) => x.name === name)) : null;
    if (unapplied) setNote({ text: unapplied });
    edit(() => setAllFilters((cur) => withEntry(cur, name, f)));
  }, [schema, edit, setNote]);
  // The suggested values of a text input: the distinct values of the column under the grid's rules without its own (a filter's menu leaves out the filter, a slice's the slice).
  const { ctx } = useServices();
  const mainKey = useMemo(() => hasPrimaryKey(native), [native]);
  const valuesFor = useCallback((field: Field, scope: 'filter' | 'slice') => {
    if (!canSuggest(field)) return null;
    // The distinct values of the rows already on the grid show at once, and still do when the mart has no key to read the rest with.
    const loaded = valuesOf(rows ?? [], field);
    if (!mainKey) return { key: JSON.stringify([martId, field.name, 'rows']), loaded };
    const without = (all: Record<string, ColumnFilter>, drop: boolean) => Object.values(all).filter((f) => !(drop && f.field === field.name));
    const filter = toTraverseFilters(schema, without(filters, scope === 'filter').filter((f) => !f.fn), without(slices, scope === 'slice'));
    const query = valuesQuery(field, filter);
    return { key: JSON.stringify([martId, query]), loaded, load: async (signal: AbortSignal, fresh: boolean) => {
      // With no other rule the read is the one a smart search made: its values answer it unless this is a reload.
      const kept = !fresh && filter.length === 0 ? suggestFromSearch(ctx, martId, field) : null;
      return kept ?? valuesOf(await readRows(ctx, martId, query, { signal }), field);
    } };
  }, [mainKey, schema, filters, slices, martId, ctx, rows]);
  const menuEnv = useMemo<ColumnMenuEnv>(() => {
    // The columns with a field that is not shown added where ticking it in a data mart's fields panel would put it (a joined field goes last, with its mart); null when it is shown already.
    const withField = (name: string): string[] | null => {
      if (shown.includes(name)) return null;
      return byName.get(name)?.joined ? [...shown, name] : [...ownInSchemaOrder(shown, native.map((f) => f.name), new Set([...shown.filter((c) => ownNames.has(c)), name])), ...shown.filter((c) => !ownNames.has(c))];
    };
    return {
      sorts: shownSorts, toggleSort, filters, slices,
      // Filter and Slice add no column: a hidden field stays hidden and its rule still reaches the query.
      // A rule on a field of a data mart that is not in the report first joins it with no column, in the same edit, so Undo takes both back. Clearing a rule adds nothing.
      setSlice: (name, f) => { if (f && byName.get(name)?.joined) edit(() => joinEmpty([name])); setSlice(name, f); },
      setFilter: (name, f) => { if (f) edit(() => joinEmpty([name])); setFilter(name, f); },
      // Aggregate, Sort and Format on a field that is not a column first show it, in the same edit, so Undo takes both back.
      setSort: (field, direction) => {
        const cols = withField(field);
        if (!cols) { setSort(field, direction); return; }
        edit(() => { changeColumns(cols, (cur) => ruleNewColumns({ ...cur, uniqueCount: ucNow }, [byName.get(field)!])); setOwn(nextSorts(field, direction)); });
      },
      isAggregated: (column) => aggNow.aggregations.some((r) => r.column === column) || aggNow.dateTrunc.some((r) => r.column === column),
      draftOf: (column) => draftOf(column, aggNow),
      blockerFor: (name) => blockers.find((b) => b.name !== name)?.title,
      changeAgg: (column, draft) => {
        const cols = withField(column);
        if (!cols) { changeAgg(column, draft); return; }
        edit(() => changeColumns(cols, (cur) => applyDraft(column, draft, cur)));
      },
      formatOf, memberFormat,
      setFormat: (column, f) => {
        const cols = withField(column);
        if (cols) edit(() => changeColumns(cols, (cur) => ruleNewColumns({ ...cur, uniqueCount: ucNow }, [byName.get(column)!])));
        setFormat(column, f);
      },
      isShown: (name) => shown.includes(name),
      outputOf: (name) => outputs.find((o) => o.column === name) ?? { key: name, column: name, sortable: true },
      canHide: () => shown.length > 1,
      hide: (name) => changeColumns(shown.filter((n) => n !== name)),
      canMove: (name, dir) => moveColumnBy(shown, name, dir, sources) !== shown,
      move: (name, dir) => reorder(moveColumnBy(shown, name, dir, sources)),
      typeOf: (f, o) => outputType(f, o.fn),
      sortable: !charts,
      valuesFor,
      removeUnique,
    };
  }, [removeUnique, valuesFor, shownSorts, toggleSort, setSort, filters, slices, setSlice, setFilter, aggNow, blockers, changeAgg, formatOf, memberFormat, setFormat, shown, joinEmpty, ownNames, changeColumns, sources, reorder, charts, byName, native, outputs, edit, setOwn, ucNow]);
  // Measured for the charts: their panels are as wide as the visible grid, not the (wider) table.
  const { ref: scroller, width: scrollerWidth } = useWidth<HTMLDivElement>(charts);
  const closeAddFields = useCallback((refocus: boolean) => {
    const b = addButton();
    setAddFields(null);
    if (refocus) (b ?? scroller.current)?.focus();
  }, [addButton, scroller]);
  const owner = useMemo(() => groupMap(sources), [sources]);
  // A filter on a calculated metric is an aggregate filter: the charts follow it through the keys read, never as a plain rule.
  const metricNames = useMemo(() => new Set(schema.filter(isCalculatedMetric).map((f) => f.name)), [schema]);
  const traverseFilters = useMemo(() => toTraverseFilters(schema, Object.values(filters).filter((f) => !f.fn && !metricNames.has(f.field)), Object.values(slices)), [schema, filters, slices, metricNames]);
  // A HAVING filter keeps whole groups, so the charts get the passing group keys as an `in` rule instead of the filter itself.
  const keysRead = useMemo(() => keysPlan(schema, shown, gridAgg, Object.values(filters), Object.values(slices)), [schema, shown, gridAgg, filters, slices]);
  const keyField = useMemo(() => (keysRead.kind === 'read' && keysRead.key ? schema.find((f) => f.name === keysRead.key) : undefined), [keysRead, schema]);
  // The scorecard read waits while the charts are not shown, the band is folded, the grid is blocked, or no number column is shown (the scorecards have nothing to read). The keys read waits for something that uses its rule (a scorecard, or a visible chart that resolves on any field of the report's marts): the charts draw hidden fields too and must follow a HAVING filter, but nothing else is billed.
  const reportGroups = useMemo(() => (mainEmpty ? [{ path: '', title: model.marts.get(martId)?.title ?? martId, icon: model.marts.get(martId)?.icon }, ...groups] : groups), [mainEmpty, model, martId, groups]);
  const sets = useMemo(() => chartSetsOf(schema, shown, aggNow, martId, groups, reportGroups, pathMarts, sources), [schema, shown, aggNow, martId, groups, reportGroups, pathMarts, sources]);
  const savedHere = storeCharts[martId];
  const usesKeysNow = useMemo(() => usesKeys(savedHere, sets.cf, sets.chart), [savedHere, sets]);
  const having = useHavingKeys(martId, keysRead, keyField, version, !charts || paused || !!blocked || !usesKeysNow);
  const chartFilter = useMemo(() => (having.rule ? [...traverseFilters, having.rule] : traverseFilters), [traverseFilters, having.rule]);
  // What each card counts: its own rules (the main card's filters, a joined card's slices). The page reads them, once per rule set, and shows them on the cards.
  const byPath = useMemo(() => cardRules(schema, traverseFilters, martId), [schema, traverseFilters, martId]);
  // The card's count is COUNT(*) of the main mart. The grid's total is the same number when the read is plain (a Table, no group, no function, no Unique Count)
  // and every rule of it is a main-card rule: a joined column or a slice never changes the main row count, a rule on a joined or calculated field would.
  // No key is needed. `asked` stays as it was while the band is paused, so the read itself is checked too, not only the grid's present grouping.
  const mainRules = byPath.get('')?.rules ?? [];
  const answersMain = (q: typeof query) => !charts && !grouped && !q.aggregation?.length && !q.dateTrunc?.length && !q.uniqueCount?.length && !!q.column && mainOnly(schema, q.filter ?? []);
  // The unfiltered count is what a Refresh can hold the card for: with main rules the card shows a filtered count, read again by the page.
  const holdable = (q: typeof query) => answersMain(q) && mainRules.length === 0;
  // While the grid's own read will answer the main card (a plain Table read with main rules, not yet settled), the page must not read that count itself.
  const settledNow = asked === query && !reading;
  const awaitGrid = mainRules.length > 0 && !paused && !blocked && answersMain(query) && !settledNow;
  const sentRules = useMemo((): ReadonlyMap<string, GridRules> => {
    const main = byPath.get('');
    return main && awaitGrid ? new Map<string, GridRules>(byPath).set('', { ...main, awaitGrid: true }) : byPath;
  }, [byPath, awaitGrid]);
  const rulesKey = JSON.stringify([...sentRules]);
  // No "sent" guard: under StrictMode the effects run, clean up and run again, and the null of the cleanup must be answered by the rules.
  useLayoutEffect(() => { onCardRules?.(sentRules); }, [rulesKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => () => onCardRules?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  // The main rules of the read the total came from, which may be an older ask than the grid's present rules.
  const askedRules = asked ? cardRules(schema, asked.filter ?? [], martId).get('')?.rules ?? [] : [];
  const askedRulesKey = JSON.stringify(askedRules);
  // Only a total a read of this mount asked for: a cached result must not restart the card's 24 h or overwrite a newer count.
  const plainTotal = !!asked && answersMain(asked) && counted.total !== null && counted.fresh && !counted.exact;
  // A qualifying Refresh dims the card (no read) and waits for the grid's total, which sets it. Any other end of the wait counts the card once.
  const holding = useRef<number | null>(null);
  const recountRef = useRef(onRecount);
  useLayoutEffect(() => { recountRef.current = onRecount; });
  const totalSent = useRef('');
  useLayoutEffect(() => {
    if (!plainTotal || counted.total === null) return;
    const sent = `${version}:${counted.total}:${askedRulesKey}`;
    if (totalSent.current === sent) return;
    totalSent.current = sent;
    if (askedRules.length === 0) {
      holding.current = null;
      onTotal?.(counted.total, hasPrimaryKey(native));
    } else onFilteredTotal?.(filteredKey(martId, askedRules, model.marts.get(martId)?.dataLastUpdatedAt ?? null), counted.total, hasPrimaryKey(native));
  }, [plainTotal, counted.total, version, askedRulesKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const h = holding.current;
    if (h === null) return;
    const over = !paused && asked === query && !reading && version === h;
    if (error || !holdable(query) || (over && !plainTotal)) { holding.current = null; recountRef.current?.(); }
  });
  useLayoutEffect(() => () => { if (holding.current !== null) recountRef.current?.(); }, []);
  // A HAVING filter alone counts when the charts follow it, so their "No rows match the filters." is true.
  const hasChartFilters = Object.values(filters).some((f) => !f.fn && !metricNames.has(f.field)) || !!having.rule || having.gate?.kind === 'empty';
  const { marksOf, colMark, pickHeader, startDrag, dragOver, pickCell, cancelDragClick, onCopy, onGridKey, dragMoved } = useGridSelection(rows, outputs, charts, selected, setSelected, scroller, head, fieldOf);
  const openRow = (row: Row) => {
    if (dragMoved.current) return;
    const pk = Object.fromEntries(pks.map((k) => [k, row[k]]));
    // Hand the row over: the Row band shows it at once. Only the main mart's own fields count (a joined column has another name, a calculated field may be grouped by the grid's other columns).
    // Rows still shown for an older ask (a newer read is in flight) are not what the current columns say they are: no seed then.
    if (!grouped && asked && !reading) rememberRow(ctx, martId, pk, { row, columns: (asked.column ?? []).filter((c) => ownPlain.has(c)), stamp: modelVersion });
    dispatch({ type: 'openRecord', martId, sourceOf: sourceOfModel(model), pk });
  };
  // The rows are memoised, so what they call must keep its identity: they reach the latest handlers through this one object.
  // Cmd or Ctrl click: the sheet opens on the cell the value was imported from, when the cell's data mart is a Google Sheets one. Anything else is said in the toast.
  // How many reads of a sheet's tab and columns a Cmd+click is waiting for.
  const [sheetReads, setSheetReads] = useState(0);
  // A Cmd+click that is waiting for the grid to read the sheet row numbers: the row it was on, and what to open once its number is here.
  const [sheetPending, setSheetPending] = useState<{ row: Row; source: SheetSource; name: string; title: string; waiting: { text: string } } | null>(null);
  const openSheetLink = async (source: SheetSource, name: string, title: string, n: number | null) => {
    // With no row (an aggregated value, or a joined cell that may hold several joined rows) the sheet opens with the field's whole column selected.
    const link = sheetCellLink(source, name, n);
    const note = link.at === 'sheet' ? 'The sheet\'s tab could not be read (the lookup needs the Editor role): the spreadsheet opens without the cell.'
      // The connector's own fields have no column in the sheet: the row or the tab is all there is to open, and nothing is missing.
      : (link.at === 'tab' || link.at === 'row') && !isSheetTechnicalField(name) ? `The sheet column of "${title}" was not found: its ${link.at === 'tab' ? 'tab' : 'row'} opens instead.` : null;
    if (note) setNote({ text: note });
    await ctx.ui.openExternal(link.url).catch(() => undefined);
  };
  const openSheetCell = async (ri: number, ci: number) => {
    const row = rows?.[ri];
    const o = outputs[ci];
    if (!row || !o) return;
    const f = fieldOf(o);
    const title = outputLabel(f, o);
    // A URL keeps what Cmd+click did before whenever no sheet cell can be opened: it opens, with nothing to say.
    const href = linkOf(rawText(row[o.key]));
    const say = (text: string) => { if (href) void ctx.ui.openExternal(href).catch(() => undefined); else setNote({ text }); };
    const id = f.joined?.martId ?? martId;
    // A Unique Count and a calculated field are computed from no one column of the sheet.
    const stored = o.unique === undefined && !f.isCalculated;
    let source: SheetSource | null = null;
    if (stored) {
      const connector = model.marts.get(id)?.connectorName;
      // The first click in a data mart reads its sheet's tab and columns through OWOX, which takes a moment: the bar and the toast say so. A kept read answers at once, with neither.
      const waiting = sheetSourceKnown(ctx, id, connector) ? null : { text: SHEET_LOADING, stay: true };
      if (waiting) { setNote(waiting); setSheetReads((n) => n + 1); }
      try { source = await sheetSourceOf(ctx, id, connector); } catch (e) { say(`The Google Sheets source of "${title}" could not be read: ${errorMessage(e)}`); return; } finally {
        if (waiting) { setSheetReads((n) => n - 1); setNote((cur) => (cur === waiting ? null : cur)); }
      }
    }
    if (!source) { say(`"${title}" is not backed by a Google Sheets document.`); return; }
    // An aggregated value comes from several rows of the sheet: a function's result, a date bucket, any cell of a grouped row, a join that counts its rows.
    const aggregated = !!o.fn || !!o.bucket || grouped || /^COUNT/i.test(f.joined?.aggregateFunction ?? '');
    // The main mart's sheet row is read once a click asks for it; a joined mart's only as a shown column.
    const path = f.joined?.aliasPath;
    const rowField = f.joined ? schema.find((x) => !!x.joined && x.joined.aliasPath === path && (x.joined.originalName ?? x.name) === SHEET_ROW_FIELD) : undefined;
    const n = aggregated ? null : f.joined ? joinedSheetRowOf(rowField, row) : sheetRowOf(row[SHEET_ROW_FIELD]);
    const name = f.joined ? (f.joined.originalName ?? f.name) : f.name;
    // A main data mart's own row is one row of the sheet, and its number may not be read yet.
    if (n === null && !aggregated && !f.joined) {
      if (SHEET_ROW_FIELD in row || !sheetRowReadable(schema, shown, Object.values(filters))) {
        say(`The sheet row of this row could not be read: ${SHEET_ROW_FIELD in row ? 'the row holds no number for it' : `the data mart has no "${SHEET_ROW_FIELD}" field, or the grid shows or filters by a calculated metric`}.`);
        return;
      }
      // The first click that needs the numbers: the grid reads its rows once more with the number in them, and keeps reading it for the session. The sheet opens when they are here.
      const waiting = { text: SHEET_LOADING, stay: true };
      wantSheetRows(ctx, martId);
      setSheetTick((t) => t + 1);
      setNote(waiting);
      setSheetPending({ row, source, name, title, waiting });
      return;
    }
    await openSheetLink(source, name, title, n);
  };
  const latestSheet = useLatest({ openSheetLink, pks });
  useEffect(() => {
    const p = sheetPending;
    if (!p) return;
    const done = (text?: string) => { setSheetPending(null); setNote((cur) => (cur === p.waiting ? (text ? { text } : null) : cur)); };
    // The rows went away before the numbers came: the click opens nothing, and says so unless the grid already shows why.
    if (error || blocked || charts) { done(error || blocked ? undefined : 'The sheet rows were not read: the table was left before they arrived. Cmd+click the cell again.'); return; }
    // The read is out. Once it is back its rows are the ones the current query asked for: a row that then lacks the number ends the wait below, it does not prolong it.
    if (reading || !rows || asked !== query) return;
    // The view changed to one that cannot carry the number: nothing more will arrive.
    if (!asked?.column?.includes(SHEET_ROW_FIELD)) { done('The sheet rows could not be read for this view. Cmd+click the cell again.'); return; }
    // The clicked row among the new rows: by its key, or with no key by every value it had.
    const by = latestSheet.current.pks.length ? latestSheet.current.pks : Object.keys(p.row);
    const found = rows.filter((r) => by.every((k) => JSON.stringify(r[k]) === JSON.stringify(p.row[k])));
    if (found.length !== 1) { done(found.length ? 'The rows now hold their sheet rows. Cmd+click the cell again.' : 'The row was not found among the rows read again: it may have changed. Cmd+click a cell again.'); return; }
    const n = sheetRowOf(found[0]![SHEET_ROW_FIELD]);
    if (n === null) { done('The sheet row of this row could not be read: the row holds no number for it.'); return; }
    done();
    void latestSheet.current.openSheetLink(p.source, p.name, p.title, n);
  }, [sheetPending, rows, reading, error, blocked, charts, asked, query, latestSheet, setNote]);
  const latest = useLatest({ startDrag, dragOver, pickCell, pickHeader, openRow, openSheetCell, dragMoved });
  const rowActs = useMemo<RowActs>(() => ({
    startDrag: (r, c, e) => latest.current.startDrag(r, c, e),
    dragOver: (r, c, e) => latest.current.dragOver(r, c, e),
    pickCell: (r, c, e) => {
      const dragged = latest.current.dragMoved.current;
      latest.current.pickCell(r, c, e);
      // The cell is selected as by any click; the row's record stays closed. A click that ended a drag or stretched a block opens nothing.
      if (dragged || e.shiftKey || !(e.metaKey || e.ctrlKey)) return;
      e.stopPropagation();
      // The second click of a double click opens nothing more.
      if (e.detail > 1) return;
      void latest.current.openSheetCell(r, c);
    },
    pickRow: (r, e) => { latest.current.pickHeader('row', r, e.shiftKey); if (e.shiftKey) e.stopPropagation(); },
    open: (row) => latest.current.openRow(row),
  }), [latest]);
  // A grouped row is one record when every part of the main mart's key is a group column (shown, no function, no date bucket): it opens by the key values in the row.
  const keyGrouped = keyIsGrouped(pks, shown, aggNow);
  const clickable = pks.length > 0 && (!grouped || keyGrouped);

  return (
    <ColumnMenuEnvContext.Provider value={menuEnv}>
    {/* The table's last measured height is a ref on purpose: a re-render on every resize would reach an open column menu and drop its Apply. */}
    {/* eslint-disable-next-line react-hooks/refs */}
    <div ref={frame} className={`dm-grid-frame flex max-h-[32rem] min-h-0 flex-col${charts ? ' dm-grid-frame-charts' : ''}`} style={charts && tableHeight.current ? { height: tableHeight.current } : undefined}>
      {!charts && renderConfig()}
      {addFields && addMart && <GroupFieldsPanel mart={addMart} anchor={addFields.anchor} button={addButton} visible={shown} onChange={changeColumns} onClose={closeAddFields} />}
      <Toast onDismiss={() => setNote(null)} stamp={note} persistent={!!note?.stay} returnTo={() => scroller.current}>{note?.text}</Toast>
      <BandTools slot={slot}>
        <button type="button" disabled={!hasFilters && !hasSorts && !hasSlices} onClick={() => edit(() => { setAllFilters({}); setAllSlices({}); setOwn(null); })} className="inline-flex h-8 items-center gap-1 rounded-md border bg-card px-2.5 text-sm hover:bg-accent disabled:opacity-50"><RotateCcw className="size-4" />Reset</button>
        <button type="button" onClick={() => { if (holdable(query)) { holding.current = version + 1; onCardHold?.(); } else { holding.current = null; onRecount?.(); } onForgetFiltered?.(mainRules.length > 0 && answersMain(query)); onRefresh(); forgetGridRows(ctx, martId); forgetSheetSources(ctx); forgetSeenRows(ctx, martId); forgetValues(ctx, martId); setJoinsFailed(false); setRefreshTick((n) => n + 1); setVersion((v) => v + 1); }} className="inline-flex h-8 items-center gap-1 rounded-md border bg-card px-2.5 text-sm hover:bg-accent"><RefreshCw className="size-4" />Refresh</button>
        {!blocked && <ExportMenu martId={martId} martTitle={model.marts.get(martId)?.title ?? martId} schema={schema} visible={shown} aggregation={aggNow} uniqueCount={ucNow} filters={Object.values(filters)} slices={Object.values(slices)} sorts={gridSorts} ownSorts={own ?? NO_SORTS} rows={blocked ? null : read} hasMore={hasMore} loading={reading && !blocked} failed={charts && failed} charts={charts} onOpenChange={onExportOpen} run={run} storage={martStorage} joinsFailed={joinsFailed && !joinsRead} sources={joinsRead ? sources : undefined} edges={model.edges} titles={martTitles} joinedMarts={joinedMarts} />}
      </BandTools>
      {(loading || sheetReads > 0 || !!sheetPending) && <div role="progressbar" aria-label={sheetReads > 0 || sheetPending ? 'Loading the Google Sheets data' : 'Loading rows'} className="dm-busybar" />}
      <div ref={scroller} data-scroll-root="" tabIndex={0} onKeyDown={charts ? undefined : onGridKey} onCopy={charts ? undefined : onCopy} onClickCapture={cancelDragClick} aria-busy={(loading && !!rows) || undefined} className={`dm-grid-root min-h-0 flex-1 overflow-auto ${loading && rows ? 'dm-stale' : ''}`}>
        <table className="dm-grid w-full border-collapse">
          <thead ref={head} className="dm-head sticky top-0 z-10">
            <tr aria-hidden data-chrome>
              <th data-chrome rowSpan={3} className="dm-chrome dm-corner" />
              {outputs.map((o, i) => <th key={o.key} data-chrome {...(o.unique === undefined ? { 'data-letter-column': o.column } : {})} data-selected={colMark(i)} onClick={charts ? undefined : (e) => pickHeader('col', i, e.shiftKey)} className="dm-chrome dm-letter">{columnLetter(i)}</th>)}
              <th data-chrome className="dm-chrome dm-letter w-full" />
            </tr>
            <tr data-group-row>
                {groups.map((g) => (
                  <th key={g.path} data-group={g.id} data-group-path={g.path} colSpan={g.span} scope="colgroup" onClick={(e) => {
                    // Only a click on the cell itself (its title, not something portalled out of it) drops a column or row selection.
                    const t = e.target as HTMLElement;
                    if (!e.currentTarget.contains(t)) return;
                    if (selected?.kind === 'col' || selected?.kind === 'row') setSelected(null);
                  }} className="dm-gh dm-gh-edge overflow-hidden px-1 py-1 text-left font-semibold">
                    <div className="flex min-w-0 items-center gap-1">
                      <span className="inline-flex shrink-0 text-muted-foreground"><PickedIcon icon={g.icon} fallback={Box} size={14} /></span>
                      <span data-title-text="" className="truncate">{g.title}</span>
                      {g.description?.trim() && <span className="dm-reveal"><Hint text={g.description} label={`About ${g.title}`} /></span>}
                      <span aria-hidden className="min-w-0 flex-1" />
                      {configByPath.has(g.path) && <GroupFieldsButton path={g.path} title={g.title} expanded={addFields?.path === g.path} onToggle={(b) => setAddFields((cur) => (cur?.path === g.path ? null : { path: g.path, anchor: b }))} onMount={reanchorAddFields} />}
                    </div>
                  </th>
                ))}
                {/* Carries the line under the tabs to the card's edge. */}
                <th aria-hidden className="dm-gh-fill w-full p-0" />
              </tr>
            <tr>
              {columnViews.map((c) => (
                <th key={c.output.key} {...(c.output.unique === undefined ? { 'data-column': c.output.column } : {})} aria-sort={!charts && c.output.sortable ? sortOf(shownSorts, c.output.column) : 'none'} className={`dm-th ${c.maxWidth} overflow-hidden text-left font-medium`}><HeaderCell field={c.field} output={c.output} lead={c.lead} /></th>
              ))}
              {/* Takes the width the columns leave over, so the line under the header runs the whole card. */}
              <th aria-hidden className="dm-th dm-th-fill w-full p-0" />
            </tr>
          </thead>
          {/* ChartsBody renders its own <tbody>: nesting one in another makes the parser pull the headers out of the table. */}
          {charts ? <ChartsBody pruneRef={pruneCards} blockedNote={blocked ? blockedText(blocked) : null} martId={martId} schema={schema} shown={shown} agg={aggNow} filter={chartFilter} havingNote={having.fallback} gate={having.gate} groups={groups} reportGroups={reportGroups} pathMarts={pathMarts} renderConfig={renderConfig} version={version} paused={paused} hasFilters={hasChartFilters} sources={sources} formatOf={formatOf} scrollerWidth={scrollerWidth} onFilter={applyChartFilters} />
          : <tbody>
            {blocked ? <tr><Gutter /><td colSpan={outputs.length + 1} className="p-4 text-sm text-muted-foreground" role="alert">{blockedText(blocked)}</td></tr>
              : error ? <tr><Gutter /><td colSpan={outputs.length + 1} className="p-4"><ErrorBox error={error} onRetry={() => { setRowsRetry((v) => v + 1); }} context={{ dataMartId: martId, options: asked, runId: errorRunId }} /></td></tr>
              : !rows ? <tr><Gutter /><td colSpan={outputs.length + 1}><Skeleton rows={8} /></td></tr>
              : rows.length === 0 ? <tr><Gutter /><td colSpan={outputs.length + 1} className="p-4 text-sm text-muted-foreground">{emptyText(hasFilters)}</td></tr>
              : (rows ?? []).map((row, ri) => <GridRow key={ri} row={row} ri={ri} columns={columnViews} marks={marksOf(ri)} acts={rowActs} clickable={clickable} />)}
          </tbody>}
        </table>
        <ColumnDragLayer scroller={scroller} head={head} groupOf={owner} onMove={(name, before) => reorder(moveColumn(shown, name, before, sources))} />
        {!charts && !error && !blocked && hasMore && <div className="p-3 text-center"><button type="button" onClick={() => setLimit((l) => l + PAGE_SIZE)} className="rounded-md border px-3 py-1 text-sm hover:bg-accent">Load more</button></div>}
      </div>
    </div>
    </ColumnMenuEnvContext.Provider>
  );
}
