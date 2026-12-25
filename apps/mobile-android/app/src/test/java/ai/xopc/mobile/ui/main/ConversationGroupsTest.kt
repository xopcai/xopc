package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationUnreadItem
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Test

class ConversationGroupsTest {
  private val now = Instant.parse("2026-10-22T12:00:00Z")
  private val zone = ZoneId.of("UTC")
  private fun item(id: String, date: String) = ConversationSummary(id, id, date, 0, "main")

  @Test fun groupsByLocalCalendarInHarmonyOrder() {
    val items = listOf(
      item("today", "2026-10-22T11:00:00Z"), item("yesterday", "2026-10-21T11:00:00Z"),
      item("week", "2026-10-20T11:00:00Z"), item("last-week", "2026-10-14T11:00:00Z"),
      item("month", "2026-10-02T11:00:00Z"), item("older", "2026-09-10T11:00:00Z"),
      item("invalid", "not-a-date"),
    )
    assertEquals(listOf("today", "yesterday", "this_week", "last_week", "this_month", "2026-09", "earlier"),
      ConversationGroups.group(items, now, zone).map { it.id })
  }

  @Test fun localMidnightDeterminesTodayRatherThanUtcDate() {
    val shanghai = ZoneId.of("Asia/Shanghai")
    val localNow = Instant.parse("2026-10-21T16:30:00Z")
    val earlier = item("earlier", "2026-10-21T15:00:00Z")
    assertEquals("yesterday", ConversationGroups.group(listOf(earlier), localNow, shanghai).single().id)
  }

  @Test fun relativeAgeMatchesHarmonyUnitsAndHandlesInvalidDates() {
    assertEquals(ConversationAge("now"), ConversationGroups.age("2026-10-22T12:00:00Z", now, zone))
    assertEquals(ConversationAge("minute", 15), ConversationGroups.age("2026-10-22T11:45:00Z", now, zone))
    assertEquals(ConversationAge("hour", 2), ConversationGroups.age("2026-10-22T10:00:00Z", now, zone))
    assertEquals(ConversationAge("invalid"), ConversationGroups.age("invalid", now, zone))
  }

  @Test fun historyHidesLocalDraftsAndEmptyRemoteConversations() {
    val started = item("started", "2026-10-22T11:00:00Z").copy(messageCount = 2)
    val empty = item("empty", "2026-10-22T11:00:00Z")
    val draft = empty.copy(id = "draft", isLocalDraft = true)
    assertEquals(listOf(started), ConversationGroups.visibleHistory(listOf(draft, empty, started)))
  }

  @Test fun pinnedConversationsAppearInTopPinnedGroupAheadOfDateBuckets() {
    val today = item("today", "2026-10-22T11:00:00Z")
    val oldPinned = item("old-pinned", "2026-09-10T11:00:00Z").copy(status = "pinned")
    val yesterday = item("yesterday", "2026-10-21T11:00:00Z")
    val groups = ConversationGroups.group(listOf(today, oldPinned, yesterday), now, zone)
    assertEquals(listOf("pinned", "today", "yesterday"), groups.map { it.id })
    assertEquals(listOf("old-pinned"), groups[0].items.map { it.id })
    assertEquals(listOf("today"), groups[1].items.map { it.id })
    assertEquals(listOf("yesterday"), groups[2].items.map { it.id })
  }

  @Test fun secondaryAgentNameShowsOnlyForNonDefaultAgents() {
    assertEquals(null, ConversationGroups.secondaryAgentName("main", "main", "Main"))
    assertEquals(null, ConversationGroups.secondaryAgentName("architect", "architect", "架构专家"))
    assertEquals("架构专家", ConversationGroups.secondaryAgentName("architect", "main", "架构专家"))
    assertEquals(null, ConversationGroups.secondaryAgentName("", "main", "Main"))
    assertEquals(null, ConversationGroups.secondaryAgentName("architect", "main", "   "))
  }

  @Test fun semanticTimestampComplementsSectionHeaders() {
    val ref = Instant.parse("2026-12-02T11:00:00Z")
    val zh = Locale.SIMPLIFIED_CHINESE
    val en = Locale.US
    assertEquals("刚刚", ConversationGroups.formatTimestamp("2026-12-02T10:59:40Z", zh, "today", ref, zone))
    assertEquals("10分钟前", ConversationGroups.formatTimestamp("2026-12-02T10:50:00Z", zh, "today", ref, zone))
    assertEquals("08:05", ConversationGroups.formatTimestamp("2026-12-02T08:05:00Z", zh, "today", ref, zone))
    assertEquals("19:30", ConversationGroups.formatTimestamp("2026-12-01T19:30:00Z", zh, "yesterday", ref, zone))
    assertEquals("昨天 19:30", ConversationGroups.formatTimestamp("2026-12-01T19:30:00Z", zh, "pinned", ref, zone))
    assertEquals("周一", ConversationGroups.formatTimestamp("2026-11-30T14:00:00Z", zh, "this_week", ref, zone))
    assertEquals("11/29", ConversationGroups.formatTimestamp("2026-11-29T14:00:00Z", zh, "last_week", ref, zone))
    assertEquals("2025/5/3", ConversationGroups.formatTimestamp("2025-05-03T09:00:00Z", zh, "2025-05", ref, zone))

    assertEquals("Now", ConversationGroups.formatTimestamp("2026-12-02T10:59:40Z", en, "today", ref, zone))
    assertEquals("10m", ConversationGroups.formatTimestamp("2026-12-02T10:50:00Z", en, "today", ref, zone))
    assertEquals("Mon", ConversationGroups.formatTimestamp("2026-11-30T14:00:00Z", en, "this_week", ref, zone))
    assertEquals("Nov 29", ConversationGroups.formatTimestamp("2026-11-29T14:00:00Z", en, "last_week", ref, zone))
    assertEquals("", ConversationGroups.formatTimestamp("bad", zh, "today", ref, zone))
  }

  @Test fun rowUnreadClearsImmediatelyWhenSummaryIsLoaded() {
    assertEquals(5, resolveConversationRowUnreadCount(null, fallback = 5, summaryLoaded = false))
    assertEquals(true, resolveConversationRowActiveRun(null, fallback = true, summaryLoaded = false))

    assertEquals(0, resolveConversationRowUnreadCount(null, fallback = 5, summaryLoaded = true))
    assertEquals(false, resolveConversationRowActiveRun(null, fallback = true, summaryLoaded = true))

    val live = ConversationUnreadItem("c-1", "tr-1", 10L, unreadCount = 0, hasActiveRun = true)
    assertEquals(0, resolveConversationRowUnreadCount(live, fallback = 5, summaryLoaded = true))
    assertEquals(true, resolveConversationRowActiveRun(live, fallback = false, summaryLoaded = true))
  }

}
