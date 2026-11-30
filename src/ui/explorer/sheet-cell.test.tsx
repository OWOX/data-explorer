import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { createMockCtx } from '../../sdk/mock/ctx';
import { demoFixtures } from '../../sdk/mock/fixtures';
import { AppServices, StoreProvider } from '../../state/store';
import { App } from '../App';

const LINK = 'https://example.com/orders/1';

/** The demo orders; with `sheet`, imported from a Google Sheets tab whose range starts at column B, the sheet row being the key. */
async function setup(sheet: boolean) {
  const fixtures = demoFixtures();
  const orders = fixtures.marts.find((m) => m.id === 'orders')!;
  orders.rows.forEach((r) => { r.status = LINK; });
  if (sheet) {
    orders.connectorSourceName = 'GoogleSheets';
    orders.sheet = { spreadsheetId: 'abc', sheetName: 'Orders', gid: 77, range: 'B1:Z', headers: orders.fields.map((f) => f.name) };
    orders.fields = [...orders.fields.map((f) => ({ ...f, isPrimaryKey: false })), { name: '_owox_row_number', type: 'INT64', isPrimaryKey: true }];
    // Each status names its own sheet row, so a cell says which row it must open.
    orders.rows.forEach((r, i) => { r._owox_row_number = i + 2; r.status = `${LINK}?row=${i + 2}`; });
  }
  const open = vi.fn(async () => {});
  const mock = createMockCtx(fixtures, { latencyMs: 0 });
  const ctx = { ...mock, ui: { ...mock.ui, openExternal: open } };
  render(<AppServices ctx={ctx}><StoreProvider><App /></StoreProvider></AppServices>);
  await waitFor(() => expect(cells('status').length).toBeGreaterThan(2));
  return { open, orders };
}
const data = () => document.getElementById('band-data')!;
/** The body cells of a column, top down. */
function cells(column: string): HTMLElement[] {
  const heads = [...data().querySelectorAll('thead tr:last-child th')];
  const at = heads.findIndex((th) => th.getAttribute('data-column') === column);
  return at < 0 ? [] : [...data().querySelectorAll<HTMLElement>('tbody tr')].flatMap((tr) => { const td = tr.querySelectorAll('td')[at]; return td ? [td as HTMLElement] : []; });
}
/** The first shown column that holds no URL. */
const plainColumn = () => [...data().querySelectorAll('thead tr:last-child th[data-column]')].map((th) => th.getAttribute('data-column')!).find((c) => c !== 'status')!;
const cmdClick = (el: Element) => { fireEvent.mouseDown(el, { metaKey: true }); fireEvent.mouseUp(el, { metaKey: true }); fireEvent.click(el, { metaKey: true }); };

test('Cmd+click on a cell of a Google Sheets data mart opens the sheet on that cell', async () => {
  const { open, orders } = await setup(true);
  const cell = cells('status')[2]!;
  const sheetRow = /row=(\d+)$/.exec(cell.textContent ?? '')![1]!;
  cmdClick(cell);
  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  const letter = String.fromCharCode(66 + orders.sheet!.headers.indexOf('status'));
  const url = (open.mock.calls[0] as unknown as [string])[0];
  expect(url).toBe(`https://docs.google.com/spreadsheets/d/abc/edit#gid=77&range=${letter}${sheetRow}`);
  expect(cells('status')[2]).toHaveAttribute('data-selected');
});

test('Cmd+click on a URL cell opens the sheet and not the URL', async () => {
  const { open } = await setup(true);
  cmdClick(within(cells('status')[0]!).getByRole('link'));
  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  expect((open.mock.calls[0] as unknown as [string])[0]).toContain('docs.google.com/spreadsheets/d/abc');
});

test('Cmd+click on a cell that no Google Sheets document backs says so and opens nothing', async () => {
  const { open } = await setup(false);
  cmdClick(cells(plainColumn())[0]!);
  expect(await within(document.body).findByText(/is not backed by a Google Sheets document\./)).toBeInTheDocument();
  expect(open).not.toHaveBeenCalled();
});

test('Cmd+click on a URL cell that no Google Sheets document backs still opens the URL', async () => {
  const { open } = await setup(false);
  cmdClick(within(cells('status')[0]!).getByRole('link'));
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(LINK));
  expect(within(document.body).queryByText(/is not backed by a Google Sheets document\./)).toBeNull();
});

test('Cmd+click on a URL cell of a Google Sheets data mart with no sheet row opens the URL', async () => {
  const fixtures = demoFixtures();
  const orders = fixtures.marts.find((m) => m.id === 'orders')!;
  orders.rows.forEach((r) => { r.status = LINK; });
  // The connector's key is missing, so no row of the sheet can be named.
  orders.sheet = { spreadsheetId: 'abc', sheetName: 'Orders', gid: 77, headers: orders.fields.map((f) => f.name) };
  orders.connectorSourceName = 'GoogleSheets';
  const open = vi.fn(async () => {});
  const mock = createMockCtx(fixtures, { latencyMs: 0 });
  render(<AppServices ctx={{ ...mock, ui: { ...mock.ui, openExternal: open } }}><StoreProvider><App /></StoreProvider></AppServices>);
  await waitFor(() => expect(cells('status').length).toBeGreaterThan(2));
  cmdClick(within(cells('status')[0]!).getByRole('link'));
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(LINK));
  cmdClick(cells(plainColumn())[0]!);
  expect(await within(document.body).findByText(/The sheet row of this row could not be read: the data mart has no/)).toBeInTheDocument();
  expect(open).toHaveBeenCalledTimes(1);
});

test('the second click of a Cmd double click opens nothing more', async () => {
  const { open } = await setup(true);
  const cell = cells(plainColumn())[0]!;
  cmdClick(cell);
  fireEvent.click(cell, { metaKey: true, detail: 2 });
  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  await new Promise((r) => setTimeout(r, 100));
  expect(open).toHaveBeenCalledTimes(1);
});

test('a plain click on a URL cell still opens the URL', async () => {
  const { open } = await setup(true);
  const link = within(cells('status')[0]!).getByRole('link');
  fireEvent.mouseDown(link); fireEvent.mouseUp(link); fireEvent.click(link);
  expect(open).toHaveBeenCalledTimes(1);
  expect((open.mock.calls[0] as unknown as [string])[0]).toContain(LINK);
});

test('the sheet row is read only after the first Cmd+click, which says it is loading, and the second click reads nothing', async () => {
  const fixtures = demoFixtures();
  const orders = fixtures.marts.find((m) => m.id === 'orders')!;
  orders.connectorSourceName = 'GoogleSheets';
  orders.sheet = { spreadsheetId: 'abc', sheetName: 'Orders', gid: 77, headers: orders.fields.map((f) => f.name) };
  // As a member sets it up: their own key, the connector's row number hidden for reporting.
  orders.fields = [...orders.fields, { name: '_owox_row_number', type: 'INT64', isHiddenForReporting: true }];
  orders.rows.forEach((r, i) => { r._owox_row_number = i + 2; r.status = `row ${i + 2}`; });
  const open = vi.fn(async () => {});
  const mock = createMockCtx(fixtures, { latencyMs: 0 });
  // The grid's read with the row numbers answers when the test lets it.
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const traverse = vi.fn(async (id: string, o: Parameters<typeof mock.owox.dataMarts.traverseData>[1]) => { if (o.column?.includes('_owox_row_number')) await gate; return mock.owox.dataMarts.traverseData(id, o); });
  const post = vi.fn(mock.owox.postJson);
  const ctx = { ...mock, ui: { ...mock.ui, openExternal: open }, owox: { ...mock.owox, postJson: post as typeof mock.owox.postJson, dataMarts: { ...mock.owox.dataMarts, traverseData: traverse } } };
  render(<AppServices ctx={ctx}><StoreProvider><App /></StoreProvider></AppServices>);
  await waitFor(() => expect(cells('status').length).toBeGreaterThan(2));
  const rowReads = () => traverse.mock.calls.filter(([, o]) => o.column?.includes('_owox_row_number')).length;
  const sheetCalls = () => post.mock.calls.filter(([p]) => p.includes('/connectors/GoogleSheets/')).length;
  const letter = String.fromCharCode(65 + orders.sheet.headers.indexOf('status'));
  const row = (i: number) => /row (\d+)/.exec(cells('status')[i]!.textContent ?? '')![1]!;
  // Until a click, no read names the row number and nothing asks about the sheet.
  expect(rowReads()).toBe(0);
  expect(sheetCalls()).toBe(0);

  const first = row(1);
  cmdClick(cells('status')[1]!);
  expect(await within(document.body).findByText('Loading the Google Sheets data…')).toBeInTheDocument();
  expect(await within(data()).findByRole('progressbar', { name: 'Loading the Google Sheets data' })).toBeInTheDocument();
  await waitFor(() => expect(rowReads()).toBe(1));
  expect(open).not.toHaveBeenCalled();
  release();
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(`https://docs.google.com/spreadsheets/d/abc/edit#gid=77&range=${letter}${first}`));
  await waitFor(() => expect(within(document.body).queryByText('Loading the Google Sheets data…')).toBeNull());
  expect(within(data()).queryByRole('progressbar')).toBeNull();

  const reads = traverse.mock.calls.length;
  cmdClick(cells('status')[2]!);
  await waitFor(() => expect(open).toHaveBeenLastCalledWith(`https://docs.google.com/spreadsheets/d/abc/edit#gid=77&range=${letter}${row(2)}`));
  // Kept: no warehouse read, no sheet lookup, no notice.
  expect(traverse.mock.calls.length).toBe(reads);
  expect(sheetCalls()).toBe(2);
  expect(within(document.body).queryByText('Loading the Google Sheets data…')).toBeNull();
});

test('Cmd+click opens no record in the Row band, on a sheet data mart or any other', async () => {
  for (const sheet of [true, false]) {
    const { open } = await setup(sheet);
    cmdClick(cells(plainColumn())[1]!);
    if (sheet) await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 300));
    expect(document.getElementById('band-row')?.textContent ?? '').not.toMatch(/Referenced by/);
    expect(document.querySelector('#band-row [data-record], #band-row dl, #band-row table')).toBeNull();
    cleanup();
  }
});
