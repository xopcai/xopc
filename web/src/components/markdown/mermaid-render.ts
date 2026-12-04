import { renderMermaidSVG } from 'beautiful-mermaid';

import { MERMAID_THEME_TOKENS } from './mermaid-theme';

/**
 * Render a Mermaid code block to SVG.
 *
 * Uses xopc design-system CSS variables so the diagram automatically follows
 * light/dark theme switches without re-rendering.
 */
export function renderMermaidSvg(code: string): string {
  return renderMermaidSVG(code.trim(), {
    bg: `var(${MERMAID_THEME_TOKENS.bg})`,
    fg: `var(${MERMAID_THEME_TOKENS.fg})`,
    muted: `var(${MERMAID_THEME_TOKENS.muted})`,
    surface: `var(${MERMAID_THEME_TOKENS.surface})`,
    accent: `var(${MERMAID_THEME_TOKENS.accent})`,
    border: `var(${MERMAID_THEME_TOKENS.border})`,
    transparent: true,
  });
}
