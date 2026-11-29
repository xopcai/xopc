export type SidePanelTheme = 'light' | 'dark';
export type SidePanelColorScheme = 'default' | 'porcelain' | 'emerald' | 'clay';

const THEME_STORAGE_KEY = 'xopc.sidepanel.theme';
const SCHEME_STORAGE_KEY = 'xopc.sidepanel.colorScheme';

export function isSidePanelTheme(value: unknown): value is SidePanelTheme {
  return value === 'light' || value === 'dark';
}

export function normalizeSidePanelColorScheme(value: unknown): SidePanelColorScheme {
  if (value === 'porcelain' || value === 'emerald' || value === 'clay') {
    return value;
  }
  return 'default';
}

export function applySidePanelTheme(theme: SidePanelTheme): void {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

export function applySidePanelColorScheme(scheme: SidePanelColorScheme): void {
  document.documentElement.dataset.colorScheme = scheme;
}

export async function loadSidePanelThemePreference(): Promise<SidePanelTheme> {
  const stored = await chrome.storage.local.get([THEME_STORAGE_KEY, SCHEME_STORAGE_KEY]);
  const theme = isSidePanelTheme(stored[THEME_STORAGE_KEY])
    ? stored[THEME_STORAGE_KEY]
    : globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const scheme = normalizeSidePanelColorScheme(stored[SCHEME_STORAGE_KEY]);
  applySidePanelTheme(theme);
  applySidePanelColorScheme(scheme);
  return theme;
}

export async function saveSidePanelThemePreference(theme: SidePanelTheme): Promise<void> {
  await chrome.storage.local.set({ [THEME_STORAGE_KEY]: theme });
  applySidePanelTheme(theme);
}

export async function loadSidePanelColorSchemePreference(): Promise<SidePanelColorScheme> {
  const stored = await chrome.storage.local.get(SCHEME_STORAGE_KEY);
  const scheme = normalizeSidePanelColorScheme(stored[SCHEME_STORAGE_KEY]);
  applySidePanelColorScheme(scheme);
  return scheme;
}

export async function saveSidePanelColorSchemePreference(scheme: SidePanelColorScheme): Promise<void> {
  const normalized = normalizeSidePanelColorScheme(scheme);
  await chrome.storage.local.set({ [SCHEME_STORAGE_KEY]: normalized });
  applySidePanelColorScheme(normalized);
}
