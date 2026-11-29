import type { ThemeMode } from './palettes.js';

/**
 * Pure native system font stack shared across Web, Electron, Browser Extension, and standalone HTML.
 * Mobile clients natively use SF Pro (iOS), SansSerif/Roboto (Android), and HarmonyOS Sans (HarmonyOS).
 */
export const SYSTEM_FONT_SANS =
  'ui-sans-serif, -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Segoe UI", Roboto, "PingFang SC", "HarmonyOS Sans", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';

export const SYSTEM_FONT_MONO =
  'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace';

export const MOTION_DURATION_MS = {
  micro: 140,
  exit: 180,
  standard: 220,
  pager: 230,
  emphasis: 280,
  skeleton: 1200,
} as const;

export const DESKTOP_SHADOWS: Record<
  ThemeMode,
  {
    surface: string;
    elevated: string;
    float: string;
    popover: string;
  }
> = {
  light: {
    surface: '0 1px 2px rgb(17 24 39 / 0.04), 0 4px 14px rgb(17 24 39 / 0.03)',
    elevated: '0 2px 10px rgb(17 24 39 / 0.06), 0 8px 26px rgb(17 24 39 / 0.05)',
    float: '0 8px 24px rgb(17 24 39 / 0.08), 0 18px 46px rgb(17 24 39 / 0.07)',
    popover: '0 10px 30px rgb(17 24 39 / 0.1), 0 2px 10px rgb(17 24 39 / 0.06)',
  },
  dark: {
    surface: '0 0 0 1px rgb(255 255 255 / 0.045)',
    elevated: '0 10px 30px rgb(0 0 0 / 0.32), 0 0 0 1px rgb(255 255 255 / 0.05)',
    float: '0 16px 48px rgb(0 0 0 / 0.4), 0 0 0 1px rgb(255 255 255 / 0.055)',
    popover: '0 18px 54px rgb(0 0 0 / 0.38), 0 0 0 1px rgb(255 255 255 / 0.06)',
  },
};
