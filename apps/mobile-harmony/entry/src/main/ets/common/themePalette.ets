import { CustomColors, CustomTheme, RectShape } from '@kit.ArkUI';
import { xopcGeneratedCornerScale, xopcGeneratedSurfaceHex } from './generatedTokens';

export type XopcColorScheme = 'default' | 'porcelain' | 'emerald' | 'clay';

export const XOPC_COLOR_SCHEMES: XopcColorScheme[] = ['default', 'porcelain', 'emerald', 'clay'];

class XopcThemeTokens {
  surface: Resource;
  panel: Resource;
  foreground: Resource;
  secondary: Resource;
  tertiary: Resource;
  accent: Resource;
  danger: Resource;
  grouped: Resource;
  input: Resource;
  border: Resource;
  accentSoft: Resource;
  active: Resource;

  constructor(surface: Resource, panel: Resource, foreground: Resource,
    secondary: Resource, tertiary: Resource, accent: Resource, danger: Resource,
    grouped: Resource, input: Resource, border: Resource, accentSoft: Resource, active: Resource) {
    this.surface = surface;
    this.panel = panel;
    this.foreground = foreground;
    this.secondary = secondary;
    this.tertiary = tertiary;
    this.accent = accent;
    this.danger = danger;
    this.grouped = grouped;
    this.input = input;
    this.border = border;
    this.accentSoft = accentSoft;
    this.active = active;
  }
}

export interface XopcChatThemeColors {
  canvas: Resource;
  card: Resource;
  bubble: Resource;
  action: Resource;
  onAction: Resource;
  secondary: Resource;
}

@ObservedV2
export class XopcThemeColors {
  @Trace light: boolean = true;
  @Trace scheme: XopcColorScheme = 'default';
  @Trace surface: Resource;
  @Trace panel: Resource;
  @Trace foreground: Resource;
  @Trace secondary: Resource;
  @Trace tertiary: Resource;
  @Trace accent: Resource;
  @Trace danger: Resource;
  @Trace grouped: Resource;
  @Trace input: Resource;
  @Trace border: Resource;
  @Trace accentSoft: Resource;
  @Trace active: Resource;
  @Trace chat: XopcChatThemeColors;

  get assistantBubble(): Resource {
    return this.light ? this.panel : this.input;
  }

  get reactionFill(): Resource {
    if (this.scheme === 'porcelain') {
      return this.light ? $r('app.color.chat_porcelain_reaction_light') : $r('app.color.chat_porcelain_reaction_dark');
    }
    if (this.scheme === 'emerald') {
      return this.light ? $r('app.color.chat_emerald_reaction_light') : $r('app.color.chat_emerald_reaction_dark');
    }
    if (this.scheme === 'clay') {
      return this.light ? $r('app.color.chat_clay_reaction_light') : $r('app.color.chat_clay_reaction_dark');
    }
    return this.light ? $r('app.color.chat_default_reaction_light') : $r('app.color.chat_default_reaction_dark');
  }

  // Uniform cross-platform corner scale (default/porcelain 1.0, emerald 0.8, clay 1.2).
  corner(base: number): number {
    return Math.round(base * xopcGeneratedCornerScale(this.scheme));
  }

  get hoverOverlay(): string {
    return xopcHoverOverlay(!this.light);
  }

  cornerClip(base: number): RectShape {
    return xopcRoundedClip(this.corner(base));
  }

  get onAccent(): Resource {
    if (this.scheme === 'porcelain') {
      return this.light ? $r('app.color.theme_porcelain_on_accent_light') : $r('app.color.theme_porcelain_on_accent_dark');
    }
    if (this.scheme === 'emerald') {
      return this.light ? $r('app.color.theme_emerald_on_accent_light') : $r('app.color.theme_emerald_on_accent_dark');
    }
    if (this.scheme === 'clay') {
      return this.light ? $r('app.color.theme_clay_on_accent_light') : $r('app.color.theme_clay_on_accent_dark');
    }
    return this.light ? $r('app.color.theme_default_on_accent_light') : $r('app.color.theme_default_on_accent_dark');
  }

  get attentionFill(): Resource {
    return this.light ? $r('app.color.theme_attention_fill_light') : $r('app.color.theme_attention_fill_dark');
  }

  get attentionForeground(): Resource {
    return this.light ? $r('app.color.theme_attention_foreground_light') : $r('app.color.theme_attention_foreground_dark');
  }

  get success(): Resource {
    return this.light ? $r('app.color.theme_success_light') : $r('app.color.theme_success_dark');
  }

  get successSoft(): Resource {
    return this.light ? $r('app.color.theme_success_soft_light') : $r('app.color.theme_success_soft_dark');
  }

  get scrim(): Resource {
    return this.light ? $r('app.color.theme_scrim_light') : $r('app.color.theme_scrim_dark');
  }

  get browserPreviewBackground(): Resource {
    return $r('app.color.theme_browser_preview_background');
  }

  get warningFill(): Resource {
    return this.light ? $r('app.color.theme_warning_fill_light') : $r('app.color.theme_warning_fill_dark');
  }

  get warningForeground(): Resource {
    return this.light ? $r('app.color.theme_warning_foreground_light') : $r('app.color.theme_warning_foreground_dark');
  }

  get dangerSoft(): Resource {
    return this.light ? $r('app.color.theme_danger_soft_light') : $r('app.color.theme_danger_soft_dark');
  }

  get cardShadow(): Resource {
    return this.light ? $r('app.color.theme_shadow_light') : $r('app.color.theme_shadow_dark');
  }

  /** Semantic two-tone highlight background matching WCAG AA light/dark contrast. */
  highlightBg(tone: string): ResourceColor {
    if (tone === 'mint') return this.successSoft;
    if (tone === 'blue') return this.accentSoft;
    if (tone === 'coral') return this.dangerSoft;
    if (tone === 'purple') return this.light ? '#F1EAFF' : '#2C2340';
    return this.warningFill;
  }

  /** Semantic two-tone highlight text color paired with highlightBg. */
  highlightFg(tone: string): ResourceColor {
    if (tone === 'mint') return this.success;
    if (tone === 'blue') return this.accent;
    if (tone === 'coral') return this.danger;
    if (tone === 'purple') return this.light ? '#5B3FA3' : '#CBB4FF';
    return this.warningForeground;
  }

  constructor(tokens: XopcThemeTokens) {
    this.surface = tokens.surface;
    this.panel = tokens.panel;
    this.foreground = tokens.foreground;
    this.secondary = tokens.secondary;
    this.tertiary = tokens.tertiary;
    this.accent = tokens.accent;
    this.danger = tokens.danger;
    this.grouped = tokens.grouped;
    this.input = tokens.input;
    this.border = tokens.border;
    this.accentSoft = tokens.accentSoft;
    this.active = tokens.active;
    this.chat = xopcChatThemeColors('default', false, tokens.surface, tokens.secondary);
  }

  apply(scheme: XopcColorScheme, dark: boolean): void {
    const tokens = xopcThemeTokens(scheme, dark);
    this.scheme = scheme;
    this.light = !dark;
    this.surface = tokens.surface;
    this.panel = tokens.panel;
    this.foreground = tokens.foreground;
    this.secondary = tokens.secondary;
    this.tertiary = tokens.tertiary;
    this.accent = tokens.accent;
    this.danger = tokens.danger;
    this.grouped = tokens.grouped;
    this.input = tokens.input;
    this.border = tokens.border;
    this.accentSoft = tokens.accentSoft;
    this.active = tokens.active;
    this.chat = xopcChatThemeColors(scheme, dark, tokens.surface, tokens.secondary);
  }
}

export class XopcThemePreview {
  canvas: Resource;
  panel: Resource;
  accent: Resource;
  foreground: Resource;
  muted: Resource;

  constructor(canvas: Resource, panel: Resource, accent: Resource,
    foreground: Resource, muted: Resource) {
    this.canvas = canvas;
    this.panel = panel;
    this.accent = accent;
    this.foreground = foreground;
    this.muted = muted;
  }
}

export function normalizeXopcColorScheme(value: string | undefined): XopcColorScheme {
  return XOPC_COLOR_SCHEMES.includes(value as XopcColorScheme) ? value as XopcColorScheme : 'default';
}

export function xopcSurfaceBackgroundHex(scheme: XopcColorScheme, dark: boolean): string {
  return xopcGeneratedSurfaceHex(scheme, dark);
}

function xopcThemeTokens(scheme: XopcColorScheme, dark: boolean): XopcThemeTokens {
  if (scheme === 'default' && !dark) return new XopcThemeTokens(
    $r('app.color.theme_default_surface_light'),
    $r('app.color.theme_default_panel_light'),
    $r('app.color.theme_default_foreground_light'),
    $r('app.color.theme_default_secondary_light'),
    $r('app.color.theme_default_tertiary_light'),
    $r('app.color.theme_default_accent_light'),
    $r('app.color.theme_default_danger_light'),
    $r('app.color.theme_default_grouped_light'),
    $r('app.color.theme_default_input_light'),
    $r('app.color.theme_default_border_light'),
    $r('app.color.theme_default_accent_soft_light'),
    $r('app.color.theme_default_active_light')
  );
  if (scheme === 'default' && dark === true) return new XopcThemeTokens(
    $r('app.color.theme_default_surface_dark'),
    $r('app.color.theme_default_panel_dark'),
    $r('app.color.theme_default_foreground_dark'),
    $r('app.color.theme_default_secondary_dark'),
    $r('app.color.theme_default_tertiary_dark'),
    $r('app.color.theme_default_accent_dark'),
    $r('app.color.theme_default_danger_dark'),
    $r('app.color.theme_default_grouped_dark'),
    $r('app.color.theme_default_input_dark'),
    $r('app.color.theme_default_border_dark'),
    $r('app.color.theme_default_accent_soft_dark'),
    $r('app.color.theme_default_active_dark')
  );
  if (scheme === 'porcelain' && dark === false) return new XopcThemeTokens(
    $r('app.color.theme_porcelain_surface_light'),
    $r('app.color.theme_porcelain_panel_light'),
    $r('app.color.theme_porcelain_foreground_light'),
    $r('app.color.theme_porcelain_secondary_light'),
    $r('app.color.theme_porcelain_tertiary_light'),
    $r('app.color.theme_porcelain_accent_light'),
    $r('app.color.theme_porcelain_danger_light'),
    $r('app.color.theme_porcelain_grouped_light'),
    $r('app.color.theme_porcelain_input_light'),
    $r('app.color.theme_porcelain_border_light'),
    $r('app.color.theme_porcelain_accent_soft_light'),
    $r('app.color.theme_porcelain_active_light')
  );
  if (scheme === 'porcelain' && dark === true) return new XopcThemeTokens(
    $r('app.color.theme_porcelain_surface_dark'),
    $r('app.color.theme_porcelain_panel_dark'),
    $r('app.color.theme_porcelain_foreground_dark'),
    $r('app.color.theme_porcelain_secondary_dark'),
    $r('app.color.theme_porcelain_tertiary_dark'),
    $r('app.color.theme_porcelain_accent_dark'),
    $r('app.color.theme_porcelain_danger_dark'),
    $r('app.color.theme_porcelain_grouped_dark'),
    $r('app.color.theme_porcelain_input_dark'),
    $r('app.color.theme_porcelain_border_dark'),
    $r('app.color.theme_porcelain_accent_soft_dark'),
    $r('app.color.theme_porcelain_active_dark')
  );
  if (scheme === 'emerald' && dark === false) return new XopcThemeTokens(
    $r('app.color.theme_emerald_surface_light'),
    $r('app.color.theme_emerald_panel_light'),
    $r('app.color.theme_emerald_foreground_light'),
    $r('app.color.theme_emerald_secondary_light'),
    $r('app.color.theme_emerald_tertiary_light'),
    $r('app.color.theme_emerald_accent_light'),
    $r('app.color.theme_emerald_danger_light'),
    $r('app.color.theme_emerald_grouped_light'),
    $r('app.color.theme_emerald_input_light'),
    $r('app.color.theme_emerald_border_light'),
    $r('app.color.theme_emerald_accent_soft_light'),
    $r('app.color.theme_emerald_active_light')
  );
  if (scheme === 'emerald' && dark === true) return new XopcThemeTokens(
    $r('app.color.theme_emerald_surface_dark'),
    $r('app.color.theme_emerald_panel_dark'),
    $r('app.color.theme_emerald_foreground_dark'),
    $r('app.color.theme_emerald_secondary_dark'),
    $r('app.color.theme_emerald_tertiary_dark'),
    $r('app.color.theme_emerald_accent_dark'),
    $r('app.color.theme_emerald_danger_dark'),
    $r('app.color.theme_emerald_grouped_dark'),
    $r('app.color.theme_emerald_input_dark'),
    $r('app.color.theme_emerald_border_dark'),
    $r('app.color.theme_emerald_accent_soft_dark'),
    $r('app.color.theme_emerald_active_dark')
  );
  if (scheme === 'clay' && dark === false) return new XopcThemeTokens(
    $r('app.color.theme_clay_surface_light'),
    $r('app.color.theme_clay_panel_light'),
    $r('app.color.theme_clay_foreground_light'),
    $r('app.color.theme_clay_secondary_light'),
    $r('app.color.theme_clay_tertiary_light'),
    $r('app.color.theme_clay_accent_light'),
    $r('app.color.theme_clay_danger_light'),
    $r('app.color.theme_clay_grouped_light'),
    $r('app.color.theme_clay_input_light'),
    $r('app.color.theme_clay_border_light'),
    $r('app.color.theme_clay_accent_soft_light'),
    $r('app.color.theme_clay_active_light')
  );
  if (scheme === 'clay' && dark === true) return new XopcThemeTokens(
    $r('app.color.theme_clay_surface_dark'),
    $r('app.color.theme_clay_panel_dark'),
    $r('app.color.theme_clay_foreground_dark'),
    $r('app.color.theme_clay_secondary_dark'),
    $r('app.color.theme_clay_tertiary_dark'),
    $r('app.color.theme_clay_accent_dark'),
    $r('app.color.theme_clay_danger_dark'),
    $r('app.color.theme_clay_grouped_dark'),
    $r('app.color.theme_clay_input_dark'),
    $r('app.color.theme_clay_border_dark'),
    $r('app.color.theme_clay_accent_soft_dark'),
    $r('app.color.theme_clay_active_dark')
  );
  return xopcThemeTokens('default', dark);
}

function xopcChatThemeColors(scheme: XopcColorScheme, dark: boolean, canvas: Resource,
  secondary: Resource): XopcChatThemeColors {
  switch (scheme) {
    case 'porcelain':
      return dark ? {
        canvas,
        card: $r('app.color.chat_porcelain_card_dark'),
        bubble: $r('app.color.chat_porcelain_bubble_dark'),
        action: $r('app.color.chat_porcelain_action_dark'),
        onAction: $r('app.color.theme_porcelain_on_accent_dark'),
        secondary,
      } : {
        canvas,
        card: $r('app.color.chat_porcelain_card_light'),
        bubble: $r('app.color.chat_porcelain_bubble_light'),
        action: $r('app.color.chat_porcelain_action_light'),
        onAction: $r('app.color.theme_porcelain_on_accent_light'),
        secondary,
      };
    case 'emerald':
      return dark ? {
        canvas,
        card: $r('app.color.chat_emerald_card_dark'),
        bubble: $r('app.color.chat_emerald_bubble_dark'),
        action: $r('app.color.chat_emerald_action_dark'),
        onAction: $r('app.color.theme_emerald_on_accent_dark'),
        secondary,
      } : {
        canvas,
        card: $r('app.color.chat_emerald_card_light'),
        bubble: $r('app.color.chat_emerald_bubble_light'),
        action: $r('app.color.chat_emerald_action_light'),
        onAction: $r('app.color.theme_emerald_on_accent_light'),
        secondary,
      };
    case 'clay':
      return dark ? {
        canvas,
        card: $r('app.color.chat_clay_card_dark'),
        bubble: $r('app.color.chat_clay_bubble_dark'),
        action: $r('app.color.chat_clay_action_dark'),
        onAction: $r('app.color.theme_clay_on_accent_dark'),
        secondary,
      } : {
        canvas,
        card: $r('app.color.chat_clay_card_light'),
        bubble: $r('app.color.chat_clay_bubble_light'),
        action: $r('app.color.chat_clay_action_light'),
        onAction: $r('app.color.theme_clay_on_accent_light'),
        secondary,
      };
    default:
      return dark ? {
        canvas,
        card: $r('app.color.chat_default_card_dark'),
        bubble: $r('app.color.chat_default_bubble_dark'),
        action: $r('app.color.chat_default_action_dark'),
        onAction: $r('app.color.theme_default_on_accent_dark'),
        secondary,
      } : {
        canvas,
        card: $r('app.color.chat_default_card_light'),
        bubble: $r('app.color.chat_default_bubble_light'),
        action: $r('app.color.chat_default_action_light'),
        onAction: $r('app.color.theme_default_on_accent_light'),
        secondary,
      };
  }
}

export const appThemeColors: XopcThemeColors = new XopcThemeColors(xopcThemeTokens('default', false));

export function xopcRoundedClip(radius: number): RectShape {
  return new RectShape({ width: '100%', height: '100%', radius });
}

function xopcHoverOverlay(dark: boolean): string {
  return dark ? '#14FFFFFF' : '#0A000000';
}

function xopcThemeColors(tokens: XopcThemeTokens, dark: boolean): CustomColors {
  return {
    brand: tokens.accent,
    alert: tokens.danger,
    confirm: tokens.accent,
    fontPrimary: tokens.foreground,
    fontSecondary: tokens.secondary,
    fontTertiary: tokens.tertiary,
    fontFourth: tokens.tertiary,
    fontEmphasize: tokens.accent,
    iconPrimary: tokens.foreground,
    iconSecondary: tokens.secondary,
    iconTertiary: tokens.tertiary,
    iconEmphasize: tokens.accent,
    backgroundPrimary: tokens.surface,
    backgroundSecondary: tokens.grouped,
    backgroundTertiary: tokens.panel,
    backgroundFourth: tokens.input,
    backgroundEmphasize: tokens.accent,
    compForegroundPrimary: tokens.foreground,
    compBackgroundPrimary: tokens.panel,
    compBackgroundPrimaryTran: tokens.panel,
    compBackgroundGray: tokens.grouped,
    compBackgroundSecondary: tokens.input,
    compBackgroundTertiary: tokens.grouped,
    compBackgroundEmphasize: tokens.accent,
    compEmphasizeSecondary: tokens.accentSoft,
    compEmphasizeTertiary: tokens.accentSoft,
    compDivider: tokens.border,
    interactiveHover: xopcHoverOverlay(dark),
    interactivePressed: tokens.grouped,
    interactiveActive: tokens.active,
    interactiveSelect: tokens.active,
  };
}

export function xopcCustomTheme(scheme: XopcColorScheme): CustomTheme {
  return {
    colors: xopcThemeColors(xopcThemeTokens(scheme, false), false),
    darkColors: xopcThemeColors(xopcThemeTokens(scheme, true), true),
  };
}

export function xopcThemePreview(scheme: XopcColorScheme, dark: boolean): XopcThemePreview {
  const tokens = xopcThemeTokens(scheme, dark);
  return new XopcThemePreview(tokens.surface, tokens.panel, tokens.accent, tokens.foreground, tokens.input);
}
