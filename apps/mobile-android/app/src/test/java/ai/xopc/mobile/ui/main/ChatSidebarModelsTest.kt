package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ConversationSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneOffset

class ChatSidebarModelsTest {
  @Test
  fun collapsePersistenceAndDefaultExpansion() {
    val empty = SidebarProjectCollapseState()
    assertFalse(SidebarPreferencesStore.isProjectCollapsed("p1", 0, null, empty))
    assertFalse(SidebarPreferencesStore.isProjectCollapsed("p2", 1, null, empty))
    assertTrue(SidebarPreferencesStore.isProjectCollapsed("p3", 2, null, empty))
    assertFalse(SidebarPreferencesStore.isProjectCollapsed("p3", 2, "p3", empty))

    val encoded = SidebarPreferencesStore.serializeCollapseJson(
      SidebarProjectCollapseState(collapsed = setOf("p1"), expanded = setOf("p3")),
    )
    val restored = SidebarPreferencesStore.parseCollapseJson(encoded)
    assertTrue(SidebarPreferencesStore.isProjectCollapsed("p1", 0, "p1", restored))
    assertFalse(SidebarPreferencesStore.isProjectCollapsed("p3", 2, null, restored))
  }

  @Test
  fun compactRelativeTimeAndPeriodGrouping() {
    val now = Instant.parse("2026-12-07T15:00:00Z").toEpochMilli()
    val zone = ZoneOffset.UTC
    assertEquals(
      "刚刚",
      SidebarOrdering.compactRelativeTime(Instant.ofEpochMilli(now - 10_000).toString(), "刚刚", "昨天", true, now, zone),
    )
    assertEquals(
      "now",
      SidebarOrdering.compactRelativeTime(Instant.ofEpochMilli(now - 10_000).toString(), "now", "1d", false, now, zone),
    )
    assertEquals(
      "12m",
      SidebarOrdering.compactRelativeTime(Instant.ofEpochMilli(now - 12 * 60_000).toString(), "now", "1d", false, now, zone),
    )
    assertEquals(
      "昨天",
      SidebarOrdering.compactRelativeTime(Instant.ofEpochMilli(now - 86_400_000).toString(), "刚刚", "昨天", true, now, zone),
    )
    assertEquals(
      "4d",
      SidebarOrdering.compactRelativeTime(Instant.ofEpochMilli(now - 4 * 86_400_000L).toString(), "now", "1d", false, now, zone),
    )

    val todayItem = ConversationSummary("c1", "Today", Instant.ofEpochMilli(now - 60_000).toString(), 1, "main")
    val yesterdayItem = ConversationSummary("c2", "Yesterday", Instant.ofEpochMilli(now - 86_400_000).toString(), 1, "main")
    val olderItem = ConversationSummary("c3", "Older", Instant.ofEpochMilli(now - 5 * 86_400_000L).toString(), 1, "main")
    val grouped = SidebarOrdering.groupRecentByPeriod(listOf(todayItem, yesterdayItem, olderItem), now, zone)
    assertEquals(
      listOf(SidebarRecentPeriod.Today, SidebarRecentPeriod.Yesterday, SidebarRecentPeriod.Older),
      grouped.map { it.first },
    )
  }
}
