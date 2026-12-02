import type { ThemeInfo } from '@xopcai/extension-ui-sdk';

const THEME_TOKEN_NAMES = [
  '--color-surface-base',
  '--color-surface-rail',
  '--color-surface-panel',
  '--color-surface-overlay',
  '--color-surface-grouped',
  '--color-surface-inset',
  '--color-surface-hover',
  '--color-surface-active',
  '--color-fg',
  '--color-fg-muted',
  '--color-fg-subtle',
  '--color-fg-disabled',
  '--color-accent',
  '--color-accent-hover',
  '--color-accent-active',
  '--color-accent-soft',
  '--color-accent-fg',
  '--color-on-accent',
  '--color-edge',
  '--color-edge-subtle',
  '--color-edge-strong',
  '--color-success',
  '--color-success-fg',
  '--color-success-solid',
  '--color-success-soft',
  '--color-warning',
  '--color-warning-fg',
  '--color-warning-solid',
  '--color-warning-soft',
  '--color-danger',
  '--color-danger-fg',
  '--color-danger-solid',
  '--color-danger-soft',
  '--color-info',
  '--color-info-fg',
  '--color-info-soft',
  '--color-scrim',
  '--radius-sm',
  '--radius-md',
  '--radius-lg',
  '--radius-xl',
  '--radius-2xl',
  '--radius-composer',
  '--radius-pill',
  '--shadow-surface',
  '--shadow-elevated',
  '--shadow-float',
  '--shadow-popover',
];

export function buildThemeInfo(mode: 'light' | 'dark'): ThemeInfo {
  const computedStyle = getComputedStyle(document.documentElement);
  const tokens: Record<string, string> = {};
  for (const name of THEME_TOKEN_NAMES) {
    const value = computedStyle.getPropertyValue(name).trim();
    if (value) tokens[name] = value;
  }
  return {
    mode,
    tokens,
    fontFamily: computedStyle.getPropertyValue('font-family').trim(),
    fontFamilyMono: computedStyle.getPropertyValue('--font-mono').trim(),
  };
}

/** Read tokens after the theme store has applied a preset or mode to the DOM. */
export function observeExtensionTheme(onChange: (theme: ThemeInfo) => void): () => void {
  const root = document.documentElement;
  const observer = new MutationObserver(() => {
    onChange(buildThemeInfo(root.dataset.theme === 'dark' ? 'dark' : 'light'));
  });
  observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-color-scheme'] });
  return () => observer.disconnect();
}
