/**
 * Design-system CSS custom properties mapped to `beautiful-mermaid` theme slots.
 *
 * Shared by SVG rendering (`mermaid-render.ts`) and standalone snapshot export
 * (`mermaid-export.ts`) so inline diagrams, enlarged previews, and SVG/PNG
 * exports stay visually identical across all color schemes and light/dark modes.
 */
export const MERMAID_THEME_TOKENS = {
  bg: '--color-surface-grouped',
  fg: '--color-fg',
  muted: '--color-fg-muted',
  surface: '--color-surface-overlay',
  accent: '--color-accent-fg',
  border: '--color-edge-strong',
} as const;

export const MERMAID_THEME_FALLBACKS = {
  bg: '#f7f9fc',
  fg: '#111827',
  muted: '#475569',
  surface: '#ffffff',
  accent: '#224fe0',
  border: '#c4cedc',
} as const;
