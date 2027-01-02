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

  @Test
  fun pinnedVisibilityLimitAndActiveProtection() {
    val ids = (1..8).map { "pin-$it" }
    val five = ids.take(5)

    val atLimit = SidebarPreferencesStore.resolvePinnedVisibility(five, null, false) { it }
    assertEquals(five, atLimit.visibleItems)
    assertEquals(0, atLimit.remainingCount)
    assertFalse(atLimit.canToggle)
    assertFalse(atLimit.showLess)

    val collapsed = SidebarPreferencesStore.resolvePinnedVisibility(ids, null, false) { it }
    assertEquals(five, collapsed.visibleItems)
    assertEquals(3, collapsed.remainingCount)
    assertTrue(collapsed.canToggle)
    assertFalse(collapsed.showLess)

    val expanded = SidebarPreferencesStore.resolvePinnedVisibility(ids, null, true) { it }
    assertEquals(ids, expanded.visibleItems)
    assertEquals(0, expanded.remainingCount)
    assertTrue(expanded.canToggle)
    assertTrue(expanded.showLess)

    val activeBeyond = SidebarPreferencesStore.resolvePinnedVisibility(ids, "pin-6", false) { it }
    assertEquals(ids.take(6), activeBeyond.visibleItems)
    assertEquals(2, activeBeyond.remainingCount)
    assertTrue(activeBeyond.canToggle)
    assertFalse(activeBeyond.showLess)

    val activeLast = SidebarPreferencesStore.resolvePinnedVisibility(ids, "pin-8", false) { it }
    assertEquals(ids, activeLast.visibleItems)
    assertEquals(0, activeLast.remainingCount)
    assertFalse(activeLast.canToggle)
    assertFalse(activeLast.showLess)
  }

  @Test
  fun filterUnpinnedExcludesPinnedStatusAndIdsWhilePreservingOrder() {
    val rows = listOf(
      ConversationSummary("pin-status", "Pinned status", "2026-12-07T12:00:00Z", 2, "main", status = "pinned", projectId = "p1"),
      ConversationSummary("pin-set", "Pinned set", "2026-12-07T11:30:00Z", 2, "main", status = "active", projectId = "p1"),
      ConversationSummary("reg-new", "Regular new", "2026-12-07T11:00:00Z", 2, "main", status = "active", projectId = "p1"),
      ConversationSummary("reg-old", "Regular old", "2026-12-07T09:00:00Z", 2, "main", status = "active", projectId = "p1"),
    )

    val filtered = SidebarOrdering.filterUnpinned(rows, setOf("pin-set"))
    assertEquals(listOf("reg-new", "reg-old"), filtered.map { it.id })
  }

  @Test
  fun sidebarFilterKeyParsingAndSessionMatching() {
    assertEquals(SidebarSessionFilter.All, SidebarSessionFilter.fromKey(null))
    assertEquals(SidebarSessionFilter.All, SidebarSessionFilter.fromKey("unknown"))
    assertEquals(SidebarSessionFilter.Chat, SidebarSessionFilter.fromKey("chat"))
    assertEquals(SidebarSessionFilter.Automation, SidebarSessionFilter.fromKey("automation"))
    assertEquals(SidebarSessionFilter.Channel, SidebarSessionFilter.fromKey("channel"))

    val ordinary = ConversationSummary("ordinary", "Ordinary", "2026-12-07T12:00:00Z", 2, "main", sourceChannel = "webchat")
    val run = ConversationSummary("run", "Run", "2026-12-07T12:00:00Z", 2, "main", sourceChannel = "automation", isAutomationRun = true)
    val setup = ConversationSummary("setup", "Setup", "2026-12-07T12:00:00Z", 2, "main", sourceChannel = "webchat", isAutomationSetup = true)
    val scheduled = ConversationSummary("scheduled", "Scheduled", "2026-12-07T12:00:00Z", 2, "main", sourceChannel = "webchat", activeScheduleMode = "watch")
    val items = listOf(ordinary, run, setup, scheduled)

    assertEquals(listOf("ordinary", "run", "setup", "scheduled"), items.filter { it.matchesSidebarFilter(SidebarSessionFilter.All) }.map { it.id })
    assertEquals(listOf("ordinary", "scheduled"), items.filter { it.matchesSidebarFilter(SidebarSessionFilter.Chat) }.map { it.id })
    assertEquals(listOf("run", "setup", "scheduled"), items.filter { it.matchesSidebarFilter(SidebarSessionFilter.Automation) }.map { it.id })
    val feishu = ordinary.copy(sourceChannel = " Feishu ")
    val dingtalk = ordinary.copy(sourceChannel = "dingtalk")
    assertEquals(listOf(feishu, dingtalk), (items + listOf(feishu, dingtalk, feishu.copy(sessionType = "subagent")))
      .filter { it.matchesSidebarFilter(SidebarSessionFilter.Channel) })
    assertEquals("/connector-icons/dingtalk-mark.svg", dingtalk.channelIconPath)
  }

  @Test
  fun sidebarConversationIndicatorDistinguishesRunningAndCompleted() {
    assertEquals(SidebarConversationIndicator.None, SidebarConversationIndicator.resolve(isRunning = false, unreadCount = 0))
    assertEquals(SidebarConversationIndicator.Completed, SidebarConversationIndicator.resolve(isRunning = false, unreadCount = 2))
    assertEquals(SidebarConversationIndicator.Running, SidebarConversationIndicator.resolve(isRunning = true, unreadCount = 0))
    assertEquals(SidebarConversationIndicator.Running, SidebarConversationIndicator.resolve(isRunning = true, unreadCount = 3))

    assertEquals(SidebarConversationIndicator.None, SidebarConversationIndicator.resolveGroup(hasRunning = false, hasUnread = false))
    assertEquals(SidebarConversationIndicator.Completed, SidebarConversationIndicator.resolveGroup(hasRunning = false, hasUnread = true))
    assertEquals(SidebarConversationIndicator.Running, SidebarConversationIndicator.resolveGroup(hasRunning = true, hasUnread = false))
    assertEquals(SidebarConversationIndicator.Running, SidebarConversationIndicator.resolveGroup(hasRunning = true, hasUnread = true))
  }
}
