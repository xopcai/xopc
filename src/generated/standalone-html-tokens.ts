// GENERATED FILE — DO NOT EDIT. Run `pnpm run generate:tokens` from packages/design-tokens.
export const STANDALONE_FONT_SANS = "ui-sans-serif, -apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"SF Pro Display\", \"Segoe UI\", Roboto, \"PingFang SC\", \"HarmonyOS Sans\", \"Hiragino Sans GB\", \"Noto Sans CJK SC\", \"Microsoft YaHei\", sans-serif";
export const STANDALONE_FONT_MONO = "ui-monospace, \"SF Mono\", SFMono-Regular, Menlo, Monaco, Consolas, monospace";

export const STANDALONE_TOKENS = {
  light: {
    canvas: '#F5F5F7',
    rail: '#FAFAFB',
    panel: '#FFFFFF',
    grouped: '#F9F9FB',
    inset: '#E4E5E9',
    hover: '#EFEFF1',
    fg: '#141518',
    muted: '#52555E',
    subtle: '#5D616B',
    edge: '#E5E6EA',
    edgeSubtle: '#EFEFF1',
    accent: '#2C5FE8',
    accentHover: '#2353D6',
    accentSoft: '#F0F5FF',
    accentFg: '#1F4FD1',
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
    canvas: '#141518',
    rail: '#101114',
    panel: '#1C1D22',
    grouped: '#17181C',
    inset: '#272930',
    hover: '#25272D',
    fg: '#F3F4F6',
    muted: '#A8ACB6',
    subtle: '#8F94A0',
    edge: '#2F3239',
    edgeSubtle: '#24262B',
    accent: '#749AFF',
    accentHover: '#8DACFF',
    accentSoft: '#1C2844',
    accentFg: '#AEC4FF',
    onAccent: '#0D1220',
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
