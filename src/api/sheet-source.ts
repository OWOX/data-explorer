import { perCtx } from '../sdk/per-ctx';
import type { Ctx } from '../sdk/types';
import { columnLetter } from '../ui/explorer/columnLetters';
import { parseSheetUrl } from './exports';

/** The bundled connector that imports one Google Sheets tab into a data mart. */
export const SHEETS_CONNECTOR = 'GoogleSheets';
/** The field that connector always imports: the row's absolute, one-based number in the sheet. */
export const SHEET_ROW_FIELD = '_owox_row_number';
/** The connector's own fields: they are columns of the data mart and of no sheet. */
const TECHNICAL_FIELDS = new Set([SHEET_ROW_FIELD, '_owox_imported_at']);
export const isSheetTechnicalField = (name: string) => TECHNICAL_FIELDS.has(name);

/** Where a Google Sheets data mart's rows come from. */
export type SheetSource = {
  spreadsheetId: string;
  /** The imported tab's `gid`; null when the tab list could not be read (the lookup needs the Editor role) or has no such tab. */
  sheetId: number | null;
  /** The one-based sheet column of each imported field; null when the header row could not be read. */
  columns: ReadonlyMap<string, number> | null;
};

type DetailDto = { definition?: { connector?: { source?: { name?: unknown; configuration?: unknown } } } | null };
type TabDto = { value?: unknown; url?: unknown };
type NodeDto = { name?: unknown; fields?: { name?: unknown }[] };

const SPREADSHEET_ID = /^[A-Za-z0-9_-]+$/;

/** The id in what the configuration holds: the id itself, or anything with `/spreadsheets/d/<id>` in it (the connector's own rule, so a URL with no scheme or a domain path counts). */
function spreadsheetIdOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  return SPREADSHEET_ID.test(text) ? text : (/\/spreadsheets\/d\/([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? null);
}

const lettersToNumber = (letters: string) => [...letters.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

/** The one-based sheet column the configured `Range` starts at: 1 with no range or a rows-only one (`5:20`). */
export function rangeStartColumn(range: unknown): number {
  if (typeof range !== 'string') return 1;
  // `'Tab name'!B5:F` names the tab first; the connector accepts only the imported one there.
  const grid = range.slice(range.lastIndexOf('!') + 1).trim().replace(/\$/g, '');
  const letters = /^([A-Za-z]{1,3})\d*(?::[A-Za-z]{1,3}\d*)?$/.exec(grid)?.[1];
  return letters ? lettersToNumber(letters) : 1;
}

/** The tab the import reads: the one named exactly as configured, else the one whose name differs only in letter case or surrounding spaces (the OWOX app's rule). */
function findTab(tabs: TabDto[], name: string): TabDto | undefined {
  const loose = name.trim().toLowerCase();
  return tabs.find((t) => t.value === name) ?? tabs.find((t) => typeof t.value === 'string' && t.value.trim().toLowerCase() === loose);
}

async function read(ctx: Ctx, martId: string): Promise<{ source: SheetSource | null; complete: boolean }> {
  const detail = await ctx.owox.getJson<DetailDto>(`/api/data-marts/${encodeURIComponent(martId)}`);
  const from = detail.definition?.connector?.source;
  if (from?.name !== SHEETS_CONNECTOR) return { source: null, complete: true };
  // One data mart imports one tab, so its first configuration is the only one.
  const configuration = (Array.isArray(from.configuration) ? from.configuration[0] : null) as Record<string, unknown> | null;
  const spreadsheetId = spreadsheetIdOf(configuration?.SpreadsheetId);
  if (!configuration || !spreadsheetId) throw new Error('The data mart names no spreadsheet');
  const preview = `/api/connectors/${SHEETS_CONNECTOR}`;
  // Both lookups read the sheet through OWOX with the data mart's own credential. Either may be refused (they need the Editor role): the link is then less exact, not absent.
  const [sheetId, columns] = await Promise.all([
    ctx.owox.postJson<TabDto[]>(`${preview}/options/preview`, { field: 'SheetName', configuration, dataMartId: martId }).then((tabs) => {
      const tab = Array.isArray(tabs) && typeof configuration.SheetName === 'string' ? findTab(tabs, configuration.SheetName) : undefined;
      const target = typeof tab?.url === 'string' ? parseSheetUrl(tab.url) : null;
      // A link to another spreadsheet is not this tab's.
      return target && target.spreadsheetId === spreadsheetId ? target.sheetId : null;
    }, () => null),
    ctx.owox.postJson<NodeDto[]>(`${preview}/fields/preview`, { configuration, dataMartId: martId }).then((nodes) => {
      const node = Array.isArray(nodes) ? (nodes.find((n) => n.name === 'sheet') ?? nodes[0]) : undefined;
      if (!Array.isArray(node?.fields)) return null;
      // The preview lists one field per column of the range, in sheet order (a blank header is `column_<n>`), next to the connector's own fields.
      const names = node.fields.map((f) => f.name).filter((n): n is string => typeof n === 'string' && !TECHNICAL_FIELDS.has(n));
      const start = rangeStartColumn(configuration.Range);
      return new Map(names.map((n, i) => [n, start + i]));
    }, () => null),
  ]);
  return { source: { spreadsheetId, sheetId, columns }, complete: sheetId !== null && columns !== null };
}

type Cached = { value: Promise<SheetSource | null>; /** The read has answered and its answer is kept. */ done: boolean };
const cacheOf = perCtx(() => new Map<string, Cached>());

/**
 * The Google Sheets tab a data mart is imported from, or null when it is not such a data mart. Read on the first ask and kept for the session
 * (until `forgetSheetSources`), so a second click asks nothing; a failed read, and one that could not find the tab or the columns, is asked again next time.
 * `connectorName` is what the data mart list says: any other connector answers at once, with no request.
 */
export function sheetSourceOf(ctx: Ctx, martId: string, connectorName?: string): Promise<SheetSource | null> {
  if (connectorName && connectorName !== SHEETS_CONNECTOR) return Promise.resolve(null);
  const cache = cacheOf(ctx);
  const hit = cache.get(martId);
  if (hit) return hit.value;
  const forget = () => { if (cache.get(martId) === entry) cache.delete(martId); };
  const entry: Cached = { done: false, value: read(ctx, martId).then((r) => { if (r.complete) entry.done = true; else forget(); return r.source; }, (e) => { forget(); throw e; }) };
  cache.set(martId, entry);
  return entry.value;
}

/** Whether `sheetSourceOf` answers with no request: another connector, or a read that is kept. */
export function sheetSourceKnown(ctx: Ctx, martId: string, connectorName?: string): boolean {
  return (!!connectorName && connectorName !== SHEETS_CONNECTOR) || cacheOf(ctx).get(martId)?.done === true;
}

/** Drops every kept read: the grid's Refresh reads the sheet's tab and columns again on the next click. */
export function forgetSheetSources(ctx: Ctx) {
  cacheOf(ctx).clear();
}

const wantedOf = perCtx(() => new Set<string>());
/** A Cmd+click needed this data mart's sheet rows: from now on, for the session, the grid's plain reads of it name the row number. */
export const wantSheetRows = (ctx: Ctx, martId: string) => { wantedOf(ctx).add(martId); };
/** Whether the grid's reads of a data mart name its sheet row number. False until the first Cmd+click that needed it. */
export const sheetRowsWanted = (ctx: Ctx, martId: string): boolean => wantedOf(ctx).has(martId);

/** A row number as the grid's row holds it: a positive whole number, or null (no value, or several rows rolled into one cell). */
export function sheetRowOf(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * The sheet row of a joined cell, from the joined data mart's row-number field as the grid's row holds it. A joined cell may hold several joined rows
 * rolled into one, and only a join that lists the row numbers (STRING_AGG) shows that there is exactly one: a sum, a minimum or a sample of several rows
 * is a whole number too, and would name a row that does not hold the value.
 */
export function joinedSheetRowOf(rowField: { name: string; joined?: { aggregateFunction?: string } } | undefined, row: Record<string, unknown>): number | null {
  return rowField?.joined?.aggregateFunction === 'STRING_AGG' ? sheetRowOf(row[rowField.name]) : null;
}

/** How exact a link is: the cell, its whole column (the value is rolled up from several rows), its whole row or the tab (the field's column is not known), or the spreadsheet (the tab is not known). */
export type SheetLink = { url: string; at: 'cell' | 'column' | 'row' | 'tab' | 'sheet' };

/**
 * The link that opens the sheet on the cell a field's value was imported from. `field` is the field's name in its own data mart.
 * With no `row` (an aggregated value has none) the field's whole column is selected.
 */
export function sheetCellLink(source: SheetSource, field: string, row: number | null): SheetLink {
  const base = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(source.spreadsheetId)}/edit`;
  if (source.sheetId === null) return { url: base, at: 'sheet' };
  const tab = `${base}#gid=${source.sheetId}`;
  const column = source.columns?.get(field);
  const letter = column ? columnLetter(column - 1) : null;
  if (row === null) return letter ? { url: `${tab}&range=${letter}:${letter}`, at: 'column' } : { url: tab, at: 'tab' };
  return letter ? { url: `${tab}&range=${letter}${row}`, at: 'cell' } : { url: `${tab}&range=${row}:${row}`, at: 'row' };
}
