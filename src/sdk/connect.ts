import { connect } from '@owox/plugin-sdk';
import type { Ctx } from './types';

export async function bootContext(): Promise<Ctx | 'outside-host'> {
  const params = new URLSearchParams(location.search);
  if (params.has('mock')) {
    const { createMockCtx } = await import('./mock/ctx');
    const { demoFixtures } = await import('./mock/fixtures');
    const sheets = params.get('sheets');
    // ?latency=3000 slows every read, as a real API does (default 250 ms).
    const latency = Number(params.get('latency') ?? 250);
    const demo = demoFixtures({ sheets: sheets === '0' || sheets === '1' ? Number(sheets) as 0 | 1 : 2 });
    // ?urls makes every order's status a URL, and records the URLs the plugin opens in `window.__opened` (the e2e specs about links use it).
    // ?sheetmart makes the orders a Google Sheets import (the e2e spec about Cmd+click uses it); it records opened URLs too.
    const urls = params.has('urls') || params.has('sheetmart') ? await import('./mock/urls') : null;
    const withUrls = (f: typeof demo) => { if (urls && params.has('urls')) urls.withUrls(f); if (urls && params.has('sheetmart')) urls.withSheetMart(f); return f; };
    const recordOpened = urls ? urls.recordOpened : <T,>(c: T) => c;
    // ?ai=0 is a project with no AI configured. ?keyshown opens the orders grid with its key column (the e2e specs about that column use it).
    return recordOpened(createMockCtx(withUrls(demo), { latencyMs: Number.isFinite(latency) ? Math.max(0, latency) : 250, ai: params.get('ai') !== '0', keyShown: params.has('keyshown') }));
  }
  try {
    return (await connect()) as unknown as Ctx;
  } catch {
    return 'outside-host';
  }
}

// Compile-time check only: fails to compile if the SDK context stops satisfying the members of Ctx the plugin uses.
type Sdk = Awaited<ReturnType<typeof connect>>;
type Used = Pick<Ctx, 'route' | 'credentials' | 'theme' | 'onThemeChange'> & { ui: Pick<Ctx['ui'], 'copyLink' | 'setRoute' | 'link'>; owox: Pick<Ctx['owox'], 'models' | 'destinations' | 'putJson' | 'deleteJson'> };
type Assert<T extends true> = T;
export type SdkFitsCtx = Assert<Sdk extends Used ? true : false>;
