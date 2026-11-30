import { expect, test, type Page } from '@playwright/test';

// The orders are a Google Sheets import whose sheet row is hidden for reporting and is not the key; reads are slow enough to see the wait.
test.beforeEach(async ({ page }) => { await page.goto('/?mock&sheetmart&latency=400'); });
const cellAt = (page: Page, row: number, col: number) => page.locator('#band-data tbody > tr').nth(row).locator(':scope > td:not([aria-hidden])').nth(col);
const opened = (page: Page) => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
const cmd = { modifiers: ['ControlOrMeta' as const] };
const rowBand = (page: Page) => page.locator('#band-row');
const bar = (page: Page) => page.locator('#band-data').getByRole('progressbar', { name: 'Loading the Google Sheets data' });
const notice = (page: Page) => page.getByText('Loading the Google Sheets data…');

test('the first Cmd+click shows the loading bar and notice until the sheet opens, and opens no record', async ({ page }) => {
  await expect(cellAt(page, 2, 1)).toBeVisible();
  await expect(page.locator('#band-data [role=progressbar]')).toHaveCount(0);
  await cellAt(page, 2, 1).click(cmd);
  await expect(bar(page)).toBeVisible();
  await expect(notice(page)).toBeVisible();
  expect(await opened(page)).toEqual([]);
  await expect.poll(() => opened(page)).toHaveLength(1);
  expect((await opened(page))[0]).toMatch(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/mock-source-sheet\/edit#gid=77&range=[A-Z]+\d+$/);
  await expect(bar(page)).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  await expect(cellAt(page, 2, 1)).toHaveAttribute('data-selected', '');
  await expect(rowBand(page)).toContainText('Select a row.');
});

test('the second Cmd+click opens at once with no loading, and still opens no record', async ({ page }) => {
  await cellAt(page, 2, 1).click(cmd);
  await expect.poll(() => opened(page)).toHaveLength(1);
  await expect(bar(page)).toHaveCount(0);
  await cellAt(page, 4, 2).click(cmd);
  // Well inside one read's latency: nothing was asked.
  await expect.poll(() => opened(page), { timeout: 200 }).toHaveLength(2);
  await expect(page.locator('#band-data [role=progressbar]')).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  await expect(rowBand(page)).toContainText('Select a row.');
});

test('a Cmd+click leaves an open record as it is', async ({ page }) => {
  await cellAt(page, 1, 1).click();
  await expect(rowBand(page)).toContainText('Referenced by');
  // The record has finished loading: its text no longer changes.
  let before = '';
  await expect.poll(async () => { const was = before; before = await rowBand(page).innerText(); return was === before; }, { intervals: [700] }).toBe(true);
  await cellAt(page, 5, 1).click(cmd);
  await expect.poll(() => opened(page)).toHaveLength(1);
  await page.waitForTimeout(1000);
  expect(await rowBand(page).innerText()).toBe(before);
});

test('the notice and the progress bar stay up for as long as the read takes', async ({ page }) => {
  test.setTimeout(180_000);
  // One read alone (the data mart's definition, the first step after the click) outlasts the 6 s a notice normally stays, so the same notice is still up after it.
  await page.goto('/?mock&sheetmart&latency=6500');
  await expect(cellAt(page, 2, 1)).toBeVisible({ timeout: 90_000 });
  // The grid's own first reads are over.
  await expect(page.locator('#band-data [role=progressbar]')).toHaveCount(0, { timeout: 90_000 });
  await cellAt(page, 2, 1).click(cmd);
  await expect(notice(page)).toBeVisible();
  await page.waitForTimeout(6300);
  expect(await opened(page)).toEqual([]);
  await expect(notice(page)).toBeVisible();
  await expect(bar(page)).toBeVisible();
  await expect.poll(() => opened(page), { timeout: 60_000 }).toHaveLength(1);
  await expect(notice(page)).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
});
