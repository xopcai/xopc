#!/usr/bin/env tsx
/**
 * Generate cross-platform visual design tokens from packages/design-tokens.
 *
 * Usage:
 *   pnpm run generate:tokens
 *   pnpm run check:tokens
 *   tsx scripts/generate-design-tokens.mts --target=web
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CHART_EXTRA_SERIES_COLORS,
  COLOR_SCHEMES,
  DESKTOP_SHADOWS,
  MOBILE_BASE_RADII,
  SEMANTIC_STATUS,
  SYSTEM_FONT_MONO,
  SYSTEM_FONT_SANS,
  THEME_CORNER_SCALE,
  THEME_MODES,
  THEME_PALETTES,
  getDesktopRadii,
  type ColorScheme,
  type ThemeMode,
} from '../packages/design-tokens/src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const checkMode = process.argv.includes('--check');
const requestedTarget = process.argv
  .find((arg) => arg.startsWith('--target='))
  ?.slice('--target='.length);

const validTargets = new Set([
  'all',
  'web',
  'browser-ext',
  'electron',
  'ios',
  'android',
  'harmony',
  'tui',
  'charts',
  'standalone-html',
]);
const target = requestedTarget ?? 'all';
if (!validTargets.has(target)) {
  throw new Error(`Unknown --target value ${JSON.stringify(target)}. Use: ${[...validTargets].join(', ')}`);
}

const BANNER_SLASH = '// GENERATED FILE — DO NOT EDIT. Run `pnpm run generate:tokens` from packages/design-tokens.';
const BANNER_CSS = '/* GENERATED FILE — DO NOT EDIT. Run `pnpm run generate:tokens` from packages/design-tokens. */';

function toRem(px: number): string {
  if (px >= 9999) return '9999px';
  const rem = px / 16;
  return `${Number(rem.toFixed(4))}rem`;
}

function hexToUInt32Literal(hex: string): string {
  return `0x${hex.slice(1).toUpperCase()}`;
}

function hexToKotlinColor(hex: string): string {
  if (hex.length === 9 && hex.startsWith('#')) {
    return `Color(0x${hex.slice(1).toUpperCase()})`;
  }
  return `Color(0xFF${hex.slice(1).toUpperCase()})`;
}

function renderWebTokensCss(): string {
  const light = THEME_PALETTES.default.light;
  const dark = THEME_PALETTES.default.dark;
  const lightStatus = SEMANTIC_STATUS.light;
  const darkStatus = SEMANTIC_STATUS.dark;
  const baseRadii = getDesktopRadii('default');

  const lines: string[] = [
    BANNER_CSS,
    '',
    '@theme {',
    `  --font-sans: ${SYSTEM_FONT_SANS};`,
    `  --font-mono: ${SYSTEM_FONT_MONO};`,
    '',
    '  /* Surfaces — light default (Calm Intelligence) */',
    `  --color-surface-base: ${light.surface.canvas};`,
    `  --color-surface-rail: ${light.surface.rail};`,
    `  --color-surface-panel: ${light.surface.panel};`,
    `  --color-surface-overlay: ${light.surface.overlay};`,
    `  --color-surface-grouped: ${light.surface.grouped};`,
    `  --color-surface-inset: ${light.surface.inset};`,
    `  --color-surface-terminal: ${lightStatus.terminal};`,
    `  --color-surface-hover: ${light.surface.hover};`,
    `  --color-surface-active: ${light.surface.active};`,
    '',
    '  /* Device hardware preview chrome */',
    '  --color-phone-shell: #303743;',
    '  --color-phone-rim: #68758A;',
    '  --shadow-phone-device: 0 12px 28px rgb(17 24 39 / 0.16), 0 2px 4px rgb(17 24 39 / 0.12);',
    '',
    '  /* Foreground text hierarchy */',
    `  --color-fg: ${light.text.fg};`,
    `  --color-fg-muted: ${light.text.muted};`,
    `  --color-fg-subtle: ${light.text.subtle};`,
    `  --color-fg-disabled: ${light.text.disabled};`,
    '',
    '  /* Borders (used for desktop overlays, popovers, inputs, and dense dividers) */',
    `  --color-edge-subtle: ${light.edge.subtle};`,
    `  --color-edge: ${light.edge.default};`,
    `  --color-edge-strong: ${light.edge.strong};`,
    '',
    '  /* Brand accent — Loop Blue */',
    `  --color-accent: ${light.accent.solid};`,
    `  --color-accent-hover: ${light.accent.hover};`,
    `  --color-accent-active: ${light.accent.active};`,
    `  --color-accent-soft: ${light.accent.soft};`,
    `  --color-accent-fg: ${light.accent.fg};`,
    `  --color-on-accent: ${light.accent.on};`,
    `  --color-loop-indigo: ${light.brand.loopIndigo};`,
    `  --color-momentum-cyan: ${light.brand.momentumCyan};`,
    '',
    '  /* Chat role surfaces */',
    `  --color-chat-user: ${light.chat.userBubble};`,
    `  --color-chat-assistant: ${light.chat.assistantBubble};`,
    `  --color-chat-card: ${light.chat.card};`,
    `  --color-chat-reaction: ${light.chat.reactionFill};`,
    '',
    '  /* Restrained neutral checkbox fill */',
    `  --color-checkbox-accent: ${lightStatus.checkboxAccent};`,
    '  --checkbox-icon-tick: url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 12 12\' fill=\'none\'%3E%3Cpath d=\'M2.5 6.2 5 8.7 9.5 3.8\' stroke=\'%23ffffff\' stroke-width=\'1.85\' stroke-linecap=\'round\' stroke-linejoin=\'round\'/%3E%3C/svg%3E");',
    '',
    '  /* Semantic status triads (WCAG AA across all themes) */',
    `  --color-success: ${lightStatus.success.fg};`,
    `  --color-success-fg: ${lightStatus.success.fg};`,
    `  --color-success-solid: ${lightStatus.success.solid};`,
    `  --color-success-soft: ${lightStatus.success.soft};`,
    `  --color-warning: ${lightStatus.warning.fg};`,
    `  --color-warning-fg: ${lightStatus.warning.fg};`,
    `  --color-warning-solid: ${lightStatus.warning.solid};`,
    `  --color-warning-soft: ${lightStatus.warning.soft};`,
    `  --color-danger: ${lightStatus.danger.fg};`,
    `  --color-danger-fg: ${lightStatus.danger.fg};`,
    `  --color-danger-solid: ${lightStatus.danger.solid};`,
    `  --color-danger-soft: ${lightStatus.danger.soft};`,
    `  --color-info: ${light.accent.fg};`,
    `  --color-info-fg: ${light.accent.fg};`,
    `  --color-info-solid: ${light.accent.solid};`,
    `  --color-info-soft: ${light.accent.soft};`,
    '',
    '  /* Scrim */',
    `  --color-scrim: ${lightStatus.scrim.css};`,
    '',
    '  /* Apple-soft desktop radius ladder (scaled uniformly by scheme multiplier) */',
    `  --radius-sm: ${toRem(baseRadii.xs)};`,
    `  --radius-md: ${toRem(baseRadii.sm)};`,
    `  --radius-lg: ${toRem(baseRadii.md)};`,
    `  --radius-xl: ${toRem(baseRadii.lg)};`,
    `  --radius-2xl: ${toRem(baseRadii.xl)};`,
    `  --radius-composer: ${toRem(baseRadii.composer)};`,
    '  --radius-pill: 9999px;',
    '',
    '  /* Elevation — restrained lift for overlays/popovers only */',
    `  --shadow-surface: ${DESKTOP_SHADOWS.light.surface};`,
    `  --shadow-elevated: ${DESKTOP_SHADOWS.light.elevated};`,
    `  --shadow-float: ${DESKTOP_SHADOWS.light.float};`,
    `  --shadow-popover: ${DESKTOP_SHADOWS.light.popover};`,
    '',
    '  /* Main layout measures */',
    '  --max-width-app-main: 72rem;',
    '  --max-width-chat-frame: 52rem;',
    '  --max-width-chat-reading: 50rem;',
    '  --max-width-chat-user: 42rem;',
    '}',
    '',
    ':root {',
    `  --app-chrome-bg: ${light.chrome.appBg};`,
    `  --app-chrome-sidebar-bg: ${light.chrome.sidebarBg};`,
    '}',
    '',
    '/* Dark — lifted workstation gray, restrained rim light */',
    'html.dark {',
    '  color-scheme: dark;',
    `  --color-surface-base: ${dark.surface.canvas};`,
    `  --color-surface-rail: ${dark.surface.rail};`,
    `  --color-surface-panel: ${dark.surface.panel};`,
    `  --color-surface-overlay: ${dark.surface.overlay};`,
    `  --color-surface-grouped: ${dark.surface.grouped};`,
    `  --color-surface-inset: ${dark.surface.inset};`,
    `  --color-surface-terminal: ${darkStatus.terminal};`,
    `  --color-surface-hover: ${dark.surface.hover};`,
    `  --color-surface-active: ${dark.surface.active};`,
    '  --color-phone-shell: #252D39;',
    '  --color-phone-rim: #7B899E;',
    '  --shadow-phone-device: 0 6px 16px rgb(0 0 0 / 0.24);',
    `  --color-fg: ${dark.text.fg};`,
    `  --color-fg-muted: ${dark.text.muted};`,
    `  --color-fg-subtle: ${dark.text.subtle};`,
    `  --color-fg-disabled: ${dark.text.disabled};`,
    `  --color-edge-subtle: ${dark.edge.subtle};`,
    `  --color-edge: ${dark.edge.default};`,
    `  --color-edge-strong: ${dark.edge.strong};`,
    `  --color-accent: ${dark.accent.solid};`,
    `  --color-accent-hover: ${dark.accent.hover};`,
    `  --color-accent-active: ${dark.accent.active};`,
    `  --color-accent-soft: ${dark.accent.soft};`,
    `  --color-accent-fg: ${dark.accent.fg};`,
    `  --color-on-accent: ${dark.accent.on};`,
    `  --color-loop-indigo: ${dark.brand.loopIndigo};`,
    `  --color-momentum-cyan: ${dark.brand.momentumCyan};`,
    `  --color-chat-user: ${dark.chat.userBubble};`,
    `  --color-chat-assistant: ${dark.chat.assistantBubble};`,
    `  --color-chat-card: ${dark.chat.card};`,
    `  --color-chat-reaction: ${dark.chat.reactionFill};`,
    `  --color-checkbox-accent: ${darkStatus.checkboxAccent};`,
    `  --color-success: ${darkStatus.success.fg};`,
    `  --color-success-fg: ${darkStatus.success.fg};`,
    `  --color-success-solid: ${darkStatus.success.solid};`,
    `  --color-success-soft: ${darkStatus.success.soft};`,
    `  --color-warning: ${darkStatus.warning.fg};`,
    `  --color-warning-fg: ${darkStatus.warning.fg};`,
    `  --color-warning-solid: ${darkStatus.warning.solid};`,
    `  --color-warning-soft: ${darkStatus.warning.soft};`,
    `  --color-danger: ${darkStatus.danger.fg};`,
    `  --color-danger-fg: ${darkStatus.danger.fg};`,
    `  --color-danger-solid: ${darkStatus.danger.solid};`,
    `  --color-danger-soft: ${darkStatus.danger.soft};`,
    `  --color-info: ${dark.accent.fg};`,
    `  --color-info-fg: ${dark.accent.fg};`,
    `  --color-info-solid: ${dark.accent.solid};`,
    `  --color-info-soft: ${dark.accent.soft};`,
    `  --color-scrim: ${darkStatus.scrim.css};`,
    `  --shadow-surface: ${DESKTOP_SHADOWS.dark.surface};`,
    `  --shadow-elevated: ${DESKTOP_SHADOWS.dark.elevated};`,
    `  --shadow-float: ${DESKTOP_SHADOWS.dark.float};`,
    `  --shadow-popover: ${DESKTOP_SHADOWS.dark.popover};`,
    `  --app-chrome-bg: ${dark.chrome.appBg};`,
    `  --app-chrome-sidebar-bg: ${dark.chrome.sidebarBg};`,
    '}',
  ];

  const emitSchemeBlock = (selector: string, scheme: ColorScheme, mode: ThemeMode) => {
    const p = THEME_PALETTES[scheme][mode];
    const r = getDesktopRadii(scheme);
    lines.push('');
    lines.push(`${selector} {`);
    lines.push(`  --color-surface-base: ${p.surface.canvas};`);
    lines.push(`  --color-surface-rail: ${p.surface.rail};`);
    lines.push(`  --color-surface-panel: ${p.surface.panel};`);
    lines.push(`  --color-surface-overlay: ${p.surface.overlay};`);
    lines.push(`  --color-surface-grouped: ${p.surface.grouped};`);
    lines.push(`  --color-surface-inset: ${p.surface.inset};`);
    lines.push(`  --color-surface-hover: ${p.surface.hover};`);
    lines.push(`  --color-surface-active: ${p.surface.active};`);
    lines.push(`  --color-fg: ${p.text.fg};`);
    lines.push(`  --color-fg-muted: ${p.text.muted};`);
    lines.push(`  --color-fg-subtle: ${p.text.subtle};`);
    lines.push(`  --color-fg-disabled: ${p.text.disabled};`);
    lines.push(`  --color-edge-subtle: ${p.edge.subtle};`);
    lines.push(`  --color-edge: ${p.edge.default};`);
    lines.push(`  --color-edge-strong: ${p.edge.strong};`);
    lines.push(`  --color-accent: ${p.accent.solid};`);
    lines.push(`  --color-accent-hover: ${p.accent.hover};`);
    lines.push(`  --color-accent-active: ${p.accent.active};`);
    lines.push(`  --color-accent-soft: ${p.accent.soft};`);
    lines.push(`  --color-accent-fg: ${p.accent.fg};`);
    lines.push(`  --color-on-accent: ${p.accent.on};`);
    lines.push(`  --color-info: ${p.accent.fg};`);
    lines.push(`  --color-info-fg: ${p.accent.fg};`);
    lines.push(`  --color-info-solid: ${p.accent.solid};`);
    lines.push(`  --color-info-soft: ${p.accent.soft};`);
    lines.push(`  --color-loop-indigo: ${p.brand.loopIndigo};`);
    lines.push(`  --color-momentum-cyan: ${p.brand.momentumCyan};`);
    lines.push(`  --color-chat-user: ${p.chat.userBubble};`);
    lines.push(`  --color-chat-assistant: ${p.chat.assistantBubble};`);
    lines.push(`  --color-chat-card: ${p.chat.card};`);
    lines.push(`  --color-chat-reaction: ${p.chat.reactionFill};`);
    lines.push(`  --app-chrome-bg: ${p.chrome.appBg};`);
    lines.push(`  --app-chrome-sidebar-bg: ${p.chrome.sidebarBg};`);
    if (THEME_CORNER_SCALE[scheme] !== 1.0) {
      lines.push(`  --radius-sm: ${toRem(r.xs)};`);
      lines.push(`  --radius-md: ${toRem(r.sm)};`);
      lines.push(`  --radius-lg: ${toRem(r.md)};`);
      lines.push(`  --radius-xl: ${toRem(r.lg)};`);
      lines.push(`  --radius-2xl: ${toRem(r.xl)};`);
      lines.push(`  --radius-composer: ${toRem(r.composer)};`);
    }
    lines.push('}');
  };

  for (const scheme of COLOR_SCHEMES) {
    if (scheme === 'default') continue;
    emitSchemeBlock(`html[data-color-scheme="${scheme}"]`, scheme, 'light');
    emitSchemeBlock(`html.dark[data-color-scheme="${scheme}"]`, scheme, 'dark');
  }

  lines.push('');
  return lines.join('\n');
}

function renderBrowserExtTokensCss(): string {
  const lines: string[] = [BANNER_CSS];

  const emitBlock = (selector: string, scheme: ColorScheme, mode: ThemeMode, includeFonts: boolean) => {
    const p = THEME_PALETTES[scheme][mode];
    const s = SEMANTIC_STATUS[mode];
    const r = getDesktopRadii(scheme);
    const sh = DESKTOP_SHADOWS[mode];
    lines.push('');
    lines.push(`${selector} {`);
    if (includeFonts) {
      lines.push(`  color-scheme: ${mode};`);
      lines.push(`  --font-sans: ${SYSTEM_FONT_SANS};`);
      lines.push(`  --font-mono: ${SYSTEM_FONT_MONO};`);
    }
    lines.push(`  --surface-base: ${p.surface.canvas};`);
    lines.push(`  --surface-rail: ${p.surface.rail};`);
    lines.push(`  --surface-panel: ${p.surface.panel};`);
    lines.push(`  --surface-overlay: ${p.surface.overlay};`);
    lines.push(`  --surface-grouped: ${p.surface.grouped};`);
    lines.push(`  --surface-inset: ${p.surface.inset};`);
    lines.push(`  --surface-hover: ${p.surface.hover};`);
    lines.push(`  --surface-active: ${p.surface.active};`);
    lines.push(`  --fg: ${p.text.fg};`);
    lines.push(`  --fg-muted: ${p.text.muted};`);
    lines.push(`  --fg-subtle: ${p.text.subtle};`);
    lines.push(`  --fg-disabled: ${p.text.disabled};`);
    lines.push(`  --edge-subtle: ${p.edge.subtle};`);
    lines.push(`  --edge: ${p.edge.default};`);
    lines.push(`  --edge-strong: ${p.edge.strong};`);
    lines.push(`  --accent: ${p.accent.solid};`);
    lines.push(`  --accent-hover: ${p.accent.hover};`);
    lines.push(`  --accent-soft: ${p.accent.soft};`);
    lines.push(`  --accent-fg: ${p.accent.fg};`);
    lines.push(`  --on-accent: ${p.accent.on};`);
    lines.push(`  --chat-user: ${p.chat.userBubble};`);
    lines.push(`  --chat-assistant: ${p.chat.assistantBubble};`);
    lines.push(`  --success: ${s.success.fg};`);
    lines.push(`  --success-solid: ${s.success.solid};`);
    lines.push(`  --success-soft: ${s.success.soft};`);
    lines.push(`  --danger: ${s.danger.fg};`);
    lines.push(`  --danger-solid: ${s.danger.solid};`);
    lines.push(`  --danger-soft: ${s.danger.soft};`);
    lines.push(`  --warning: ${s.warning.fg};`);
    lines.push(`  --warning-solid: ${s.warning.solid};`);
    lines.push(`  --warning-soft: ${s.warning.soft};`);
    lines.push(`  --scrim: ${s.scrim.css};`);
    lines.push(`  --radius-sm: ${r.xs}px;`);
    lines.push(`  --radius-md: ${r.sm}px;`);
    lines.push(`  --radius-lg: ${r.md}px;`);
    lines.push(`  --radius-xl: ${r.lg}px;`);
    lines.push(`  --radius-2xl: ${r.xl}px;`);
    lines.push(`  --radius-composer: ${r.composer}px;`);
    lines.push('  --radius-pill: 999px;');
    lines.push(`  --shadow-surface: ${sh.surface};`);
    lines.push(`  --shadow-elevated: ${sh.elevated};`);
    lines.push(`  --shadow-float: ${sh.float};`);
    lines.push(`  --shadow-popover: ${sh.popover};`);
    lines.push('}');
  };

  emitBlock(':root', 'default', 'light', true);
  emitBlock(":root[data-theme='dark']", 'default', 'dark', true);
  for (const scheme of COLOR_SCHEMES) {
    if (scheme === 'default') continue;
    emitBlock(`:root[data-color-scheme='${scheme}']`, scheme, 'light', false);
    emitBlock(`:root[data-theme='dark'][data-color-scheme='${scheme}']`, scheme, 'dark', false);
  }

  lines.push('');
  return lines.join('\n');
}

function renderElectronShellTokens(): string {
  const desktopRadiiByScheme = Object.fromEntries(
    COLOR_SCHEMES.map((scheme) => [scheme, getDesktopRadii(scheme)]),
  );

  return `${BANNER_SLASH}
export type ShellColorScheme = 'default' | 'porcelain' | 'emerald' | 'clay';
export type ShellThemeMode = 'light' | 'dark';

export const SHELL_FONT_SANS = ${JSON.stringify(SYSTEM_FONT_SANS)};
export const SHELL_FONT_MONO = ${JSON.stringify(SYSTEM_FONT_MONO)};

export const SHELL_PALETTES = ${JSON.stringify(THEME_PALETTES, null, 2)} as const;

export const SHELL_STATUS = ${JSON.stringify(SEMANTIC_STATUS, null, 2)} as const;

export const SHELL_RADII = ${JSON.stringify(desktopRadiiByScheme, null, 2)} as const;

export const SHELL_SHADOWS = ${JSON.stringify(DESKTOP_SHADOWS, null, 2)} as const;

export function normalizeShellColorScheme(value: unknown): ShellColorScheme {
  if (value === 'porcelain' || value === 'emerald' || value === 'clay') {
    return value;
  }
  return 'default';
}

export function getShellWindowBackground(scheme: ShellColorScheme, isDark: boolean): string {
  return SHELL_PALETTES[scheme][isDark ? 'dark' : 'light'].surface.canvas;
}

export function getShellTitlebarSymbolColor(scheme: ShellColorScheme, isDark: boolean): string {
  return SHELL_PALETTES[scheme][isDark ? 'dark' : 'light'].text.muted;
}
`;
}

function renderIosTokensSwift(): string {
  const lines: string[] = [
    BANNER_SLASH,
    'import SwiftUI',
    '',
    'struct GeneratedMobileColorHexPalette: Sendable {',
    '    let canvas: UInt32',
    '    let panel: UInt32',
    '    let grouped: UInt32',
    '    let input: UInt32',
    '    let active: UInt32',
    '    let border: UInt32',
    '    let foreground: UInt32',
    '    let secondary: UInt32',
    '    let tertiary: UInt32',
    '    let action: UInt32',
    '    let actionFg: UInt32',
    '    let accentSoft: UInt32',
    '    let onAction: UInt32',
    '    let danger: UInt32',
    '    let bubble: UInt32',
    '    let assistantBubble: UInt32',
    '    let card: UInt32',
    '    let reaction: UInt32',
    '}',
    '',
    'enum GeneratedDesignTokens {',
    `    static let radiusXs: CGFloat = ${MOBILE_BASE_RADII.xs}`,
    `    static let radiusSm: CGFloat = ${MOBILE_BASE_RADII.sm}`,
    `    static let radiusMd: CGFloat = ${MOBILE_BASE_RADII.md}`,
    `    static let radiusLg: CGFloat = ${MOBILE_BASE_RADII.lg}`,
    `    static let radiusComposer: CGFloat = ${MOBILE_BASE_RADII.composer}`,
    `    static let radiusPill: CGFloat = ${MOBILE_BASE_RADII.pill}`,
    '',
    '    static func cornerScale(for schemeId: String) -> CGFloat {',
    '        switch schemeId {',
    `        case "emerald": return ${THEME_CORNER_SCALE.emerald}`,
    `        case "clay": return ${THEME_CORNER_SCALE.clay}`,
    '        default: return 1.0',
    '        }',
    '    }',
    '',
    `    static let dangerSoftLight: UInt32 = ${hexToUInt32Literal(SEMANTIC_STATUS.light.danger.soft)}`,
    `    static let dangerSoftDark: UInt32 = ${hexToUInt32Literal(SEMANTIC_STATUS.dark.danger.soft)}`,
    `    static let attentionLight: UInt32 = ${hexToUInt32Literal(SEMANTIC_STATUS.light.warning.soft)}`,
    `    static let attentionDark: UInt32 = ${hexToUInt32Literal(SEMANTIC_STATUS.dark.warning.soft)}`,
    `    static let onAttentionLight: UInt32 = ${hexToUInt32Literal(SEMANTIC_STATUS.light.warning.fg)}`,
    `    static let onAttentionDark: UInt32 = ${hexToUInt32Literal(SEMANTIC_STATUS.dark.warning.fg)}`,
    `    static let successLight: UInt32 = ${hexToUInt32Literal(SEMANTIC_STATUS.light.success.fg)}`,
    `    static let successDark: UInt32 = ${hexToUInt32Literal(SEMANTIC_STATUS.dark.success.fg)}`,
    `    static let successSoftLight: UInt32 = ${hexToUInt32Literal(SEMANTIC_STATUS.light.success.soft)}`,
    `    static let successSoftDark: UInt32 = ${hexToUInt32Literal(SEMANTIC_STATUS.dark.success.soft)}`,
    `    static let scrimLightAlpha: Double = ${SEMANTIC_STATUS.light.scrim.alpha}`,
    `    static let scrimDarkAlpha: Double = ${SEMANTIC_STATUS.dark.scrim.alpha}`,
    '',
    '    static func palette(schemeId: String, dark: Bool) -> GeneratedMobileColorHexPalette {',
    '        switch (schemeId, dark) {',
  ];

  for (const scheme of COLOR_SCHEMES) {
    for (const mode of THEME_MODES) {
      const p = THEME_PALETTES[scheme][mode];
      const s = SEMANTIC_STATUS[mode];
      const isDark = mode === 'dark';
      const caseLabel =
        scheme === 'default' ? (isDark ? 'default' : '(_, false)') : `("${scheme}", ${isDark})`;
      if (scheme === 'default') continue;
      lines.push(`        case ${caseLabel}:`);
      lines.push('            return GeneratedMobileColorHexPalette(');
      lines.push(`                canvas: ${hexToUInt32Literal(p.surface.canvas)},`);
      lines.push(`                panel: ${hexToUInt32Literal(p.surface.panel)},`);
      lines.push(`                grouped: ${hexToUInt32Literal(p.surface.grouped)},`);
      lines.push(`                input: ${hexToUInt32Literal(p.surface.inset)},`);
      lines.push(`                active: ${hexToUInt32Literal(p.surface.active)},`);
      lines.push(`                border: ${hexToUInt32Literal(p.edge.default)},`);
      lines.push(`                foreground: ${hexToUInt32Literal(p.text.fg)},`);
      lines.push(`                secondary: ${hexToUInt32Literal(p.text.muted)},`);
      lines.push(`                tertiary: ${hexToUInt32Literal(p.text.subtle)},`);
      lines.push(`                action: ${hexToUInt32Literal(p.accent.solid)},`);
      lines.push(`                actionFg: ${hexToUInt32Literal(p.accent.fg)},`);
      lines.push(`                accentSoft: ${hexToUInt32Literal(p.accent.soft)},`);
      lines.push(`                onAction: ${hexToUInt32Literal(p.accent.on)},`);
      lines.push(`                danger: ${hexToUInt32Literal(s.danger.fg)},`);
      lines.push(`                bubble: ${hexToUInt32Literal(p.chat.userBubble)},`);
      lines.push(`                assistantBubble: ${hexToUInt32Literal(p.chat.assistantBubble)},`);
      lines.push(`                card: ${hexToUInt32Literal(p.chat.card)},`);
      lines.push(`                reaction: ${hexToUInt32Literal(p.chat.reactionFill)}`);
      lines.push('            )');
    }
  }

  for (const mode of THEME_MODES) {
    const p = THEME_PALETTES.default[mode];
    const s = SEMANTIC_STATUS[mode];
    const isDark = mode === 'dark';
    lines.push(isDark ? '        case (_, true):' : '        case (_, false):');
    lines.push('            return GeneratedMobileColorHexPalette(');
    lines.push(`                canvas: ${hexToUInt32Literal(p.surface.canvas)},`);
    lines.push(`                panel: ${hexToUInt32Literal(p.surface.panel)},`);
    lines.push(`                grouped: ${hexToUInt32Literal(p.surface.grouped)},`);
    lines.push(`                input: ${hexToUInt32Literal(p.surface.inset)},`);
    lines.push(`                active: ${hexToUInt32Literal(p.surface.active)},`);
    lines.push(`                border: ${hexToUInt32Literal(p.edge.default)},`);
    lines.push(`                foreground: ${hexToUInt32Literal(p.text.fg)},`);
    lines.push(`                secondary: ${hexToUInt32Literal(p.text.muted)},`);
    lines.push(`                tertiary: ${hexToUInt32Literal(p.text.subtle)},`);
    lines.push(`                action: ${hexToUInt32Literal(p.accent.solid)},`);
    lines.push(`                actionFg: ${hexToUInt32Literal(p.accent.fg)},`);
    lines.push(`                accentSoft: ${hexToUInt32Literal(p.accent.soft)},`);
    lines.push(`                onAction: ${hexToUInt32Literal(p.accent.on)},`);
    lines.push(`                danger: ${hexToUInt32Literal(s.danger.fg)},`);
    lines.push(`                bubble: ${hexToUInt32Literal(p.chat.userBubble)},`);
    lines.push(`                assistantBubble: ${hexToUInt32Literal(p.chat.assistantBubble)},`);
    lines.push(`                card: ${hexToUInt32Literal(p.chat.card)},`);
    lines.push(`                reaction: ${hexToUInt32Literal(p.chat.reactionFill)}`);
    lines.push('            )');
  }

  lines.push('        }');
  lines.push('    }');
  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

function renderAndroidTokensKt(): string {
  const lines: string[] = [
    BANNER_SLASH,
    'package ai.xopc.mobile.theme',
    '',
    'import androidx.compose.ui.graphics.Color',
    '',
    'data class GeneratedXopcPalette(',
    '    val surface: Color,',
    '    val panel: Color,',
    '    val grouped: Color,',
    '    val input: Color,',
    '    val active: Color,',
    '    val border: Color,',
    '    val foreground: Color,',
    '    val secondary: Color,',
    '    val tertiary: Color,',
    '    val accent: Color,',
    '    val accentFg: Color,',
    '    val accentSoft: Color,',
    '    val onAccent: Color,',
    '    val danger: Color,',
    '    val chatUser: Color,',
    '    val chatAssistant: Color,',
    '    val chatCard: Color,',
    '    val chatReaction: Color,',
    ')',
    '',
    'object GeneratedDesignTokens {',
    `    const val RadiusXs = ${MOBILE_BASE_RADII.xs}`,
    `    const val RadiusSm = ${MOBILE_BASE_RADII.sm}`,
    `    const val RadiusMd = ${MOBILE_BASE_RADII.md}`,
    `    const val RadiusLg = ${MOBILE_BASE_RADII.lg}`,
    `    const val RadiusComposer = ${MOBILE_BASE_RADII.composer}`,
    `    const val RadiusPill = ${MOBILE_BASE_RADII.pill}`,
    '',
    '    fun cornerScale(scheme: String): Float = when (scheme) {',
    `        "emerald" -> ${THEME_CORNER_SCALE.emerald}f`,
    `        "clay" -> ${THEME_CORNER_SCALE.clay}f`,
    '        else -> 1.0f',
    '    }',
    '',
    `    val SuccessLight = ${hexToKotlinColor(SEMANTIC_STATUS.light.success.fg)}`,
    `    val SuccessDark = ${hexToKotlinColor(SEMANTIC_STATUS.dark.success.fg)}`,
    `    val SuccessSoftLight = ${hexToKotlinColor(SEMANTIC_STATUS.light.success.soft)}`,
    `    val SuccessSoftDark = ${hexToKotlinColor(SEMANTIC_STATUS.dark.success.soft)}`,
    `    val WarningFillLight = ${hexToKotlinColor(SEMANTIC_STATUS.light.warning.soft)}`,
    `    val WarningFillDark = ${hexToKotlinColor(SEMANTIC_STATUS.dark.warning.soft)}`,
    `    val WarningFgLight = ${hexToKotlinColor(SEMANTIC_STATUS.light.warning.fg)}`,
    `    val WarningFgDark = ${hexToKotlinColor(SEMANTIC_STATUS.dark.warning.fg)}`,
    `    val DangerSoftLight = ${hexToKotlinColor(SEMANTIC_STATUS.light.danger.soft)}`,
    `    val DangerSoftDark = ${hexToKotlinColor(SEMANTIC_STATUS.dark.danger.soft)}`,
    `    val ScrimLight = ${hexToKotlinColor(SEMANTIC_STATUS.light.scrim.argb)}`,
    `    val ScrimDark = ${hexToKotlinColor(SEMANTIC_STATUS.dark.scrim.argb)}`,
    '',
    '    fun palette(scheme: String, dark: Boolean): GeneratedXopcPalette = when (scheme) {',
  ];

  for (const scheme of COLOR_SCHEMES) {
    const branch = scheme === 'default' ? 'else' : `"${scheme}"`;
    if (scheme === 'default') continue;
    lines.push(`        ${branch} -> if (dark) ${scheme}Dark else ${scheme}Light`);
  }
  lines.push('        else -> if (dark) defaultDark else defaultLight');
  lines.push('    }');
  lines.push('');

  for (const scheme of COLOR_SCHEMES) {
    for (const mode of THEME_MODES) {
      const p = THEME_PALETTES[scheme][mode];
      const s = SEMANTIC_STATUS[mode];
      const varName = `${scheme}${mode === 'dark' ? 'Dark' : 'Light'}`;
      lines.push(`    private val ${varName} = GeneratedXopcPalette(`);
      lines.push(`        surface = ${hexToKotlinColor(p.surface.canvas)},`);
      lines.push(`        panel = ${hexToKotlinColor(p.surface.panel)},`);
      lines.push(`        grouped = ${hexToKotlinColor(p.surface.grouped)},`);
      lines.push(`        input = ${hexToKotlinColor(p.surface.inset)},`);
      lines.push(`        active = ${hexToKotlinColor(p.surface.active)},`);
      lines.push(`        border = ${hexToKotlinColor(p.edge.default)},`);
      lines.push(`        foreground = ${hexToKotlinColor(p.text.fg)},`);
      lines.push(`        secondary = ${hexToKotlinColor(p.text.muted)},`);
      lines.push(`        tertiary = ${hexToKotlinColor(p.text.subtle)},`);
      lines.push(`        accent = ${hexToKotlinColor(p.accent.solid)},`);
      lines.push(`        accentFg = ${hexToKotlinColor(p.accent.fg)},`);
      lines.push(`        accentSoft = ${hexToKotlinColor(p.accent.soft)},`);
      lines.push(`        onAccent = ${hexToKotlinColor(p.accent.on)},`);
      lines.push(`        danger = ${hexToKotlinColor(s.danger.fg)},`);
      lines.push(`        chatUser = ${hexToKotlinColor(p.chat.userBubble)},`);
      lines.push(`        chatAssistant = ${hexToKotlinColor(p.chat.assistantBubble)},`);
      lines.push(`        chatCard = ${hexToKotlinColor(p.chat.card)},`);
      lines.push(`        chatReaction = ${hexToKotlinColor(p.chat.reactionFill)},`);
      lines.push('    )');
      lines.push('');
    }
  }

  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

function renderHarmonyColorJson(): string {
  const entries: Array<{ name: string; value: string }> = [];
  const push = (name: string, value: string) => entries.push({ name, value });

  // Base fallback entries aligned to default light theme.
  const defLight = THEME_PALETTES.default.light;
  push('surface', defLight.surface.canvas);
  push('panel', defLight.surface.panel);
  push('foreground', defLight.text.fg);
  push('secondary', defLight.text.muted);
  push('tertiary', defLight.text.subtle);
  push('accent', defLight.accent.solid);
  push('danger', SEMANTIC_STATUS.light.danger.fg);
  push('grouped', defLight.surface.grouped);
  push('input', defLight.surface.inset);
  push('border_subtle', defLight.edge.subtle);
  push('accent_soft', defLight.accent.soft);

  for (const scheme of COLOR_SCHEMES) {
    for (const mode of THEME_MODES) {
      const p = THEME_PALETTES[scheme][mode];
      const s = SEMANTIC_STATUS[mode];
      push(`theme_${scheme}_surface_${mode}`, p.surface.canvas);
      push(`theme_${scheme}_panel_${mode}`, p.surface.panel);
      push(`theme_${scheme}_foreground_${mode}`, p.text.fg);
      push(`theme_${scheme}_secondary_${mode}`, p.text.muted);
      push(`theme_${scheme}_tertiary_${mode}`, p.text.subtle);
      push(`theme_${scheme}_accent_${mode}`, p.accent.solid);
      push(`theme_${scheme}_accent_fg_${mode}`, p.accent.fg);
      push(`theme_${scheme}_on_accent_${mode}`, p.accent.on);
      push(`theme_${scheme}_danger_${mode}`, s.danger.fg);
      push(`theme_${scheme}_grouped_${mode}`, p.surface.grouped);
      push(`theme_${scheme}_input_${mode}`, p.surface.inset);
      push(`theme_${scheme}_border_${mode}`, p.edge.default);
      push(`theme_${scheme}_accent_soft_${mode}`, p.accent.soft);
      push(`theme_${scheme}_active_${mode}`, p.surface.active);
    }
  }

  push('theme_attention_fill_light', SEMANTIC_STATUS.light.warning.soft);
  push('theme_attention_foreground_light', SEMANTIC_STATUS.light.warning.fg);
  push('theme_attention_fill_dark', SEMANTIC_STATUS.dark.warning.soft);
  push('theme_attention_foreground_dark', SEMANTIC_STATUS.dark.warning.fg);
  push('theme_success_light', SEMANTIC_STATUS.light.success.fg);
  push('theme_success_dark', SEMANTIC_STATUS.dark.success.fg);
  push('theme_success_soft_light', SEMANTIC_STATUS.light.success.soft);
  push('theme_success_soft_dark', SEMANTIC_STATUS.dark.success.soft);

  for (const scheme of COLOR_SCHEMES) {
    for (const mode of THEME_MODES) {
      const p = THEME_PALETTES[scheme][mode];
      push(`chat_${scheme}_card_${mode}`, p.chat.card);
      push(`chat_${scheme}_bubble_${mode}`, p.chat.userBubble);
      push(`chat_${scheme}_assistant_${mode}`, p.chat.assistantBubble);
      push(`chat_${scheme}_reaction_${mode}`, p.chat.reactionFill);
      push(`chat_${scheme}_action_${mode}`, p.accent.fg);
    }
  }

  push('theme_on_accent_ink', THEME_PALETTES.default.dark.accent.on);
  push('theme_scrim_light', SEMANTIC_STATUS.light.scrim.argb);
  push('theme_scrim_dark', SEMANTIC_STATUS.dark.scrim.argb);
  push('theme_browser_preview_background', '#0B0D10');
  push('theme_warning_fill_light', SEMANTIC_STATUS.light.warning.soft);
  push('theme_warning_foreground_light', SEMANTIC_STATUS.light.warning.fg);
  push('theme_warning_fill_dark', SEMANTIC_STATUS.dark.warning.soft);
  push('theme_warning_foreground_dark', SEMANTIC_STATUS.dark.warning.fg);
  push('theme_danger_soft_light', SEMANTIC_STATUS.light.danger.soft);
  push('theme_danger_soft_dark', SEMANTIC_STATUS.dark.danger.soft);
  push('theme_shadow_light', '#1A101828');
  push('theme_shadow_dark', '#33000000');

  return `${JSON.stringify({ color: entries }, null, 2)}\n`;
}

function renderHarmonyTokensEts(): string {
  return `${BANNER_SLASH}
export const XOPC_GENERATED_RADIUS_XS = ${MOBILE_BASE_RADII.xs};
export const XOPC_GENERATED_RADIUS_SM = ${MOBILE_BASE_RADII.sm};
export const XOPC_GENERATED_RADIUS_MD = ${MOBILE_BASE_RADII.md};
export const XOPC_GENERATED_RADIUS_LG = ${MOBILE_BASE_RADII.lg};
export const XOPC_GENERATED_RADIUS_COMPOSER = ${MOBILE_BASE_RADII.composer};
export const XOPC_GENERATED_RADIUS_PILL = ${MOBILE_BASE_RADII.pill};

export function xopcGeneratedCornerScale(scheme: string): number {
  if (scheme === 'emerald') {
    return ${THEME_CORNER_SCALE.emerald};
  }
  if (scheme === 'clay') {
    return ${THEME_CORNER_SCALE.clay};
  }
  return 1.0;
}

export function xopcGeneratedSurfaceHex(scheme: string, dark: boolean): string {
  if (scheme === 'porcelain') {
    return dark ? '${THEME_PALETTES.porcelain.dark.surface.canvas}' : '${THEME_PALETTES.porcelain.light.surface.canvas}';
  }
  if (scheme === 'emerald') {
    return dark ? '${THEME_PALETTES.emerald.dark.surface.canvas}' : '${THEME_PALETTES.emerald.light.surface.canvas}';
  }
  if (scheme === 'clay') {
    return dark ? '${THEME_PALETTES.clay.dark.surface.canvas}' : '${THEME_PALETTES.clay.light.surface.canvas}';
  }
  return dark ? '${THEME_PALETTES.default.dark.surface.canvas}' : '${THEME_PALETTES.default.light.surface.canvas}';
}
`;
}

function renderTuiJson(mode: ThemeMode): string {
  const p = THEME_PALETTES.default[mode];
  const s = SEMANTIC_STATUS[mode];
  const isDark = mode === 'dark';

  const palette = {
    text: p.text.fg.toLowerCase(),
    dim: p.text.muted.toLowerCase(),
    accent: p.accent.solid.toLowerCase(),
    accentSoft: p.accent.fg.toLowerCase(),
    border: p.edge.default.toLowerCase(),
    userBg: (isDark ? p.chat.userBubble : p.surface.panel).toLowerCase(),
    userText: p.text.fg.toLowerCase(),
    systemText: p.text.subtle.toLowerCase(),
    toolPendingBg: (isDark ? p.surface.inset : p.accent.soft).toLowerCase(),
    toolSuccessBg: s.success.soft.toLowerCase(),
    toolErrorBg: s.danger.soft.toLowerCase(),
    toolTitle: p.accent.fg.toLowerCase(),
    toolOutput: p.text.muted.toLowerCase(),
    quote: p.accent.fg.toLowerCase(),
    quoteBorder: p.edge.default.toLowerCase(),
    code: (isDark ? p.text.fg : s.warning.fg).toLowerCase(),
    codeBlock: (isDark ? p.surface.panel : p.surface.panel).toLowerCase(),
    codeBorder: p.edge.default.toLowerCase(),
    link: p.accent.fg.toLowerCase(),
    error: s.danger.fg.toLowerCase(),
    success: s.success.fg.toLowerCase(),
    bashMode: s.success.fg.toLowerCase(),
    bashExclude: p.text.subtle.toLowerCase(),
    thinkingOff: p.edge.default.toLowerCase(),
    thinkingMinimal: p.text.subtle.toLowerCase(),
    thinkingLow: isDark ? '#5f87af' : '#547da7',
    thinkingMedium: p.accent.fg.toLowerCase(),
    thinkingHigh: p.brand.loopIndigo.toLowerCase(),
    thinkingXhigh: isDark ? '#d183e8' : '#7c3aed',
    thinkingAdaptive: p.accent.solid.toLowerCase(),
  };

  return `${JSON.stringify({ name: mode, palette }, null, 2)}\n`;
}

function renderChartPalettesTs(): string {
  const palettes: Record<
    string,
    Record<
      ThemeMode,
      { foreground: string; muted: string; border: string; background: string; accent: string }
    >
  > = {};

  for (const scheme of COLOR_SCHEMES) {
    palettes[scheme] = {
      light: {
        foreground: THEME_PALETTES[scheme].light.text.fg,
        muted: THEME_PALETTES[scheme].light.text.muted,
        border: THEME_PALETTES[scheme].light.edge.default,
        background: THEME_PALETTES[scheme].light.surface.panel,
        accent: THEME_PALETTES[scheme].light.accent.solid,
      },
      dark: {
        foreground: THEME_PALETTES[scheme].dark.text.fg,
        muted: THEME_PALETTES[scheme].dark.text.muted,
        border: THEME_PALETTES[scheme].dark.edge.default,
        background: THEME_PALETTES[scheme].dark.surface.panel,
        accent: THEME_PALETTES[scheme].dark.accent.solid,
      },
    };
  }

  return `${BANNER_SLASH}
export type ChartColorScheme = 'default' | 'porcelain' | 'emerald' | 'clay';

export interface GeneratedChartColors {
  foreground: string;
  muted: string;
  border: string;
  background: string;
  accent: string;
}

export const GENERATED_CHART_EXTRA_SERIES = ${JSON.stringify(CHART_EXTRA_SERIES_COLORS)} as const;

export const GENERATED_CHART_PALETTES: Record<
  ChartColorScheme,
  { light: GeneratedChartColors; dark: GeneratedChartColors }
> = ${JSON.stringify(palettes, null, 2)};

export function resolveGeneratedChartColors(scheme: string | undefined, dark: boolean): GeneratedChartColors {
  const normalized: ChartColorScheme =
    scheme === 'porcelain' || scheme === 'emerald' || scheme === 'clay' ? scheme : 'default';
  return GENERATED_CHART_PALETTES[normalized][dark ? 'dark' : 'light'];
}
`;
}

function renderStandaloneHtmlTokensTs(): string {
  const light = THEME_PALETTES.default.light;
  const dark = THEME_PALETTES.default.dark;
  const ls = SEMANTIC_STATUS.light;
  const ds = SEMANTIC_STATUS.dark;
  const r = getDesktopRadii('default');

  return `${BANNER_SLASH}
export const STANDALONE_FONT_SANS = ${JSON.stringify(SYSTEM_FONT_SANS)};
export const STANDALONE_FONT_MONO = ${JSON.stringify(SYSTEM_FONT_MONO)};

export const STANDALONE_TOKENS = {
  light: {
    canvas: '${light.surface.canvas}',
    rail: '${light.surface.rail}',
    panel: '${light.surface.panel}',
    grouped: '${light.surface.grouped}',
    inset: '${light.surface.inset}',
    hover: '${light.surface.hover}',
    fg: '${light.text.fg}',
    muted: '${light.text.muted}',
    subtle: '${light.text.subtle}',
    edge: '${light.edge.default}',
    edgeSubtle: '${light.edge.subtle}',
    accent: '${light.accent.solid}',
    accentHover: '${light.accent.hover}',
    accentSoft: '${light.accent.soft}',
    accentFg: '${light.accent.fg}',
    onAccent: '${light.accent.on}',
    successFg: '${ls.success.fg}',
    successSolid: '${ls.success.solid}',
    successSoft: '${ls.success.soft}',
    warningFg: '${ls.warning.fg}',
    warningSoft: '${ls.warning.soft}',
    dangerFg: '${ls.danger.fg}',
    dangerSolid: '${ls.danger.solid}',
    dangerSoft: '${ls.danger.soft}',
    shadowSurface: ${JSON.stringify(DESKTOP_SHADOWS.light.surface)},
    shadowElevated: ${JSON.stringify(DESKTOP_SHADOWS.light.elevated)},
  },
  dark: {
    canvas: '${dark.surface.canvas}',
    rail: '${dark.surface.rail}',
    panel: '${dark.surface.panel}',
    grouped: '${dark.surface.grouped}',
    inset: '${dark.surface.inset}',
    hover: '${dark.surface.hover}',
    fg: '${dark.text.fg}',
    muted: '${dark.text.muted}',
    subtle: '${dark.text.subtle}',
    edge: '${dark.edge.default}',
    edgeSubtle: '${dark.edge.subtle}',
    accent: '${dark.accent.solid}',
    accentHover: '${dark.accent.hover}',
    accentSoft: '${dark.accent.soft}',
    accentFg: '${dark.accent.fg}',
    onAccent: '${dark.accent.on}',
    successFg: '${ds.success.fg}',
    successSolid: '${ds.success.solid}',
    successSoft: '${ds.success.soft}',
    warningFg: '${ds.warning.fg}',
    warningSoft: '${ds.warning.soft}',
    dangerFg: '${ds.danger.fg}',
    dangerSolid: '${ds.danger.solid}',
    dangerSoft: '${ds.danger.soft}',
    shadowSurface: ${JSON.stringify(DESKTOP_SHADOWS.dark.surface)},
    shadowElevated: ${JSON.stringify(DESKTOP_SHADOWS.dark.elevated)},
  },
  radii: {
    sm: '${r.xs}px',
    md: '${r.sm}px',
    lg: '${r.md}px',
    xl: '${r.lg}px',
    xxl: '${r.xl}px',
    pill: '999px',
  },
} as const;

export function renderStandaloneBaseCssVars(): string {
  const l = STANDALONE_TOKENS.light;
  const d = STANDALONE_TOKENS.dark;
  const rad = STANDALONE_TOKENS.radii;
  return \`
:root {
  color-scheme: light dark;
  --font-sans: \${STANDALONE_FONT_SANS};
  --font-mono: \${STANDALONE_FONT_MONO};
  --canvas: \${l.canvas};
  --panel: \${l.panel};
  --grouped: \${l.grouped};
  --inset: \${l.inset};
  --hover: \${l.hover};
  --text: \${l.fg};
  --muted: \${l.muted};
  --subtle: \${l.subtle};
  --edge: \${l.edge};
  --edge-subtle: \${l.edgeSubtle};
  --accent: \${l.accent};
  --accent-hover: \${l.accentHover};
  --accent-soft: \${l.accentSoft};
  --accent-fg: \${l.accentFg};
  --on-accent: \${l.onAccent};
  --success-fg: \${l.successFg};
  --success-soft: \${l.successSoft};
  --warning-fg: \${l.warningFg};
  --warning-soft: \${l.warningSoft};
  --danger-fg: \${l.dangerFg};
  --danger-solid: \${l.dangerSolid};
  --danger-soft: \${l.dangerSoft};
  --shadow-surface: \${l.shadowSurface};
  --shadow-elevated: \${l.shadowElevated};
  --radius-sm: \${rad.sm};
  --radius-md: \${rad.md};
  --radius-lg: \${rad.lg};
  --radius-xl: \${rad.xl};
  --radius-2xl: \${rad.xxl};
  --radius-pill: \${rad.pill};
}
@media (prefers-color-scheme: dark) {
  :root {
    --canvas: \${d.canvas};
    --panel: \${d.panel};
    --grouped: \${d.grouped};
    --inset: \${d.inset};
    --hover: \${d.hover};
    --text: \${d.fg};
    --muted: \${d.muted};
    --subtle: \${d.subtle};
    --edge: \${d.edge};
    --edge-subtle: \${d.edgeSubtle};
    --accent: \${d.accent};
    --accent-hover: \${d.accentHover};
    --accent-soft: \${d.accentSoft};
    --accent-fg: \${d.accentFg};
    --on-accent: \${d.onAccent};
    --success-fg: \${d.successFg};
    --success-soft: \${d.successSoft};
    --warning-fg: \${d.warningFg};
    --warning-soft: \${d.warningSoft};
    --danger-fg: \${d.dangerFg};
    --danger-solid: \${d.dangerSolid};
    --danger-soft: \${d.dangerSoft};
    --shadow-surface: \${d.shadowSurface};
    --shadow-elevated: \${d.shadowElevated};
  }
}\`.trim();
}
`;
}

interface GeneratedArtifact {
  target: string;
  relPath: string;
  content: string;
}

const artifacts: GeneratedArtifact[] = [
  { target: 'web', relPath: 'web/src/styles/tokens.generated.css', content: renderWebTokensCss() },
  {
    target: 'browser-ext',
    relPath: 'packages/browser-ext/src/sidepanel/tokens.generated.css',
    content: renderBrowserExtTokensCss(),
  },
  {
    target: 'electron',
    relPath: 'electron/generated/shell-tokens.ts',
    content: renderElectronShellTokens(),
  },
  {
    target: 'ios',
    relPath: 'apps/mobile-ios/Shared/GeneratedTokens.swift',
    content: renderIosTokensSwift(),
  },
  {
    target: 'android',
    relPath: 'apps/mobile-android/app/src/main/java/ai/xopc/mobile/theme/GeneratedTokens.kt',
    content: renderAndroidTokensKt(),
  },
  {
    target: 'harmony',
    relPath: 'apps/mobile-harmony/entry/src/main/resources/base/element/color.json',
    content: renderHarmonyColorJson(),
  },
  {
    target: 'harmony',
    relPath: 'apps/mobile-harmony/entry/src/main/ets/common/generatedTokens.ets',
    content: renderHarmonyTokensEts(),
  },
  { target: 'tui', relPath: 'src/tui/theme/light.json', content: renderTuiJson('light') },
  { target: 'tui', relPath: 'src/tui/theme/dark.json', content: renderTuiJson('dark') },
  {
    target: 'charts',
    relPath: 'packages/chart-spec/src/generated-palettes.ts',
    content: renderChartPalettesTs(),
  },
  {
    target: 'standalone-html',
    relPath: 'src/generated/standalone-html-tokens.ts',
    content: renderStandaloneHtmlTokensTs(),
  },
];

const selected = artifacts.filter((item) => target === 'all' || item.target === target);
const drifted: string[] = [];

for (const item of selected) {
  const fullPath = join(root, item.relPath);
  const existing = existsSync(fullPath) ? readFileSync(fullPath, 'utf8') : null;
  if (checkMode) {
    if (existing !== item.content) {
      drifted.push(item.relPath);
    }
  } else {
    mkdirSync(dirname(fullPath), { recursive: true });
    if (existing !== item.content) {
      writeFileSync(fullPath, item.content, 'utf8');
      console.log(`wrote ${item.relPath}`);
    } else {
      console.log(`up-to-date ${item.relPath}`);
    }
  }
}

if (checkMode) {
  if (drifted.length > 0) {
    console.error(
      `Design token outputs are out of date (${drifted.length}):\n` +
        drifted.map((path) => `  - ${path}`).join('\n') +
        '\nRun `pnpm run generate:tokens` to regenerate.',
    );
    process.exit(1);
  }
  console.log(`All ${selected.length} generated design token files are up to date.`);
}
