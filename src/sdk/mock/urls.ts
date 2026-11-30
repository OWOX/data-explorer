import type { Ctx } from '../types';
import type { Fixtures } from './fixtures';

/** Test helper (`?urls`): every order's status is a URL, and a URL the plugin opens is recorded in `window.__opened` instead of opening a tab. */
export function withUrls(f: Fixtures): Fixtures {
  f.marts.find((m) => m.id === 'orders')!.rows.forEach((r) => { r.status = `https://example.com/orders/${r.id}/items?tab=details`; });
  return f;
}

/** Test helper (`?sheetmart`): the orders are imported by the Google Sheets connector from a tab whose columns are the fields in order, with the member's own key and the sheet row hidden for reporting. */
export function withSheetMart(f: Fixtures): Fixtures {
  const orders = f.marts.find((m) => m.id === 'orders')!;
  orders.connectorSourceName = 'GoogleSheets';
  orders.sheet = { spreadsheetId: 'mock-source-sheet', sheetName: 'Orders', gid: 77, headers: orders.fields.map((x) => x.name) };
  orders.fields = [...orders.fields, { name: '_owox_row_number', type: 'INT64', isHiddenForReporting: true }];
  orders.rows.forEach((r, i) => { r._owox_row_number = i + 2; });
  return f;
}

export function recordOpened<T extends Ctx>(ctx: T): T {
  const w = window as unknown as { __opened: string[] };
  w.__opened = [];
  return { ...ctx, ui: { ...ctx.ui, openExternal: async (url: string) => { w.__opened.push(url); } } };
}
