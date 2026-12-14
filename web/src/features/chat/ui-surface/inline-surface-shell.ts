/**
 * Shared visual shell classes and host theme token reader for inline interactive
 * chat surfaces (A2UI panels, MCP Apps, Chat Previews, and Inline Local Apps).
 * Aligns corner radius, elevation, header rhythm, and collapsed placeholders
 * with docs/design/ui-design-system.md (Calm Intelligence).
 */
export const inlineSurfaceShellClassName =
  'flex min-w-0 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-panel shadow-surface dark:shadow-none';

export const inlineSurfaceHeaderClassName =
  'flex min-h-11 min-w-0 items-center justify-between gap-2.5 border-b border-edge-subtle px-4 py-2.5';

export const inlineSurfacePlaceholderClassName =
  'flex w-full max-w-2xl min-w-0 items-center justify-between gap-3 rounded-2xl border border-edge bg-surface-panel px-4 py-3 shadow-surface dark:shadow-none';

export const inlineSurfaceBadgeClassName =
  'inline-flex shrink-0 items-center rounded-full border border-edge-subtle bg-surface-grouped px-2 py-0.5 text-[11px] font-medium text-fg-muted';

export interface InlinePreviewHostTheme {
  mode: 'light' | 'dark';
  variables: Record<string, string>;
}

const PREVIEW_THEME_VARS = [
  '--color-surface-base',
  '--color-surface-panel',
  '--color-surface-grouped',
  '--color-surface-inset',
  '--color-fg',
  '--color-fg-muted',
  '--color-fg-subtle',
  '--color-edge',
  '--color-edge-subtle',
  '--color-accent',
  '--color-accent-soft',
  '--color-accent-fg',
  '--color-on-accent',
  '--font-sans',
  '--font-mono',
  '--radius-lg',
  '--radius-xl',
] as const;

const PREVIEW_THEME_DEFAULTS: Record<'light' | 'dark', Record<string, string>> = {
  light: {
    '--color-surface-base': '#F2F4F7',
    '--color-surface-panel': '#FFFFFF',
    '--color-surface-grouped': '#F7F9FC',
    '--color-surface-inset': '#E0E6EF',
    '--color-fg': '#111827',
    '--color-fg-muted': '#475569',
    '--color-fg-subtle': '#526074',
    '--color-edge': '#DCE2EC',
    '--color-edge-subtle': '#ECEFF4',
    '--color-accent': '#2F5EF6',
    '--color-accent-soft': '#E8F0FF',
    '--color-accent-fg': '#224FE0',
    '--color-on-accent': '#FFFFFF',
    '--font-sans': 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif',
    '--font-mono': 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    '--radius-lg': '0.625rem',
    '--radius-xl': '0.875rem',
  },
  dark: {
    '--color-surface-base': '#14171C',
    '--color-surface-panel': '#1B1F26',
    '--color-surface-grouped': '#171B21',
    '--color-surface-inset': '#242933',
    '--color-fg': '#F4F6F8',
    '--color-fg-muted': '#B8BEC8',
    '--color-fg-subtle': '#9099A8',
    '--color-edge': '#323844',
    '--color-edge-subtle': '#252932',
    '--color-accent': '#6F91FF',
    '--color-accent-soft': '#1E2A48',
    '--color-accent-fg': '#A8BCFF',
    '--color-on-accent': '#0E1320',
    '--font-sans': 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif',
    '--font-mono': 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    '--radius-lg': '0.625rem',
    '--radius-xl': '0.875rem',
  },
};

export function readInlinePreviewHostTheme(mode: 'light' | 'dark'): InlinePreviewHostTheme {
  const variables: Record<string, string> = { ...PREVIEW_THEME_DEFAULTS[mode] };
  if (typeof window !== 'undefined' && typeof document !== 'undefined' && document.documentElement) {
    try {
      const style = window.getComputedStyle(document.documentElement);
      for (const name of PREVIEW_THEME_VARS) {
        const value = style.getPropertyValue(name).trim();
        if (value) {
          variables[name] = value;
        }
      }
    } catch {
      // Fall back to static defaults if computed styles are unavailable.
    }
  }
  return { mode, variables };
}
