export type Theme = 'light' | 'dark';

/** The OS preference. The host's default theme follows it, so it is the best guess before the handshake. */
export function systemTheme(): Theme {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** Puts the theme on `<html>`: the `.dark` class switches the colour tokens and the declared `color-scheme`. */
export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle('dark', theme === 'dark');
}
