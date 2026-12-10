package ai.xopc.mobile.theme

import android.content.Context
import androidx.compose.runtime.compositionLocalOf

data class ChatDisplayPreferences(
  val collapseLongMessages: Boolean = AppearancePreference.DEFAULT_COLLAPSE_LONG_MESSAGES,
  val onCollapseLongMessagesChange: (Boolean) -> Unit = {},
)

val LocalChatDisplayPreferences = compositionLocalOf { ChatDisplayPreferences() }

object AppearancePreference {
  private const val KEY = "display-mode"
  private const val SCHEME_KEY = "color-scheme"
  private const val COLLAPSE_LONG_MESSAGES_KEY = "collapse-long-messages"
  private const val FILE = "xopc-appearance"
  const val DEFAULT_COLLAPSE_LONG_MESSAGES = false
  val schemes = listOf("default", "porcelain", "emerald", "clay")

  fun read(context: Context): String = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
    .getString(KEY, "system")?.takeIf { it in setOf("system", "light", "dark") } ?: "system"

  fun write(context: Context, mode: String) {
    require(mode in setOf("system", "light", "dark"))
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().putString(KEY, mode).apply()
  }

  fun readScheme(context: Context): String = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
    .getString(SCHEME_KEY, "default")?.takeIf(schemes::contains) ?: "default"

  fun writeScheme(context: Context, scheme: String) {
    require(scheme in schemes)
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().putString(SCHEME_KEY, scheme).apply()
  }

  fun readCollapseLongMessages(context: Context): Boolean = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
    .getBoolean(COLLAPSE_LONG_MESSAGES_KEY, DEFAULT_COLLAPSE_LONG_MESSAGES)

  fun writeCollapseLongMessages(context: Context, collapse: Boolean) {
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().putBoolean(COLLAPSE_LONG_MESSAGES_KEY, collapse).apply()
  }
}
