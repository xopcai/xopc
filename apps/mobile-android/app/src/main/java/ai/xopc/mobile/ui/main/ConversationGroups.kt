package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ConversationSummary
import java.time.DayOfWeek
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale

data class ConversationGroup(val id: String, val items: List<ConversationSummary>)
data class ConversationAge(val unit: String, val count: Long = 0, val date: LocalDate? = null)

/** Match the HarmonyOS session date buckets using the device's local calendar. */
object ConversationGroups {
  fun visibleHistory(items: List<ConversationSummary>): List<ConversationSummary> =
    items.filter { !it.isLocalDraft && it.messageCount > 0 }

  fun group(items: List<ConversationSummary>, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): List<ConversationGroup> {
    val today = now.atZone(zone).toLocalDate()
    val week = today.minusDays((today.dayOfWeek.value - 1).toLong())
    val previousWeek = week.minusWeeks(1)
    val month = today.withDayOfMonth(1)
    val groups = linkedMapOf<String, MutableList<ConversationSummary>>()
    val pinned = items.filter { it.status == "pinned" }
    if (pinned.isNotEmpty()) groups["pinned"] = pinned.toMutableList()
    items.filter { it.status != "pinned" }.forEach { item ->
      val date = timestamp(item.updatedAt)?.atZone(zone)?.toLocalDate()
      val id = when {
        date == null -> "earlier"
        !date.isBefore(today) -> "today"
        date == today.minusDays(1) -> "yesterday"
        !date.isBefore(week) -> "this_week"
        !date.isBefore(previousWeek) -> "last_week"
        !date.isBefore(month) -> "this_month"
        else -> "%04d-%02d".format(Locale.ROOT, date.year, date.monthValue)
      }
      groups.getOrPut(id) { mutableListOf() }.add(item)
    }
    return groups.map { (id, entries) -> ConversationGroup(id, entries) }
  }

  fun age(updatedAt: String, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): ConversationAge {
    val time = timestamp(updatedAt) ?: return ConversationAge("invalid")
    val minutes = Duration.between(time, now).toMinutes()
    if (minutes < 1) return ConversationAge("now")
    if (minutes < 60) return ConversationAge("minute", minutes)
    val hours = minutes / 60
    if (hours < 24) return ConversationAge("hour", hours)
    val days = hours / 24
    if (days < 7) return ConversationAge("day", days)
    val weeks = days / 7
    return if (weeks < 5) ConversationAge("week", weeks)
      else ConversationAge("date", date = time.atZone(zone).toLocalDate())
  }

  fun secondaryAgentName(agentId: String?, defaultAgentId: String?, displayName: String?): String? {
    val normalizedAgent = agentId?.trim()?.lowercase().orEmpty()
    if (normalizedAgent.isEmpty()) return null
    val normalizedDefault = defaultAgentId?.trim()?.lowercase().orEmpty().ifEmpty { "main" }
    if (normalizedAgent == normalizedDefault || normalizedAgent == "main") return null
    return displayName?.trim()?.takeIf { it.isNotEmpty() }
  }

  fun formatTimestamp(
    updatedAt: String,
    locale: Locale,
    groupId: String = "",
    now: Instant = Instant.now(),
    zone: ZoneId = ZoneId.systemDefault(),
  ): String {
    val time = timestamp(updatedAt) ?: return ""
    val zoned = time.atZone(zone)
    val nowZoned = now.atZone(zone)
    val today = nowZoned.toLocalDate()
    val yesterday = today.minusDays(1)
    val weekStart = today.minusDays((today.dayOfWeek.value - 1).toLong())
    val date = zoned.toLocalDate()
    val isZh = locale.language.equals("zh", ignoreCase = true)
    val clock = zoned.format(DateTimeFormatter.ofPattern("HH:mm", Locale.ROOT))

    if (!date.isBefore(today)) {
      val minutes = Duration.between(time, now).toMinutes()
      if (minutes < 1) return if (isZh) "刚刚" else "Now"
      if (minutes < 60) return if (isZh) "${minutes}分钟前" else "${minutes}m"
      return clock
    }
    if (date == yesterday) {
      if (groupId == "yesterday") return clock
      return if (isZh) "昨天 $clock" else "Yesterday"
    }
    if (!date.isBefore(weekStart)) {
      return if (isZh) {
        when (date.dayOfWeek) {
          DayOfWeek.MONDAY -> "周一"
          DayOfWeek.TUESDAY -> "周二"
          DayOfWeek.WEDNESDAY -> "周三"
          DayOfWeek.THURSDAY -> "周四"
          DayOfWeek.FRIDAY -> "周五"
          DayOfWeek.SATURDAY -> "周六"
          DayOfWeek.SUNDAY -> "周日"
        }
      } else {
        date.format(DateTimeFormatter.ofPattern("EEE", Locale.US))
      }
    }
    if (date.year == today.year) {
      return if (isZh) "${date.monthValue}/${date.dayOfMonth}"
      else date.format(DateTimeFormatter.ofPattern("MMM d", Locale.US))
    }
    return "${date.year}/${date.monthValue}/${date.dayOfMonth}"
  }

  private fun timestamp(value: String): Instant? = try {
    Instant.parse(value)
  } catch (_: DateTimeParseException) {
    null
  }
}
