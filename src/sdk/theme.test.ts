import { afterEach, expect, test, vi } from 'vitest';
import { applyTheme, systemTheme } from './theme';

afterEach(() => { vi.unstubAllGlobals(); document.documentElement.className = ''; });

test('the theme toggles the dark class on <html>', () => {
  applyTheme('dark');
  expect(document.documentElement).toHaveClass('dark');
  applyTheme('light');
  expect(document.documentElement).not.toHaveClass('dark');
});

test('the OS preference is the guess before the handshake', () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('dark') }) as MediaQueryList);
  expect(systemTheme()).toBe('dark');
  vi.stubGlobal('matchMedia', () => ({ matches: false }) as MediaQueryList);
  expect(systemTheme()).toBe('light');
});
