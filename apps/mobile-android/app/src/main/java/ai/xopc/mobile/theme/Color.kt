package ai.xopc.mobile.theme

import androidx.compose.ui.graphics.Color

internal data class XopcPalette(
  val surface: Color,
  val panel: Color,
  val foreground: Color,
  val secondary: Color,
  val tertiary: Color,
  val accent: Color,
  val accentFg: Color,
  val onAccent: Color,
  val grouped: Color,
  val input: Color,
  val border: Color,
  val accentSoft: Color,
  val active: Color,
  val danger: Color,
  val chatUser: Color,
  val chatAssistant: Color,
  val chatCard: Color,
  val chatReaction: Color,
)

/** Delegates to packages/design-tokens generated palette so all clients stay 100% aligned. */
internal fun xopcPalette(scheme: String, dark: Boolean): XopcPalette {
  val preset = scheme.takeIf(AppearancePreference.schemes::contains) ?: "default"
  val gen = GeneratedDesignTokens.palette(preset, dark)
  return XopcPalette(
    surface = gen.surface,
    panel = gen.panel,
    foreground = gen.foreground,
    secondary = gen.secondary,
    tertiary = gen.tertiary,
    accent = gen.accent,
    accentFg = gen.accentFg,
    onAccent = gen.onAccent,
    grouped = gen.grouped,
    input = gen.input,
    border = gen.border,
    accentSoft = gen.accentSoft,
    active = gen.active,
    danger = gen.danger,
    chatUser = gen.chatUser,
    chatAssistant = gen.chatAssistant,
    chatCard = gen.chatCard,
    chatReaction = gen.chatReaction,
  )
}
