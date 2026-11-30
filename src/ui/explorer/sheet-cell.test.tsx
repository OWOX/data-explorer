import { fireEvent, render, waitFor, within } from '@testing-library/react';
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
    orders.rows.forEach((r, i) => { r._owox_row_number = i + 2; });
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
const cmdClick = (el: Element) => { fireEvent.mouseDown(el, { metaKey: true }); fireEvent.mouseUp(el, { metaKey: true }); fireEvent.click(el, { metaKey: true }); };

test('Cmd+click on a cell of a Google Sheets data mart opens the sheet on that cell', async () => {
  const { open, orders } = await setup(true);
  const cell = cells('status')[2]!;
  // The row the grid shows third, whatever its sort.
  const shown = orders.rows.find((r) => String(r.id) === cells('id')[2]?.textContent) ?? null;
  cmdClick(cell);
  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  const letter = String.fromCharCode(66 + orders.sheet!.headers.indexOf('status'));
  const url = (open.mock.calls[0] as unknown as [string])[0];
  expect(url).toMatch(new RegExp(`^https://docs\\.google\\.com/spreadsheets/d/abc/edit#gid=77&range=${letter}\\d+$`));
  if (shown) expect(url.endsWith(`${letter}${String(shown._owox_row_number)}`)).toBe(true);
  expect(cells('status')[2]).toHaveAttribute('data-selected');
});

test('Cmd+click on a URL cell opens the sheet and not the URL', async () => {
  const { open } = await setup(true);
  cmdClick(within(cells('status')[0]!).getByRole('link'));
  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  expect(open).not.toHaveBeenCalledWith(LINK);
});

test('Cmd+click on a cell that no Google Sheets document backs says so and opens nothing', async () => {
  const { open } = await setup(false);
  cmdClick(cells('status')[0]!);
  expect(await within(document.body).findByText(/is not backed by a Google Sheets document\./)).toBeInTheDocument();
  expect(open).not.toHaveBeenCalled();
});

test('a plain click on a URL cell still opens the URL', async () => {
  const { open } = await setup(true);
  const link = within(cells('status')[0]!).getByRole('link');
  fireEvent.mouseDown(link); fireEvent.mouseUp(link); fireEvent.click(link);
  expect(open).toHaveBeenCalledExactlyOnceWith(LINK);
});
