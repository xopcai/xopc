// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import {
  calculateMermaidPngDimensions,
  createMermaidSnapshot,
} from '@/components/markdown/mermaid-export';
import { renderMermaidSvg } from '@/components/markdown/mermaid-render';
import { MERMAID_THEME_TOKENS } from '@/components/markdown/mermaid-theme';

describe('Mermaid export', () => {
  it('renders diagrams with explicit high-contrast theme tokens', () => {
    const svg = renderMermaidSvg('sequenceDiagram\n  A->>B: Hello');

    expect(svg).toContain(`--bg:var(${MERMAID_THEME_TOKENS.bg})`);
    expect(svg).toContain(`--fg:var(${MERMAID_THEME_TOKENS.fg})`);
    expect(svg).toContain(`--muted:var(${MERMAID_THEME_TOKENS.muted})`);
    expect(svg).toContain(`--surface:var(${MERMAID_THEME_TOKENS.surface})`);
    expect(svg).toContain(`--accent:var(${MERMAID_THEME_TOKENS.accent})`);
    expect(svg).toContain(`--border:var(${MERMAID_THEME_TOKENS.border})`);
  });

  it('creates a standalone themed and sanitized SVG snapshot', () => {
    const host = document.createElement('div');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 1200 400');
    svg.style.setProperty('--bg', `var(${MERMAID_THEME_TOKENS.bg})`);
    svg.style.setProperty('--fg', `var(${MERMAID_THEME_TOKENS.fg})`);
    svg.style.setProperty('--muted', `var(${MERMAID_THEME_TOKENS.muted})`);
    svg.style.setProperty('--surface', `var(${MERMAID_THEME_TOKENS.surface})`);
    svg.style.setProperty('--accent', `var(${MERMAID_THEME_TOKENS.accent})`);
    svg.style.setProperty('--border', `var(${MERMAID_THEME_TOKENS.border})`);
    svg.innerHTML = [
      '<style>@import url(https://example.invalid/font.css); text { fill: var(--fg); }</style>',
      '<script>alert(1)</script>',
      '<foreignObject><div>unsafe</div></foreignObject>',
      '<text x="10" y="20">Safe</text>',
    ].join('');
    host.appendChild(svg);
    document.body.appendChild(host);

    const snapshot = createMermaidSnapshot(svg, host);

    expect(snapshot.width).toBe(1200);
    expect(snapshot.height).toBe(400);
    expect(snapshot.svg).toContain('data-mermaid-export-background');
    expect(snapshot.svg).not.toContain('@import');
    expect(snapshot.svg).not.toContain('<script');
    expect(snapshot.svg).not.toContain('foreignObject');
    for (const token of Object.values(MERMAID_THEME_TOKENS)) {
      expect(snapshot.svg).not.toContain(`var(${token})`);
    }
    expect(snapshot.svg).toContain('--muted:');
    expect(snapshot.svg).toContain('--surface:');
    host.remove();
  });

  it('caps large PNG exports by dimension and total pixel area', () => {
    const result = calculateMermaidPngDimensions(12_000, 6_000);

    expect(result.width).toBeLessThanOrEqual(8192);
    expect(result.height).toBeLessThanOrEqual(8192);
    expect(result.width * result.height).toBeLessThanOrEqual(32_000_000);
    expect(result.scale).toBeLessThan(1);
  });
});
