package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ConversationSummary
import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

enum class SidebarGroupBy(val key: String) {
  Projects("projects"),
  Recent("recent");

  companion object {
    fun fromKey(raw: String?): SidebarGroupBy = entries.firstOrNull { it.key == raw } ?: Recent
  }
}

enum class SidebarSortBy(val key: String) {
  Manual("manual"),
  Recent("recent");

  companion object {
    fun fromKey(raw: String?): SidebarSortBy = entries.firstOrNull { it.key == raw } ?: Manual
  }
}

enum class SidebarSessionFilter(val key: String) {
  All("all"),
  Chat("chat"),
  Automation("automation"),
  Channel("channel");

  companion object {
    fun fromKey(raw: String?): SidebarSessionFilter = entries.firstOrNull { it.key == raw } ?: All
  }
}

internal enum class SidebarConversationIndicator {
  None,
  Running,
  Completed;

  companion object {
    fun resolve(isRunning: Boolean, unreadCount: Int): SidebarConversationIndicator = when {
      isRunning -> Running
      unreadCount > 0 -> Completed
      else -> None
    }

    fun resolveGroup(hasRunning: Boolean, hasUnread: Boolean): SidebarConversationIndicator = when {
      hasRunning -> Running
      hasUnread -> Completed
      else -> None
    }
  }
}

data class SidebarProjectCollapseState(
  val collapsed: Set<String> = emptySet(),
  val expanded: Set<String> = emptySet(),
)

data class SidebarProjectInfo(
  val id: String,
  val name: String,
  val status: String = "active",
  val updatedAt: Long = 0L,
  val pinnedAt: Long? = null,
)

data class SidebarProjectGroup(
  val project: SidebarProjectInfo,
  val sessions: List<ConversationSummary>,
  val sessionTotal: Int,
  val sessionHasMore: Boolean,
)

data class SidebarChatListPayload(
  val projects: List<SidebarProjectGroup>,
  val inbox: List<ConversationSummary>,
  val pinned: List<ConversationSummary>,
  val layouts: Map<String, List<String>>,
)

data class SidebarDisplayState(
  val groupBy: SidebarGroupBy = SidebarGroupBy.Recent,
  val sortBy: SidebarSortBy = SidebarSortBy.Manual,
  val filter: SidebarSessionFilter = SidebarSessionFilter.All,
  val archivedOnly: Boolean = false,
  val collapseState: SidebarProjectCollapseState = SidebarProjectCollapseState(),
  val projectGroups: List<SidebarProjectGroup> = emptyList(),
  val inboxSessions: List<ConversationSummary> = emptyList(),
  val pinnedSessions: List<ConversationSummary> = emptyList(),
  val projectNames: Map<String, String> = emptyMap(),
  val layouts: Map<String, List<String>> = emptyMap(),
  val expandedProjectIds: Set<String> = emptySet(),
  val loadingProjectIds: Set<String> = emptySet(),
  val projectsLoading: Boolean = false,
  val projectsError: Boolean = false,
  val archivedConversations: List<ConversationSummary> = emptyList(),
  val archivedNextOffset: Int? = null,
  val archivedLoading: Boolean = false,
  val archivedError: Boolean = false,
)

data class SidebarDisplayActions(
  val onSelectGroupBy: (SidebarGroupBy) -> Unit = {},
  val onSelectSortBy: (SidebarSortBy) -> Unit = {},
  val onSelectFilter: (SidebarSessionFilter) -> Unit = {},
  val onToggleArchivedOnly: (Boolean) -> Unit = {},
  val onToggleProjectCollapsed: (String, Int, String?) -> Unit = { _, _, _ -> },
  val onToggleAllProjectsCollapsed: (String?) -> Unit = {},
  val onToggleProjectExpanded: (String) -> Unit = {},
  val onReloadProjects: () -> Unit = {},
  val onLoadMoreArchived: () -> Unit = {},
  val onRetryArchived: () -> Unit = {},
  val onCreateProject: () -> Unit = {},
)

internal enum class SidebarRecentPeriod { Today, Yesterday, Older }

internal data class SidebarPinnedVisibility<T>(
  val visibleItems: List<T>,
  val remainingCount: Int,
  val canToggle: Boolean,
  val showLess: Boolean,
)

internal object SidebarPreferencesStore {
  private const val PREFS_NAME = "xopc_sidebar_prefs"
  private const val KEY_GROUP_BY = "group_by_v1"
  private const val KEY_SORT_BY = "sort_by_v1"
  private const val KEY_FILTER = "filter_v1"
  private const val KEY_COLLAPSE_PREFIX = "collapsed_projects_v1:"
  const val DEFAULT_EXPANDED_PROJECT_COUNT = 2
  const val DEFAULT_PROJECT_PREVIEW_LIMIT = 3
  const val ACTIVE_PROJECT_PREVIEW_LIMIT = 5
  const val DEFAULT_PINNED_PREVIEW_LIMIT = 5

  private fun prefs(context: Context): SharedPreferences =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  fun readGroupBy(context: Context): SidebarGroupBy =
    SidebarGroupBy.fromKey(prefs(context).getString(KEY_GROUP_BY, null))

  fun writeGroupBy(context: Context, value: SidebarGroupBy) {
    prefs(context).edit().putString(KEY_GROUP_BY, value.key).apply()
  }

  fun readSortBy(context: Context): SidebarSortBy =
    SidebarSortBy.fromKey(prefs(context).getString(KEY_SORT_BY, null))

  fun readFilter(context: Context): SidebarSessionFilter =
    SidebarSessionFilter.fromKey(prefs(context).getString(KEY_FILTER, null))

  fun writeFilter(context: Context, value: SidebarSessionFilter) {
    prefs(context).edit().putString(KEY_FILTER, value.key).apply()
  }

  fun writeSortBy(context: Context, value: SidebarSortBy) {
    prefs(context).edit().putString(KEY_SORT_BY, value.key).apply()
  }

  fun readCollapseState(context: Context, scope: String): SidebarProjectCollapseState {
    val raw = prefs(context).getString(KEY_COLLAPSE_PREFIX + scope.ifBlank { "default" }, null)
      ?: return SidebarProjectCollapseState()
    return parseCollapseJson(raw)
  }

  fun writeCollapseState(context: Context, scope: String, state: SidebarProjectCollapseState) {
    val json = serializeCollapseJson(state)
    prefs(context).edit().putString(KEY_COLLAPSE_PREFIX + scope.ifBlank { "default" }, json).apply()
  }

  internal fun parseCollapseJson(raw: String): SidebarProjectCollapseState {
    return try {
      val root = JSONObject(raw)
      val collapsed = mutableSetOf<String>()
      val collapsedArr = root.optJSONArray("collapsed")
      if (collapsedArr != null) {
        for (i in 0 until collapsedArr.length()) {
          collapsedArr.optString(i).takeIf(String::isNotBlank)?.let(collapsed::add)
        }
      }
      val expanded = mutableSetOf<String>()
      val expandedArr = root.optJSONArray("expanded")
      if (expandedArr != null) {
        for (i in 0 until expandedArr.length()) {
          expandedArr.optString(i).takeIf { it.isNotBlank() && it !in collapsed }?.let(expanded::add)
        }
      }
      SidebarProjectCollapseState(collapsed, expanded)
    } catch (_: Exception) {
      SidebarProjectCollapseState()
    }
  }

  internal fun serializeCollapseJson(state: SidebarProjectCollapseState): String {
    val root = JSONObject()
    root.put("collapsed", JSONArray(state.collapsed.toList()))
    root.put("expanded", JSONArray(state.expanded.toList()))
    return root.toString()
  }

  fun isProjectCollapsed(
    projectId: String,
    index: Int,
    activeProjectId: String?,
    state: SidebarProjectCollapseState,
  ): Boolean {
    if (projectId in state.collapsed) return true
    if (projectId in state.expanded) return false
    if (activeProjectId != null && activeProjectId == projectId) return false
    return index >= DEFAULT_EXPANDED_PROJECT_COUNT
  }

  fun <T> resolvePinnedVisibility(
    items: List<T>,
    activeId: String?,
    isExpanded: Boolean,
    defaultLimit: Int = DEFAULT_PINNED_PREVIEW_LIMIT,
    idOf: (T) -> String,
  ): SidebarPinnedVisibility<T> {
    val activeIdx = if (activeId != null) items.indexOfFirst { idOf(it) == activeId } else -1
    val previewLimit = if (activeIdx >= 0) maxOf(defaultLimit, activeIdx + 1) else defaultLimit
    val visibleItems = if (isExpanded) items else items.take(previewLimit)
    val remainingCount = (items.size - visibleItems.size).coerceAtLeast(0)
    val canToggle = items.size > previewLimit
    val showLess = isExpanded && canToggle
    return SidebarPinnedVisibility(
      visibleItems = visibleItems,
      remainingCount = remainingCount,
      canToggle = canToggle,
      showLess = showLess,
    )
  }
}

internal object SidebarOrdering {
  fun parseTimestampMs(iso: String?): Long {
    if (iso.isNullOrBlank()) return 0L
    return try {
      Instant.parse(iso).toEpochMilli()
    } catch (_: Exception) {
      0L
    }
  }

  fun <T> orderItems(items: List<T>, order: List<String>?, idOf: (T) -> String): List<T> {
    if (order.isNullOrEmpty()) return items
    val ranks = HashMap<String, Int>(order.size)
    order.forEachIndexed { idx, id -> ranks.putIfAbsent(id, idx) }
    return items.withIndex().sortedWith { a, b ->
      val ra = ranks[idOf(a.value)]
      val rb = ranks[idOf(b.value)]
      when {
        ra != null && rb != null -> ra.compareTo(rb)
        ra != null -> 1
        rb != null -> -1
        else -> a.index.compareTo(b.index)
      }
    }.map { it.value }
  }

  fun filterUnpinned(
    sessions: List<ConversationSummary>,
    pinnedIds: Set<String>,
  ): List<ConversationSummary> = sessions.filter { it.status != "pinned" && it.id !in pinnedIds }

  fun orderProjectGroups(
    groups: List<SidebarProjectGroup>,
    sortBy: SidebarSortBy,
    layouts: Map<String, List<String>>,
  ): List<SidebarProjectGroup> {
    val orderedChildren = groups.map { group ->
      val sessions = if (sortBy == SidebarSortBy.Recent) {
        group.sessions.sortedByDescending { parseTimestampMs(it.updatedAt) }
      } else {
        orderItems(group.sessions, layouts["project:${group.project.id}"]) { it.id }
      }
      group.copy(sessions = sessions)
    }
    if (sortBy == SidebarSortBy.Recent) {
      return orderedChildren.sortedWith { a, b ->
        val aPinned = a.project.pinnedAt != null
        val bPinned = b.project.pinnedAt != null
        if (aPinned != bPinned) return@sortedWith if (aPinned) -1 else 1
        val aTs = maxOf(a.project.updatedAt, a.sessions.maxOfOrNull { parseTimestampMs(it.updatedAt) } ?: 0L)
        val bTs = maxOf(b.project.updatedAt, b.sessions.maxOfOrNull { parseTimestampMs(it.updatedAt) } ?: 0L)
        bTs.compareTo(aTs)
      }
    }
    return orderItems(orderedChildren, layouts["projects"]) { it.project.id }
  }

  fun groupRecentByPeriod(
    conversations: List<ConversationSummary>,
    nowMs: Long = System.currentTimeMillis(),
    zone: ZoneId = ZoneId.systemDefault(),
  ): List<Pair<SidebarRecentPeriod, List<ConversationSummary>>> {
    val today = Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate()
    val startOfToday = today.atStartOfDay(zone).toInstant().toEpochMilli()
    val startOfYesterday = today.minusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
    val todayList = mutableListOf<ConversationSummary>()
    val yesterdayList = mutableListOf<ConversationSummary>()
    val olderList = mutableListOf<ConversationSummary>()
    for (item in conversations) {
      val ts = parseTimestampMs(item.updatedAt)
      when {
        ts >= startOfToday -> todayList.add(item)
        ts >= startOfYesterday -> yesterdayList.add(item)
        else -> olderList.add(item)
      }
    }
    return buildList {
      if (todayList.isNotEmpty()) add(SidebarRecentPeriod.Today to todayList)
      if (yesterdayList.isNotEmpty()) add(SidebarRecentPeriod.Yesterday to yesterdayList)
      if (olderList.isNotEmpty()) add(SidebarRecentPeriod.Older to olderList)
    }
  }

  fun compactRelativeTime(
    iso: String?,
    justNowLabel: String,
    yesterdayLabel: String,
    isZh: Boolean,
    nowMs: Long = System.currentTimeMillis(),
    zone: ZoneId = ZoneId.systemDefault(),
  ): String {
    val ts = parseTimestampMs(iso)
    if (ts <= 0L) return ""
    val diffMs = (nowMs - ts).coerceAtLeast(0L)
    val diffMinutes = (diffMs / 60_000L).toInt()
    if (diffMinutes < 1) return justNowLabel
    if (diffMinutes < 60) return "${diffMinutes}m"
    val nowDate: LocalDate = Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate()
    val startOfToday = nowDate.atStartOfDay(zone).toInstant().toEpochMilli()
    val startOfYesterday = nowDate.minusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
    if (ts >= startOfToday) return "${maxOf(1, diffMinutes / 60)}h"
    if (ts >= startOfYesterday) return yesterdayLabel
    val diffDays = maxOf(2, ((startOfToday - ts) / 86_400_000L).toInt() + 1)
    if (diffDays < 7) return if (isZh) "${diffDays}天" else "${diffDays}d"
    val targetDate = Instant.ofEpochMilli(ts).atZone(zone).toLocalDate()
    return if (targetDate.year == nowDate.year) {
      "${targetDate.monthValue}/${targetDate.dayOfMonth}"
    } else {
      "${targetDate.year}/${targetDate.monthValue}"
    }
  }
}
