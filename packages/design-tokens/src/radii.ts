import type { ColorScheme } from './palettes.js';

export const THEME_CORNER_SCALE: Record<ColorScheme, number> = {
  default: 1.0,
  porcelain: 1.0,
  emerald: 0.8,
  clay: 1.2,
};

/**
 * Desktop Apple-soft radius ladder (px):
 *   xs (6)       -> inline code, micro chips, checkboxes
 *   sm (8)       -> compact controls, select options, small badges
 *   md (10)      -> standard buttons, inputs, sidebar rows
 *   lg (14)      -> cards, grouped containers, menus
 *   xl (18)      -> modals, drawers, chat bubbles, assistant capsules
 *   composer (22)-> chat composer shell
 *   pill (9999)  -> segmented pills, avatars, rounded badges
 */
export const DESKTOP_BASE_RADII = {
  xs: 6,
  sm: 8,
  md: 10,
  lg: 14,
  xl: 18,
  composer: 22,
  pill: 9999,
} as const;

/**
 * Mobile touch radius ladder (pt = dp = vp):
 *   xs (8)       -> code blocks, micro surfaces
 *   sm (12)      -> buttons, inline banners, inputs
 *   md (16)      -> cards, undo bar, grouped surfaces
 *   lg (20)      -> bottom sheets, assistant bubbles
 *   composer (24)-> chat composer shell (unified across iOS / Android / HarmonyOS)
 *   pill (999)   -> capsules, floating tab bar, avatars, badges
 */
export const MOBILE_BASE_RADII = {
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  composer: 24,
  pill: 999,
} as const;

export function scaleRadius(base: number, scheme: ColorScheme): number {
  if (base >= 999) {
    return base;
  }
  return Math.round(base * THEME_CORNER_SCALE[scheme]);
}

export function getDesktopRadii(scheme: ColorScheme) {
  return {
    xs: scaleRadius(DESKTOP_BASE_RADII.xs, scheme),
    sm: scaleRadius(DESKTOP_BASE_RADII.sm, scheme),
    md: scaleRadius(DESKTOP_BASE_RADII.md, scheme),
    lg: scaleRadius(DESKTOP_BASE_RADII.lg, scheme),
    xl: scaleRadius(DESKTOP_BASE_RADII.xl, scheme),
    composer: scaleRadius(DESKTOP_BASE_RADII.composer, scheme),
    pill: DESKTOP_BASE_RADII.pill,
  };
}

export function getMobileRadii(scheme: ColorScheme) {
  return {
    xs: scaleRadius(MOBILE_BASE_RADII.xs, scheme),
    sm: scaleRadius(MOBILE_BASE_RADII.sm, scheme),
    md: scaleRadius(MOBILE_BASE_RADII.md, scheme),
    lg: scaleRadius(MOBILE_BASE_RADII.lg, scheme),
    composer: scaleRadius(MOBILE_BASE_RADII.composer, scheme),
    pill: MOBILE_BASE_RADII.pill,
  };
}
