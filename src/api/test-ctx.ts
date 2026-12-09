import { vi } from 'vitest';
import type { Ctx, Row, Traversal } from '../sdk/types';

export function traversalOf(rows: Row[], chunk = 2, totalRowCount?: number): Traversal {
  return {
    totalRowCount,
    async *rowChunks() { for (let i = 0; i < rows.length; i += chunk) yield rows.slice(i, i + chunk); },
    cancel: vi.fn(async () => {}),
  };
}

export function stubCtx(overrides: Partial<{ [K in keyof Ctx['owox']]: unknown }> = {}): Ctx {
  const store = new Map<string, unknown>();
  return {
    projectId: 'p1',
    theme: 'light',
    onThemeChange: () => () => {},
    signal: new AbortController().signal,
    ui: { openExternal: vi.fn(async () => {}), copyLink: async () => {}, setRoute: () => {}, link: () => undefined },
    credentials: {},
    collections: <T,>() => ({
      get: vi.fn(async (id: string) => (store.has(id) ? { document: store.get(id) as T } : null)),
      put: vi.fn(async (id: string, doc: T) => { store.set(id, doc); }),
    }),
    owox: {
      storages: { list: vi.fn(async () => []) },
      models: { getEdges: vi.fn(async () => []) },
      dataMarts: { list: vi.fn(async () => []), traverseData: vi.fn(async () => traversalOf([])) },
      getJson: vi.fn(async (path: string) => (path === '/api/connectors' ? [] : {})),
      postJson: vi.fn(async () => ({})),
      putJson: vi.fn(async () => ({})),
      deleteJson: vi.fn(async () => ({})),
      destinations: { list: vi.fn(async () => []) },
      ...overrides,
    } as Ctx['owox'],
  };
}
