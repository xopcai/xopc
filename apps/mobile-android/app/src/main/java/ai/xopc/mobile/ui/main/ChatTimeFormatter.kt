package ai.xopc.mobile.ui.main

import ai.xopc.mobile.theme.LocalChatColors
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

internal object ChatTimeFormatter {
  const val SEPARATOR_GAP_MS: Long = 30L * 60L * 1000L
  private val patternFormatters = ConcurrentHashMap<Pair<String, String>, DateTimeFormatter>()
  private val shortTimeFormatters = ConcurrentHashMap<String, DateTimeFormatter>()

  private fun cachedPattern(pattern: String, locale: Locale): DateTimeFormatter =
    patternFormatters.computeIfAbsent(pattern to locale.toLanguageTag()) {
      DateTimeFormatter.ofPattern(pattern, locale)
    }

  private fun cachedShortTime(locale: Locale): DateTimeFormatter =
    shortTimeFormatters.computeIfAbsent(locale.toLanguageTag()) {
      DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale)
    }

  fun shouldShowSeparator(
    timestampMs: Long?,
    previousTimestampMs: Long?,
    zone: ZoneId = ZoneId.systemDefault(),
  ): Boolean {
    if (timestampMs == null || timestampMs <= 0L) return false
    if (previousTimestampMs == null || previousTimestampMs <= 0L) return true
    val currentDate = Instant.ofEpochMilli(timestampMs).atZone(zone).toLocalDate()
    val previousDate = Instant.ofEpochMilli(previousTimestampMs).atZone(zone).toLocalDate()
    if (currentDate != previousDate) return true
    return timestampMs - previousTimestampMs >= SEPARATOR_GAP_MS
  }

  inline fun separatorLabel(
    index: Int,
    nowMs: Long,
    locale: Locale,
    zone: ZoneId = ZoneId.systemDefault(),
    is24Hour: Boolean,
    timestamp: (Int) -> Long?,
  ): String? {
    val current = timestamp(index)?.takeIf { it > 0L } ?: return null
    var previous: Long? = null
    for (i in index - 1 downTo 0) {
      previous = timestamp(i)?.takeIf { it > 0L }
      if (previous != null) break
    }
    return if (shouldShowSeparator(current, previous, zone)) {
      formatSeparator(current, nowMs, locale, zone, is24Hour)
    } else null
  }

  fun formatSeparator(
    timestampMs: Long,
    nowMs: Long = System.currentTimeMillis(),
    locale: Locale = Locale.getDefault(),
    zone: ZoneId = ZoneId.systemDefault(),
    is24Hour: Boolean = true,
  ): String {
    val zoned = Instant.ofEpochMilli(timestampMs).atZone(zone)
    val nowZoned = Instant.ofEpochMilli(nowMs).atZone(zone)
    val date = zoned.toLocalDate()
    val today = nowZoned.toLocalDate()
    val isZh = locale.language.equals("zh", ignoreCase = true)

    val day = when {
      date == today -> if (isZh) "今天" else "Today"
      date == today.minusDays(1) -> if (isZh) "昨天" else "Yesterday"
      date.year == today.year -> cachedPattern(if (isZh) "M月d日" else "MMM d", locale).format(zoned)
      else -> cachedPattern(if (isZh) "yyyy年M月d日" else "MMM d, yyyy", locale).format(zoned)
    }

    val timeFormatter = if (is24Hour) {
      cachedPattern("HH:mm", locale)
    } else {
      cachedShortTime(locale)
    }
    return "$day ${timeFormatter.format(zoned)}"
  }
}

@Composable
internal fun ChatTimeSeparator(
  label: String,
  messageId: String,
  topPadding: Dp = 0.dp,
) {
  Box(
    modifier = Modifier
      .fillMaxWidth()
      .padding(start = 8.dp, end = 8.dp, top = topPadding, bottom = 12.dp)
      .semantics { heading() }
      .testTag("chat-time-separator-$messageId"),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.labelSmall.copy(
        fontSize = 12.sp,
        fontFeatureSettings = "tnum",
      ),
      color = LocalChatColors.current.tertiary,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
  }
}
