package ai.xopc.mobile.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.dp

@Composable
fun XopcTheme(
  darkTheme: Boolean = isSystemInDarkTheme(),
  scheme: String = "default",
  content: @Composable () -> Unit,
) {
  val preset = scheme.takeIf(AppearancePreference.schemes::contains) ?: "default"
  val palette = xopcPalette(preset, darkTheme)
  val onAccent = palette.onAccent
  val colors = if (darkTheme) darkColorScheme(
    primary = palette.accent, onPrimary = onAccent,
    primaryContainer = palette.accentSoft, onPrimaryContainer = palette.foreground,
    background = palette.surface, onBackground = palette.foreground,
    surface = palette.panel, onSurface = palette.foreground,
    surfaceContainer = palette.input, surfaceContainerLow = palette.grouped,
    surfaceContainerHigh = palette.active, surfaceContainerHighest = palette.active,
    outlineVariant = palette.border,
    secondary = palette.secondary, onSecondary = palette.panel,
    secondaryContainer = palette.input, onSecondaryContainer = palette.foreground,
    tertiary = palette.accent, onTertiary = onAccent,
    tertiaryContainer = palette.accentSoft, onTertiaryContainer = palette.foreground,
    error = palette.danger, onError = if (palette.danger.luminance() > 0.179f) Color.Black else Color.White,
    onSurfaceVariant = palette.secondary, outline = palette.secondary.copy(alpha = 0.45f),
  ) else lightColorScheme(
    primary = palette.accent, onPrimary = onAccent,
    primaryContainer = palette.accentSoft, onPrimaryContainer = palette.foreground,
    background = palette.surface, onBackground = palette.foreground,
    surface = palette.panel, onSurface = palette.foreground,
    surfaceContainer = palette.input, surfaceContainerLow = palette.grouped,
    surfaceContainerHigh = palette.active, surfaceContainerHighest = palette.active,
    outlineVariant = palette.border,
    secondary = palette.secondary, onSecondary = palette.panel,
    secondaryContainer = palette.input, onSecondaryContainer = palette.foreground,
    tertiary = palette.accent, onTertiary = onAccent,
    tertiaryContainer = palette.accentSoft, onTertiaryContainer = palette.foreground,
    error = palette.danger, onError = if (palette.danger.luminance() > 0.179f) Color.Black else Color.White,
    onSurfaceVariant = palette.secondary, outline = palette.secondary.copy(alpha = 0.45f),
  )
  val factor = GeneratedDesignTokens.cornerScale(preset)
  val shapes = Shapes(
    extraSmall = RoundedCornerShape(GeneratedDesignTokens.RadiusXs.dp * factor),
    small = RoundedCornerShape(GeneratedDesignTokens.RadiusSm.dp * factor),
    medium = RoundedCornerShape(GeneratedDesignTokens.RadiusMd.dp * factor),
    large = RoundedCornerShape(GeneratedDesignTokens.RadiusLg.dp * factor),
    extraLarge = RoundedCornerShape(GeneratedDesignTokens.RadiusComposer.dp * factor),
  )
  CompositionLocalProvider(
    LocalCornerScale provides factor,
    LocalChatColors provides chatColors(preset, darkTheme, palette),
    LocalAttentionColors provides attentionColors(darkTheme),
    LocalStatusColors provides statusColors(darkTheme, palette),
    LocalClarificationThemeColors provides clarificationThemeColors(preset, darkTheme, palette, colors),
    LocalNoteSemanticColors provides noteSemanticColors(darkTheme, palette, colors),
  ) {
    MaterialTheme(colorScheme = colors, typography = Typography, shapes = shapes, content = content)
  }
}


private val LocalCornerScale = staticCompositionLocalOf { 1f }

@Composable
internal fun themedCorners(radius: Int, scale: Float = 1f): RoundedCornerShape =
  RoundedCornerShape(radius.dp * LocalCornerScale.current * scale)

@Composable
internal fun themedCorners(top: Int, bottom: Int): RoundedCornerShape {
  val scale = LocalCornerScale.current
  val topRadius = top.dp * scale
  val bottomRadius = bottom.dp * scale
  return RoundedCornerShape(
    topStart = topRadius,
    topEnd = topRadius,
    bottomStart = bottomRadius,
    bottomEnd = bottomRadius,
  )
}

@Composable
internal fun themedGroupItemCorners(radius: Int, isFirst: Boolean, isLast: Boolean): RoundedCornerShape {
  val r = radius.dp * LocalCornerScale.current
  return RoundedCornerShape(
    topStart = if (isFirst) r else 0.dp,
    topEnd = if (isFirst) r else 0.dp,
    bottomStart = if (isLast) r else 0.dp,
    bottomEnd = if (isLast) r else 0.dp,
  )
}

internal const val CHAT_MESSAGE_WIDTH = 0.84f

internal data class ChatColors(
  val assistant: Color,
  val user: Color,
  val card: Color,
  val action: Color,
  val onAction: Color,
  val reaction: Color,
  val tertiary: Color,
)

internal val LocalChatColors = staticCompositionLocalOf { chatColors("default", false, xopcPalette("default", false)) }

internal data class AttentionColors(val fill: Color, val foreground: Color)

internal val LocalAttentionColors = staticCompositionLocalOf { attentionColors(false) }

private fun attentionColors(dark: Boolean): AttentionColors = if (dark) {
  AttentionColors(GeneratedDesignTokens.WarningFillDark, GeneratedDesignTokens.WarningFgDark)
} else {
  AttentionColors(GeneratedDesignTokens.WarningFillLight, GeneratedDesignTokens.WarningFgLight)
}

internal data class StatusColors(
  val success: Color,
  val successSoft: Color,
  val dangerSoft: Color,
  val scrim: Color,
)

internal val LocalStatusColors = staticCompositionLocalOf {
  statusColors(false, xopcPalette("default", false))
}

private fun statusColors(dark: Boolean, @Suppress("UNUSED_PARAMETER") palette: XopcPalette): StatusColors = if (dark) {
  StatusColors(
    success = GeneratedDesignTokens.SuccessDark,
    successSoft = GeneratedDesignTokens.SuccessSoftDark,
    dangerSoft = GeneratedDesignTokens.DangerSoftDark,
    scrim = GeneratedDesignTokens.ScrimDark,
  )
} else {
  StatusColors(
    success = GeneratedDesignTokens.SuccessLight,
    successSoft = GeneratedDesignTokens.SuccessSoftLight,
    dangerSoft = GeneratedDesignTokens.DangerSoftLight,
    scrim = GeneratedDesignTokens.ScrimLight,
  )
}

internal data class ClarificationThemeColors(
  val surface: Color,
  val grouped: Color,
  val divider: Color,
  val border: Color,
  val primaryText: Color,
  val secondaryText: Color,
  val tertiaryText: Color,
  val accent: Color,
  val onAccent: Color,
  val accentSoft: Color,
  val accentText: Color,
  val tonalFill: Color,
  val tonalText: Color,
  val inputFill: Color,
  val badgeAmberFill: Color,
  val badgeAmberTint: Color,
  val danger: Color,
)

internal val LocalClarificationThemeColors = staticCompositionLocalOf {
  val p = xopcPalette("default", false)
  clarificationThemeColors("default", false, p, lightColorScheme(primary = p.accent, error = p.danger))
}

private fun clarificationThemeColors(
  @Suppress("UNUSED_PARAMETER") scheme: String,
  dark: Boolean,
  palette: XopcPalette,
  colors: androidx.compose.material3.ColorScheme,
): ClarificationThemeColors {
  val attention = attentionColors(dark)
  return ClarificationThemeColors(
    surface = palette.panel,
    grouped = palette.grouped,
    divider = if (dark) Color(0x14FFFFFF) else Color(0x12000000),
    border = if (dark) Color(0x1AFFFFFF) else Color(0x14000000),
    primaryText = palette.foreground,
    secondaryText = palette.secondary,
    tertiaryText = palette.secondary.copy(alpha = 0.72f),
    accent = colors.primary,
    onAccent = colors.onPrimary,
    accentSoft = colors.primaryContainer,
    accentText = colors.primary,
    tonalFill = palette.input,
    tonalText = palette.foreground,
    inputFill = palette.surface,
    badgeAmberFill = attention.fill,
    badgeAmberTint = attention.foreground,
    danger = colors.error,
  )
}

// Unified chat surfaces and actions sourced directly from GeneratedDesignTokens.
private fun chatColors(
  @Suppress("UNUSED_PARAMETER") scheme: String,
  @Suppress("UNUSED_PARAMETER") dark: Boolean,
  palette: XopcPalette,
): ChatColors = ChatColors(
  assistant = palette.chatAssistant,
  user = palette.chatUser,
  card = palette.chatCard,
  action = palette.accentFg,
  onAction = palette.onAccent,
  reaction = palette.chatReaction,
  tertiary = palette.tertiary,
)

/** Two-tone semantic highlight and callout colors with WCAG AA light/dark contrast. */
internal data class NoteSemanticColors(
  val amberBg: Color,
  val amberFg: Color,
  val mintBg: Color,
  val mintFg: Color,
  val blueBg: Color,
  val blueFg: Color,
  val purpleBg: Color,
  val purpleFg: Color,
  val coralBg: Color,
  val coralFg: Color,
) {
  fun highlightBg(toneKey: String): Color = when (toneKey.lowercase()) {
    "mint" -> mintBg
    "blue" -> blueBg
    "purple" -> purpleBg
    "coral" -> coralBg
    else -> amberBg
  }

  fun highlightFg(toneKey: String): Color = when (toneKey.lowercase()) {
    "mint" -> mintFg
    "blue" -> blueFg
    "purple" -> purpleFg
    "coral" -> coralFg
    else -> amberFg
  }

  fun calloutFill(calloutKind: String): Color = when (calloutKind.uppercase()) {
    "TIP" -> mintBg
    "IMPORTANT" -> purpleBg
    "WARNING" -> amberBg
    "CAUTION" -> coralBg
    else -> blueBg
  }

  fun calloutAccent(calloutKind: String): Color = when (calloutKind.uppercase()) {
    "TIP" -> mintFg
    "IMPORTANT" -> purpleFg
    "WARNING" -> amberFg
    "CAUTION" -> coralFg
    else -> blueFg
  }
}

internal val LocalNoteSemanticColors = staticCompositionLocalOf {
  val p = xopcPalette("default", false)
  noteSemanticColors(
    dark = false,
    palette = p,
    colors = lightColorScheme(primary = p.accent, primaryContainer = p.accentSoft, error = p.danger),
  )
}

private fun noteSemanticColors(
  dark: Boolean,
  palette: XopcPalette,
  colors: androidx.compose.material3.ColorScheme,
): NoteSemanticColors {
  val attention = attentionColors(dark)
  val status = statusColors(dark, palette)
  return NoteSemanticColors(
    amberBg = attention.fill,
    amberFg = attention.foreground,
    mintBg = status.successSoft,
    mintFg = status.success,
    blueBg = colors.primaryContainer,
    blueFg = colors.primary,
    purpleBg = if (dark) Color(0xFF2C2340) else Color(0xFFF1EAFF),
    purpleFg = if (dark) Color(0xFFCBB4FF) else Color(0xFF5B3FA3),
    coralBg = status.dangerSoft,
    coralFg = colors.error,
  )
}
