import { stubCtx } from './test-ctx';
import { joinedSheetRowOf, forgetSheetSources, rangeStartColumn, sheetCellLink, sheetRowOf, sheetSourceKnown, sheetSourceOf, type SheetSource } from './sheet-source';

const detail = (configuration: Record<string, unknown>, name = 'GoogleSheets') => ({ id: 'm', definition: { connector: { source: { name, configuration: [configuration] } } } });
const TABS = [{ value: 'First', url: 'https://docs.google.com/spreadsheets/d/abc/edit#gid=0' }, { value: 'Orders', url: 'https://docs.google.com/spreadsheets/d/abc/edit#gid=77' }];
const FIELDS = [{ name: 'sheet', fields: [{ name: '_owox_row_number' }, { name: '_owox_imported_at' }, { name: 'order_id' }, { name: 'column_2' }, { name: 'status' }] }];

function ctxWith(configuration: Record<string, unknown>, post: (path: string) => unknown = (path) => (path.includes('/options/') ? TABS : FIELDS), name?: string) {
  const ctx = stubCtx({ getJson: vi.fn(async () => detail(configuration, name)), postJson: vi.fn(async (path: string) => post(path)) });
  return ctx;
}

test('the range start column', () => {
  expect(rangeStartColumn(undefined)).toBe(1);
  expect(rangeStartColumn('')).toBe(1);
  expect(rangeStartColumn('5:20')).toBe(1);
  expect(rangeStartColumn('A:D')).toBe(1);
  expect(rangeStartColumn('B5:F')).toBe(2);
  expect(rangeStartColumn("'My tab'!$AA$3:$AC")).toBe(27);
});

test('a row number is a positive whole number', () => {
  expect(sheetRowOf(7)).toBe(7);
  expect(sheetRowOf('12')).toBe(12);
  for (const v of [0, -1, 1.5, '3, 7', '', null, undefined, ['3']]) expect(sheetRowOf(v)).toBeNull();
});

test('the source of a Google Sheets data mart: its spreadsheet, the tab gid and each field column', async () => {
  const ctx = ctxWith({ SpreadsheetId: 'https://docs.google.com/spreadsheets/d/abc/edit#gid=0', SheetName: 'orders ', Range: 'C2:Z' });
  const source = await sheetSourceOf(ctx, 'm');
  expect(source).toEqual({ spreadsheetId: 'abc', sheetId: 77, columns: new Map([['order_id', 3], ['column_2', 4], ['status', 5]]) });
  expect(ctx.owox.postJson).toHaveBeenCalledWith('/api/connectors/GoogleSheets/options/preview', { field: 'SheetName', configuration: expect.objectContaining({ SheetName: 'orders ' }), dataMartId: 'm' });
  // Kept for the session.
  await sheetSourceOf(ctx, 'm');
  expect(ctx.owox.getJson).toHaveBeenCalledTimes(1);
  expect(sheetCellLink(source!, 'status', 9)).toEqual({ url: 'https://docs.google.com/spreadsheets/d/abc/edit#gid=77&range=E9', at: 'cell' });
  // No row: the whole column, or the tab when the column is not known either.
  expect(sheetCellLink(source!, 'status', null)).toEqual({ url: 'https://docs.google.com/spreadsheets/d/abc/edit#gid=77&range=E:E', at: 'column' });
  expect(sheetCellLink(source!, 'gone', null)).toEqual({ url: 'https://docs.google.com/spreadsheets/d/abc/edit#gid=77', at: 'tab' });
  expect(sheetCellLink(source!, '_owox_row_number', 9)).toEqual({ url: 'https://docs.google.com/spreadsheets/d/abc/edit#gid=77&range=9:9', at: 'row' });
});

test('another connector answers with no request, and another definition with one', async () => {
  const ctx = ctxWith({}, undefined, 'Shopify');
  expect(await sheetSourceOf(ctx, 'm', 'Shopify')).toBeNull();
  expect(ctx.owox.getJson).not.toHaveBeenCalled();
  expect(await sheetSourceOf(ctx, 'm')).toBeNull();
  expect(ctx.owox.postJson).not.toHaveBeenCalled();
});

test('refused lookups leave a less exact link and are asked again', async () => {
  const ctx = ctxWith({ SpreadsheetId: 'abc', SheetName: 'Orders' }, () => { throw new Error('403'); });
  const source = await sheetSourceOf(ctx, 'm');
  expect(source).toEqual({ spreadsheetId: 'abc', sheetId: null, columns: null });
  expect(sheetCellLink(source!, 'status', 9)).toEqual({ url: 'https://docs.google.com/spreadsheets/d/abc/edit', at: 'sheet' });
  await sheetSourceOf(ctx, 'm');
  expect(ctx.owox.getJson).toHaveBeenCalledTimes(2);
});

test('a tab link to another spreadsheet is not used, and a missing spreadsheet fails', async () => {
  const other = ctxWith({ SpreadsheetId: 'abc', SheetName: 'Orders' }, (path) => (path.includes('/options/') ? [{ value: 'Orders', url: 'https://docs.google.com/spreadsheets/d/zzz/edit#gid=5' }] : FIELDS));
  expect(((await sheetSourceOf(other, 'm')) as SheetSource).sheetId).toBeNull();
  await expect(sheetSourceOf(ctxWith({ SheetName: 'Orders' }), 'm')).rejects.toThrow('names no spreadsheet');
});

test('a read is kept for the session, known without a request, and forgotten by a Refresh', async () => {
  const ctx = ctxWith({ SpreadsheetId: 'docs.google.com/a/owox.com/spreadsheets/d/abc/edit', SheetName: 'Orders' });
  expect(sheetSourceKnown(ctx, 'm')).toBe(false);
  expect(sheetSourceKnown(ctx, 'm', 'Shopify')).toBe(true);
  const reading = sheetSourceOf(ctx, 'm');
  // Not known while the read is still out.
  expect(sheetSourceKnown(ctx, 'm')).toBe(false);
  expect((await reading)!.spreadsheetId).toBe('abc');
  expect(sheetSourceKnown(ctx, 'm')).toBe(true);
  await sheetSourceOf(ctx, 'm');
  expect(ctx.owox.getJson).toHaveBeenCalledTimes(1);
  expect(ctx.owox.postJson).toHaveBeenCalledTimes(2);
  forgetSheetSources(ctx);
  expect(sheetSourceKnown(ctx, 'm')).toBe(false);
  await sheetSourceOf(ctx, 'm');
  expect(ctx.owox.getJson).toHaveBeenCalledTimes(2);
});

test('a read that found no tab or columns is not known', async () => {
  const ctx = ctxWith({ SpreadsheetId: 'abc', SheetName: 'Orders' }, () => { throw new Error('403'); });
  await sheetSourceOf(ctx, 'm');
  expect(sheetSourceKnown(ctx, 'm')).toBe(false);
});

test('a joined cell names a sheet row only when its join lists one row number', () => {
  const field = (aggregateFunction?: string) => ({ name: 'customers__row', joined: { aggregateFunction } });
  expect(joinedSheetRowOf(field('STRING_AGG'), { customers__row: '5' })).toBe(5);
  expect(joinedSheetRowOf(field('STRING_AGG'), { customers__row: '5, 7' })).toBeNull();
  // A sum, a maximum or a sample of several rows is a whole number that may be no row of the value.
  for (const fn of ['SUM', 'MAX', 'MIN', 'ANY_VALUE', undefined]) expect(joinedSheetRowOf(field(fn), { customers__row: 5 })).toBeNull();
  expect(joinedSheetRowOf(field('STRING_AGG'), {})).toBeNull();
  expect(joinedSheetRowOf(undefined, { customers__row: '5' })).toBeNull();
});
