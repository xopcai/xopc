// GENERATED FILE — DO NOT EDIT. Run `pnpm run generate:tokens` from packages/design-tokens.
export const STANDALONE_FONT_SANS = "ui-sans-serif, -apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"SF Pro Display\", \"Segoe UI\", Roboto, \"PingFang SC\", \"HarmonyOS Sans\", \"Hiragino Sans GB\", \"Noto Sans CJK SC\", \"Microsoft YaHei\", sans-serif";
export const STANDALONE_FONT_MONO = "ui-monospace, \"SF Mono\", SFMono-Regular, Menlo, Monaco, Consolas, monospace";

export const STANDALONE_TOKENS = {
  light: {
    canvas: '#F2F4F7',
    rail: '#E9EDF3',
    panel: '#FFFFFF',
    grouped: '#F7F9FC',
    inset: '#E0E6EF',
    hover: '#E6EBF2',
    fg: '#111827',
    muted: '#475569',
    subtle: '#526074',
    edge: '#DCE2EC',
    edgeSubtle: '#ECEFF4',
    accent: '#2F5EF6',
    accentHover: '#244FE0',
    accentSoft: '#E8F0FF',
    accentFg: '#224FE0',
    onAccent: '#FFFFFF',
    successFg: '#176141',
    successSolid: '#1E8E5A',
    successSoft: '#E6F5EC',
    warningFg: '#734600',
    warningSoft: '#FFF2D2',
    dangerFg: '#A12632',
    dangerSolid: '#D63B47',
    dangerSoft: '#FDECEC',
    shadowSurface: "0 1px 2px rgb(17 24 39 / 0.04), 0 4px 14px rgb(17 24 39 / 0.03)",
    shadowElevated: "0 2px 10px rgb(17 24 39 / 0.06), 0 8px 26px rgb(17 24 39 / 0.05)",
  },
  dark: {
    canvas: '#14171C',
    rail: '#111318',
    panel: '#1B1F26',
    grouped: '#171B21',
    inset: '#242933',
    hover: '#262C37',
    fg: '#F4F6F8',
    muted: '#B8BEC8',
    subtle: '#9099A8',
    edge: '#323844',
    edgeSubtle: '#252932',
    accent: '#6F91FF',
    accentHover: '#86A3FF',
    accentSoft: '#1E2A48',
    accentFg: '#A8BCFF',
    onAccent: '#0E1320',
    successFg: '#66D89A',
    successSolid: '#2CCB7F',
    successSoft: '#1A2F24',
    warningFg: '#FFBC63',
    warningSoft: '#352C22',
    dangerFg: '#FF8383',
    dangerSolid: '#FF5D5D',
    dangerSoft: '#382124',
    shadowSurface: "0 0 0 1px rgb(255 255 255 / 0.045)",
    shadowElevated: "0 10px 30px rgb(0 0 0 / 0.32), 0 0 0 1px rgb(255 255 255 / 0.05)",
  },
  radii: {
    sm: '6px',
    md: '8px',
    lg: '10px',
    xl: '14px',
    xxl: '18px',
    pill: '999px',
  },
} as const;

export function renderStandaloneBaseCssVars(): string {
  const l = STANDALONE_TOKENS.light;
  const d = STANDALONE_TOKENS.dark;
  const rad = STANDALONE_TOKENS.radii;
  return `
:root {
  color-scheme: light dark;
  --font-sans: ${STANDALONE_FONT_SANS};
  --font-mono: ${STANDALONE_FONT_MONO};
  --canvas: ${l.canvas};
  --panel: ${l.panel};
  --grouped: ${l.grouped};
  --inset: ${l.inset};
  --hover: ${l.hover};
  --text: ${l.fg};
  --muted: ${l.muted};
  --subtle: ${l.subtle};
  --edge: ${l.edge};
  --edge-subtle: ${l.edgeSubtle};
  --accent: ${l.accent};
  --accent-hover: ${l.accentHover};
  --accent-soft: ${l.accentSoft};
  --accent-fg: ${l.accentFg};
  --on-accent: ${l.onAccent};
  --success-fg: ${l.successFg};
  --success-soft: ${l.successSoft};
  --warning-fg: ${l.warningFg};
  --warning-soft: ${l.warningSoft};
  --danger-fg: ${l.dangerFg};
  --danger-solid: ${l.dangerSolid};
  --danger-soft: ${l.dangerSoft};
  --shadow-surface: ${l.shadowSurface};
  --shadow-elevated: ${l.shadowElevated};
  --radius-sm: ${rad.sm};
  --radius-md: ${rad.md};
  --radius-lg: ${rad.lg};
  --radius-xl: ${rad.xl};
  --radius-2xl: ${rad.xxl};
  --radius-pill: ${rad.pill};
}
@media (prefers-color-scheme: dark) {
  :root {
    --canvas: ${d.canvas};
    --panel: ${d.panel};
    --grouped: ${d.grouped};
    --inset: ${d.inset};
    --hover: ${d.hover};
    --text: ${d.fg};
    --muted: ${d.muted};
    --subtle: ${d.subtle};
    --edge: ${d.edge};
    --edge-subtle: ${d.edgeSubtle};
    --accent: ${d.accent};
    --accent-hover: ${d.accentHover};
    --accent-soft: ${d.accentSoft};
    --accent-fg: ${d.accentFg};
    --on-accent: ${d.onAccent};
    --success-fg: ${d.successFg};
    --success-soft: ${d.successSoft};
    --warning-fg: ${d.warningFg};
    --warning-soft: ${d.warningSoft};
    --danger-fg: ${d.dangerFg};
    --danger-solid: ${d.dangerSolid};
    --danger-soft: ${d.dangerSoft};
    --shadow-surface: ${d.shadowSurface};
    --shadow-elevated: ${d.shadowElevated};
  }
}`.trim();
}
