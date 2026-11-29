// GENERATED FILE — DO NOT EDIT. Run `pnpm run generate:tokens` from packages/design-tokens.
package ai.xopc.mobile.theme

import androidx.compose.ui.graphics.Color

data class GeneratedXopcPalette(
    val surface: Color,
    val panel: Color,
    val grouped: Color,
    val input: Color,
    val active: Color,
    val border: Color,
    val foreground: Color,
    val secondary: Color,
    val tertiary: Color,
    val accent: Color,
    val accentFg: Color,
    val accentSoft: Color,
    val onAccent: Color,
    val danger: Color,
    val chatUser: Color,
    val chatAssistant: Color,
    val chatCard: Color,
    val chatReaction: Color,
)

object GeneratedDesignTokens {
    const val RadiusXs = 8
    const val RadiusSm = 12
    const val RadiusMd = 16
    const val RadiusLg = 20
    const val RadiusComposer = 24
    const val RadiusPill = 999

    fun cornerScale(scheme: String): Float = when (scheme) {
        "emerald" -> 0.8f
        "clay" -> 1.2f
        else -> 1.0f
    }

    val SuccessLight = Color(0xFF176141)
    val SuccessDark = Color(0xFF66D89A)
    val SuccessSoftLight = Color(0xFFE6F5EC)
    val SuccessSoftDark = Color(0xFF1A2F24)
    val WarningFillLight = Color(0xFFFFF2D2)
    val WarningFillDark = Color(0xFF352C22)
    val WarningFgLight = Color(0xFF734600)
    val WarningFgDark = Color(0xFFFFBC63)
    val DangerSoftLight = Color(0xFFFDECEC)
    val DangerSoftDark = Color(0xFF382124)
    val ScrimLight = Color(0x61000000)
    val ScrimDark = Color(0x7A000000)

    fun palette(scheme: String, dark: Boolean): GeneratedXopcPalette = when (scheme) {
        "porcelain" -> if (dark) porcelainDark else porcelainLight
        "emerald" -> if (dark) emeraldDark else emeraldLight
        "clay" -> if (dark) clayDark else clayLight
        else -> if (dark) defaultDark else defaultLight
    }

    private val defaultLight = GeneratedXopcPalette(
        surface = Color(0xFFF2F4F7),
        panel = Color(0xFFFFFFFF),
        grouped = Color(0xFFF7F9FC),
        input = Color(0xFFE0E6EF),
        active = Color(0xFFDCE3EE),
        border = Color(0xFFDCE2EC),
        foreground = Color(0xFF111827),
        secondary = Color(0xFF475569),
        tertiary = Color(0xFF526074),
        accent = Color(0xFF2F5EF6),
        accentFg = Color(0xFF224FE0),
        accentSoft = Color(0xFFE8F0FF),
        onAccent = Color(0xFFFFFFFF),
        danger = Color(0xFFA12632),
        chatUser = Color(0xFFD3E0F2),
        chatAssistant = Color(0xFFFFFFFF),
        chatCard = Color(0xFFFFFFFF),
        chatReaction = Color(0xFFFFFFFF),
    )

    private val defaultDark = GeneratedXopcPalette(
        surface = Color(0xFF14171C),
        panel = Color(0xFF1B1F26),
        grouped = Color(0xFF171B21),
        input = Color(0xFF242933),
        active = Color(0xFF323B4A),
        border = Color(0xFF323844),
        foreground = Color(0xFFF4F6F8),
        secondary = Color(0xFFB8BEC8),
        tertiary = Color(0xFF9099A8),
        accent = Color(0xFF6F91FF),
        accentFg = Color(0xFFA8BCFF),
        accentSoft = Color(0xFF1E2A48),
        onAccent = Color(0xFF0E1320),
        danger = Color(0xFFFF8383),
        chatUser = Color(0xFF2A364B),
        chatAssistant = Color(0xFF242933),
        chatCard = Color(0xFF222730),
        chatReaction = Color(0xFF384660),
    )

    private val porcelainLight = GeneratedXopcPalette(
        surface = Color(0xFFF5EFE6),
        panel = Color(0xFFFFFCF7),
        grouped = Color(0xFFF1EAE0),
        input = Color(0xFFE5D9CC),
        active = Color(0xFFE3D4C6),
        border = Color(0xFFDFD5CA),
        foreground = Color(0xFF352E2A),
        secondary = Color(0xFF5F544D),
        tertiary = Color(0xFF63554B),
        accent = Color(0xFF8C4D3B),
        accentFg = Color(0xFF7D4231),
        accentSoft = Color(0xFFEFE1D7),
        onAccent = Color(0xFFFFFCF7),
        danger = Color(0xFFA12632),
        chatUser = Color(0xFFE7DDD1),
        chatAssistant = Color(0xFFFFFCF7),
        chatCard = Color(0xFFF7F1E8),
        chatReaction = Color(0xFFFFFCF7),
    )

    private val porcelainDark = GeneratedXopcPalette(
        surface = Color(0xFF211C19),
        panel = Color(0xFF2B2420),
        grouped = Color(0xFF251F1B),
        input = Color(0xFF3A3029),
        active = Color(0xFF4E3E34),
        border = Color(0xFF4A3E35),
        foreground = Color(0xFFF3EAE1),
        secondary = Color(0xFFC5B5A8),
        tertiary = Color(0xFFB09F92),
        accent = Color(0xFFD8A38F),
        accentFg = Color(0xFFE6B4A0),
        accentSoft = Color(0xFF47372F),
        onAccent = Color(0xFF211C19),
        danger = Color(0xFFFF8383),
        chatUser = Color(0xFF4B382D),
        chatAssistant = Color(0xFF3A3029),
        chatCard = Color(0xFF302822),
        chatReaction = Color(0xFF614A3E),
    )

    private val emeraldLight = GeneratedXopcPalette(
        surface = Color(0xFFEBF6EF),
        panel = Color(0xFFFFFFFF),
        grouped = Color(0xFFF0FAF3),
        input = Color(0xFFD4EBDC),
        active = Color(0xFFC8EAD5),
        border = Color(0xFFB8E4C7),
        foreground = Color(0xFF052E16),
        secondary = Color(0xFF166534),
        tertiary = Color(0xFF2D6A4A),
        accent = Color(0xFF087446),
        accentFg = Color(0xFF06663D),
        accentSoft = Color(0xFFD3F4E2),
        onAccent = Color(0xFFFFFFFF),
        danger = Color(0xFFA12632),
        chatUser = Color(0xFFD8EAE0),
        chatAssistant = Color(0xFFFFFFFF),
        chatCard = Color(0xFFF4FBF6),
        chatReaction = Color(0xFFFFFFFF),
    )

    private val emeraldDark = GeneratedXopcPalette(
        surface = Color(0xFF070D0A),
        panel = Color(0xFF121A16),
        grouped = Color(0xFF0C130F),
        input = Color(0xFF1F2B24),
        active = Color(0xFF1A4736),
        border = Color(0xFF1F4230),
        foreground = Color(0xFFD8FBE7),
        secondary = Color(0xFF74E3B4),
        tertiary = Color(0xFF59C598),
        accent = Color(0xFF3AD296),
        accentFg = Color(0xFF78E4B8),
        accentSoft = Color(0xFF0E3C2D),
        onAccent = Color(0xFF04160E),
        danger = Color(0xFFFF8383),
        chatUser = Color(0xFF1E3A2D),
        chatAssistant = Color(0xFF1F2B24),
        chatCard = Color(0xFF16241D),
        chatReaction = Color(0xFF2A4F3E),
    )

    private val clayLight = GeneratedXopcPalette(
        surface = Color(0xFFF5EDE1),
        panel = Color(0xFFFFFFFF),
        grouped = Color(0xFFF8F1E7),
        input = Color(0xFFE6DBCA),
        active = Color(0xFFE5D8C5),
        border = Color(0xFFDFD5C7),
        foreground = Color(0xFF141210),
        secondary = Color(0xFF544D42),
        tertiary = Color(0xFF5E5549),
        accent = Color(0xFF6E502C),
        accentFg = Color(0xFF634726),
        accentSoft = Color(0xFFEFE6D6),
        onAccent = Color(0xFFFFFFFF),
        danger = Color(0xFFA12632),
        chatUser = Color(0xFFE6DDD0),
        chatAssistant = Color(0xFFFFFFFF),
        chatCard = Color(0xFFF8F2E8),
        chatReaction = Color(0xFFFFFFFF),
    )

    private val clayDark = GeneratedXopcPalette(
        surface = Color(0xFF0C1A1A),
        panel = Color(0xFF172828),
        grouped = Color(0xFF122121),
        input = Color(0xFF233737),
        active = Color(0xFF335751),
        border = Color(0xFF294040),
        foreground = Color(0xFFFFF9EE),
        secondary = Color(0xFFA6D4C6),
        tertiary = Color(0xFF8EB8AC),
        accent = Color(0xFFFFB084),
        accentFg = Color(0xFFFFC29E),
        accentSoft = Color(0xFF223E3D),
        onAccent = Color(0xFF0C1A1A),
        danger = Color(0xFFFF8383),
        chatUser = Color(0xFF27433E),
        chatAssistant = Color(0xFF233737),
        chatCard = Color(0xFF1B2E2D),
        chatReaction = Color(0xFF365C55),
    )

}
