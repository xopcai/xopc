import { describe, expect, it } from 'vitest';

import {
  COLOR_SCHEMES,
  SEMANTIC_STATUS,
  THEME_MODES,
  THEME_PALETTES,
  contrastRatio,
  getDesktopRadii,
  getMobileRadii,
  normalizeColorScheme,
} from '../index.js';

describe('@xopcai/design-tokens', () => {
  it('normalizes unknown schemes to default', () => {
    expect(normalizeColorScheme(undefined)).toBe('default');
    expect(normalizeColorScheme('dawn')).toBe('default');
    for (const scheme of COLOR_SCHEMES) {
      expect(normalizeColorScheme(scheme)).toBe(scheme);
    }
  });

  it('satisfies WCAG AA text contrast and borderless surface separation across all 8 appearances', () => {
    for (const scheme of COLOR_SCHEMES) {
      for (const mode of THEME_MODES) {
        const palette = THEME_PALETTES[scheme][mode];
        const status = SEMANTIC_STATUS[mode];
        const tag = `${scheme}.${mode}`;

        // Chat surfaces must remain visually distinct without strokes.
        expect(
          new Set([palette.surface.canvas, palette.chat.card, palette.chat.userBubble]).size,
          `${tag}: distinct canvas/card/userBubble`,
        ).toBe(3);

        // Text hierarchy and accent links >= 4.5:1 on all reading surfaces.
        const readingSurfaces = {
          canvas: palette.surface.canvas,
          panel: palette.surface.panel,
          card: palette.chat.card,
          userBubble: palette.chat.userBubble,
          assistantBubble: palette.chat.assistantBubble,
        };
        for (const [surfaceName, bg] of Object.entries(readingSurfaces)) {
          expect(contrastRatio(palette.text.fg, bg), `${tag}: fg on ${surfaceName}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(palette.text.muted, bg), `${tag}: muted on ${surfaceName}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(palette.accent.fg, bg), `${tag}: accent.fg on ${surfaceName}`).toBeGreaterThanOrEqual(
            4.5,
          );
        }

        // Primary CTA & tonal CTA contrast.
        expect(
          contrastRatio(palette.accent.on, palette.accent.solid),
          `${tag}: accent.on on accent.solid`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(palette.accent.solid, palette.accent.soft),
          `${tag}: accent.solid on accent.soft`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(palette.accent.fg, palette.accent.soft),
          `${tag}: accent.fg on accent.soft`,
        ).toBeGreaterThanOrEqual(4.5);

        // Borderless tonal surface separation ratios (parity with HarmonyOS contrast invariants).
        expect(
          contrastRatio(palette.surface.panel, palette.surface.canvas),
          `${tag}: panel/canvas`,
        ).toBeGreaterThanOrEqual(1.08);
        expect(
          contrastRatio(palette.surface.inset, palette.surface.canvas),
          `${tag}: inset/canvas`,
        ).toBeGreaterThanOrEqual(1.12);
        expect(
          contrastRatio(palette.surface.inset, palette.surface.panel),
          `${tag}: inset/panel`,
        ).toBeGreaterThanOrEqual(1.12);
        expect(
          contrastRatio(palette.chat.assistantBubble, palette.chat.userBubble),
          `${tag}: assistantBubble/userBubble`,
        ).toBeGreaterThanOrEqual(1.15);
        expect(
          contrastRatio(palette.chat.reactionFill, palette.chat.userBubble),
          `${tag}: reactionFill/userBubble`,
        ).toBeGreaterThanOrEqual(1.15);

        // Placeholder text on input fields.
        expect(
          contrastRatio(palette.text.subtle, palette.surface.inset),
          `${tag}: subtle placeholder on inset`,
        ).toBeGreaterThanOrEqual(4.5);

        // Semantic status triads.
        expect(
          contrastRatio(status.success.fg, status.success.soft),
          `${tag}: success.fg on success.soft`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(status.success.fg, palette.chat.card),
          `${tag}: success.fg on card`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(status.warning.fg, status.warning.soft),
          `${tag}: warning.fg on warning.soft`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(status.danger.fg, status.danger.soft),
          `${tag}: danger.fg on danger.soft`,
        ).toBeGreaterThanOrEqual(4.5);

        const dangerSurfaces = {
          canvas: palette.surface.canvas,
          panel: palette.surface.panel,
          card: palette.chat.card,
          userBubble: palette.chat.userBubble,
          inset: palette.surface.inset,
          accentSoft: palette.accent.soft,
          warningSoft: status.warning.soft,
        };
        for (const [surfaceName, bg] of Object.entries(dangerSurfaces)) {
          expect(
            contrastRatio(status.danger.fg, bg),
            `${tag}: danger.fg on ${surfaceName}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('keeps Desktop and Mobile radius ladders strictly monotonic for every color scheme', () => {
    for (const scheme of COLOR_SCHEMES) {
      const d = getDesktopRadii(scheme);
      expect(d.xs).toBeLessThan(d.sm);
      expect(d.sm).toBeLessThan(d.md);
      expect(d.md).toBeLessThan(d.lg);
      expect(d.lg).toBeLessThan(d.xl);
      expect(d.xl).toBeLessThan(d.composer);
      expect(d.composer).toBeLessThan(d.pill);

      const m = getMobileRadii(scheme);
      expect(m.xs).toBeLessThan(m.sm);
      expect(m.sm).toBeLessThan(m.md);
      expect(m.md).toBeLessThan(m.lg);
      expect(m.lg).toBeLessThan(m.composer);
      expect(m.composer).toBeLessThan(m.pill);
    }
  });
});
