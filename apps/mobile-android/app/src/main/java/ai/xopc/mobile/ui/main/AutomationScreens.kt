package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.AutomationSummary
import ai.xopc.mobile.theme.themedCorners
import androidx.activity.compose.BackHandler
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

private val fixedCronTimeField = Regex("[0-9]{1,2}")
private val cronWhitespace = Regex("""\s+""")
private val pairedContextBlockPattern = Regex(
  """<([a-zA-Z][a-zA-Z0-9_:-]*(?:_context|-context|context|system_reminder|system-reminder|metadata))\b[^>]*>[\s\S]*?</\1>""",
  RegexOption.IGNORE_CASE,
)
private val unclosedLeadingContextTagPattern = Regex(
  """^\s*<[a-zA-Z][a-zA-Z0-9_:-]*_context\b[^>]*>\s*""",
  RegexOption.IGNORE_CASE,
)
private val strayContextTagPattern = Regex(
  """</?[a-zA-Z][a-zA-Z0-9_:-]*(?:_context|-context|system_reminder|system-reminder)\b[^>]*>""",
  RegexOption.IGNORE_CASE,
)
private val markdownFenceHeaderPattern = Regex("""```[a-zA-Z0-9_+-]*""")
private val markdownHeadingLinePattern = Regex("""(?m)^\s{0,3}#{1,6}\s+""")
private val markdownBulletLinePattern = Regex("""(?m)^\s*[-*+]\s+""")
private val markdownInlineStylePattern = Regex("""(\*\*|__|~~|`)""")
private val whitespaceCollapsePattern = Regex("""\s+""")

internal fun sanitizeAutomationPreview(description: String, instruction: String): String {
  fun clean(raw: String): String {
    if (raw.isBlank()) return ""
    var text = raw.trim()
    text = pairedContextBlockPattern.replace(text, " ")
    text = unclosedLeadingContextTagPattern.replace(text, " ")
    text = strayContextTagPattern.replace(text, " ")
    text = markdownFenceHeaderPattern.replace(text, " ")
    text = markdownHeadingLinePattern.replace(text, "")
    text = markdownBulletLinePattern.replace(text, "")
    text = markdownInlineStylePattern.replace(text, "")
    return whitespaceCollapsePattern.replace(text, " ").trim()
  }
  val cleanedDescription = clean(description)
  if (cleanedDescription.isNotBlank()) return cleanedDescription
  return clean(instruction)
}

internal fun visibleUserAutomations(items: List<AutomationSummary>): List<AutomationSummary> =
  items.filterNot { it.isSystemManaged }

internal fun automationNeedsAttention(item: AutomationSummary): Boolean =
  item.lastRunStatus in setOf("failed", "timeout", "timed_out")

internal fun isCompletedOneTimeAutomation(item: AutomationSummary): Boolean {
  if (item.enabled) return false
  val scheduledAt = item.onceAtMs ?: return false
  if (!item.runningRunId.isNullOrBlank()) return false
  if (item.lastRunStatus != "succeeded") return false
  return (item.lastRunAtMs ?: 0L) >= scheduledAt
}

@StringRes
internal fun automationStatusRes(item: AutomationSummary): Int = when {
  !item.runningRunId.isNullOrBlank() -> R.string.automation_status_running
  automationNeedsAttention(item) -> R.string.automation_attention
  item.enabled -> R.string.automation_status_active
  isCompletedOneTimeAutomation(item) -> R.string.automation_status_completed
  else -> R.string.automation_paused
}

internal fun automationMatchesFilter(item: AutomationSummary, filter: String): Boolean = when (filter) {
  "enabled" -> item.enabled && !automationNeedsAttention(item)
  "paused" -> !item.enabled && !isCompletedOneTimeAutomation(item)
  "attention" -> automationNeedsAttention(item)
  else -> true
}

@StringRes
internal fun automationFrequencyCategoryRes(item: AutomationSummary): Int {
  if (item.onceAtMs != null) return R.string.automation_freq_once
  if (item.intervalMs != null && item.intervalMs > 0) return R.string.automation_freq_custom
  if (item.triggerKind == "manual") return R.string.automation_freq_custom
  val fields = item.schedule.trim().split(cronWhitespace)
  if (fields.size != 5 || fields[3] != "*") return R.string.automation_freq_custom
  val (minutes, hours, day) = fields
  val weekday = fields[4]
  if (!fixedCronTimeField.matches(minutes) || !fixedCronTimeField.matches(hours)) {
    return R.string.automation_freq_custom
  }
  val minValue = minutes.toIntOrNull() ?: return R.string.automation_freq_custom
  val hourValue = hours.toIntOrNull() ?: return R.string.automation_freq_custom
  if (minValue !in 0..59 || hourValue !in 0..23) return R.string.automation_freq_custom
  if (day == "*" && weekday == "*") return R.string.automation_freq_daily
  if (day == "*" && weekday == "1-5") return R.string.automation_freq_weekdays
  val week = weekday.toIntOrNull()
  if (day == "*" && weekday.length == 1 && week != null && week in 0..7) {
    return R.string.automation_freq_weekly
  }
  val monthDay = day.toIntOrNull()
  if (weekday == "*" && fixedCronTimeField.matches(day) && monthDay != null && monthDay in 1..31) {
    return R.string.automation_freq_monthly
  }
  return R.string.automation_freq_custom
}

@Composable
internal fun automationScheduleLabel(item: AutomationSummary): String {
  item.onceAtMs?.let { return stringResource(R.string.automation_once_at, formatAutomationTime(it)) }
  item.intervalMs?.takeIf { it > 0 }?.let { interval ->
    if (interval % 3_600_000 == 0L) return stringResource(R.string.automation_every_hours, interval / 3_600_000)
    if (interval % 60_000 == 0L) return stringResource(R.string.automation_every_minutes, interval / 60_000)
  }
  if (item.triggerKind == "manual") return stringResource(R.string.automation_manual)
  val fields = item.schedule.trim().split(cronWhitespace)
  val custom = stringResource(R.string.automation_custom_schedule)
  if (fields.size != 5 || fields[3] != "*") return custom
  val (minutes, hours, day) = fields
  val weekday = fields[4]
  if (fields.drop(1).all { it == "*" } && minutes.startsWith("*/")) {
    val interval = minutes.drop(2).toIntOrNull()
    if (interval != null && interval in 1..59 && 60 % interval == 0) {
      return stringResource(R.string.automation_every_minutes, interval)
    }
  }
  if (minutes == "0" && day == "*" && weekday == "*" && hours.startsWith("*/")) {
    val interval = hours.drop(2).toIntOrNull()
    if (interval != null && interval in 1..23 && 24 % interval == 0) {
      return stringResource(R.string.automation_every_hours, interval)
    }
  }
  if (!fixedCronTimeField.matches(minutes) || !fixedCronTimeField.matches(hours) ||
    minutes.toInt() !in 0..59 || hours.toInt() !in 0..23) return custom
  val time = hours.padStart(2, '0') + ":" + minutes.padStart(2, '0')
  if (day == "*" && weekday == "*") return stringResource(R.string.automation_daily_at, time)
  if (day == "*" && weekday == "1-5") return stringResource(R.string.automation_workday_at, time)
  val week = weekday.toIntOrNull()
  if (day == "*" && weekday.length == 1 && week != null && week in 0..7) {
    val label = java.text.DateFormatSymbols.getInstance(LocalConfiguration.current.locales[0]).shortWeekdays[week % 7 + 1]
    return stringResource(R.string.automation_weekly_at, label, time)
  }
  val monthDay = day.toIntOrNull()
  if (weekday == "*" && fixedCronTimeField.matches(day) && monthDay != null && monthDay in 1..31) {
    return stringResource(R.string.automation_monthly_at, monthDay, time)
  }
  return custom
}

@Composable
internal fun automationFooterScheduleLabel(item: AutomationSummary): String {
  val base = automationScheduleLabel(item)
  val nextAt = item.nextRunAtMs?.takeIf { item.enabled } ?: return base
  val shortClock = formatAutomationShortClock(nextAt)
  return if (base.contains(shortClock)) base else "$base · $shortClock"
}

internal fun formatAutomationTime(time: Long): String = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(time))

internal fun formatAutomationShortClock(time: Long): String =
  SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(time))

@Composable
internal fun AutomationHeaderFilterButton(
  items: List<AutomationSummary>,
  filter: String,
  onFilter: (String) -> Unit,
  onOpenMenu: () -> Unit = {},
  modifier: Modifier = Modifier,
) {
  var filterOpen by remember { mutableStateOf(false) }
  val visibleItems = remember(items) { visibleUserAutomations(items) }
  val scheme = MaterialTheme.colorScheme
  val filterActive = filter != "all"
  val options = listOf(
    "all" to R.string.progress_filter_all,
    "enabled" to R.string.automation_status_active,
    "attention" to R.string.automation_attention,
    "paused" to R.string.automation_paused,
  )
  Box(modifier = modifier) {
    Surface(
      shape = CircleShape,
      color = if (filterActive) scheme.primaryContainer else floatingPillSurfaceColor(scheme),
      modifier = Modifier.size(XopcDesignTokens.ButtonHeightMd),
    ) {
      IconButton(
        onClick = {
          onOpenMenu()
          filterOpen = true
        },
        modifier = Modifier
          .size(XopcDesignTokens.ButtonHeightMd)
          .testTag("automation-filter-button"),
      ) {
        ActionIcon(
          R.drawable.action_filter_lines,
          contentDescription = stringResource(R.string.automation_filter),
          color = if (filterActive) scheme.onPrimaryContainer else scheme.onSurface,
          size = XopcDesignTokens.IconHeader,
        )
      }
    }
    XopcDropdownMenu(
      expanded = filterOpen,
      onDismissRequest = { filterOpen = false },
      offset = DpOffset(0.dp, 8.dp),
      modifier = Modifier.widthIn(min = 210.dp).testTag("automation-filter-menu"),
    ) {
      options.forEach { (key, labelRes) ->
        val isSelected = filter == key
        val count = if (key == "all") visibleItems.size else visibleItems.count { automationMatchesFilter(it, key) }
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.RadioButton) {
              filterOpen = false
              onFilter(key)
            }
            .semantics { selected = isSelected }
            .testTag("automation-filter-$key")
            .padding(horizontal = 16.dp, vertical = 11.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Box(
            modifier = Modifier.width(18.dp),
            contentAlignment = Alignment.Center,
          ) {
            if (isSelected) {
              ActionIcon(R.drawable.action_check, color = scheme.primary, size = 16.dp)
            }
          }
          Text(
            text = stringResource(labelRes),
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
            color = scheme.onSurface,
            modifier = Modifier.weight(1f),
          )
          Text(
            text = count.toString(),
            style = MaterialTheme.typography.labelMedium,
            color = scheme.onSurfaceVariant,
          )
        }
      }
    }
  }
}

@Composable
internal fun AutomationsTabScreen(
  state: AutomationUiState,
  gatewayId: String?,
  insets: PaddingValues,
  bottomChromeInset: Dp,
  isRootTab: Boolean = true,
  isTabActive: Boolean = true,
  onSearchOpenChange: (Boolean) -> Unit = {},
  searchDismissRevision: Int = 0,
  scrollToTopRevision: Int = 0,
  sidebarGesture: Modifier = Modifier,
  onOpenSidebar: () -> Unit = {},
  onBack: (() -> Unit)? = null,
  onRefresh: () -> Unit,
  onOpen: (String) -> Unit,
  onEdit: (String) -> Unit,
  onRunNow: (String) -> Unit,
  onToggle: (String, String) -> Unit,
  onDelete: (String, String) -> Unit,
  onSchedule: (String) -> Unit,
) {
  val navigation = rememberNavigationPreferences()
  var filter by rememberSaveable(gatewayId) {
    mutableStateOf(navigation.selection("automation-filter", listOf("all", "enabled", "attention", "paused"), "all"))
  }
  val focusManager = LocalFocusManager.current
  val keyboard = LocalSoftwareKeyboardController.current
  var searchOpen by rememberSaveable(gatewayId) { mutableStateOf(false) }
  var searchActive by rememberSaveable(gatewayId) { mutableStateOf(false) }
  var searchResetRevision by rememberSaveable(gatewayId) { mutableStateOf(0) }
  val latestOnSearchOpenChange by rememberUpdatedState(onSearchOpenChange)
  LaunchedEffect(searchDismissRevision) {
    if (searchDismissRevision > 0 && searchOpen) {
      focusManager.clearFocus(force = true)
      keyboard?.hide()
      searchOpen = false
    }
  }
  LaunchedEffect(isTabActive) {
    if (!isTabActive && searchOpen) {
      focusManager.clearFocus(force = true)
      keyboard?.hide()
      searchOpen = false
      latestOnSearchOpenChange(false)
    }
  }
  LaunchedEffect(searchOpen, isTabActive) {
    if (isTabActive) latestOnSearchOpenChange(searchOpen)
  }
  DisposableEffect(Unit) {
    onDispose { latestOnSearchOpenChange(false) }
  }
  BackHandler(enabled = isTabActive && (searchOpen || searchActive)) {
    if (searchOpen) {
      focusManager.clearFocus(force = true)
      keyboard?.hide()
      searchOpen = false
    } else {
      searchResetRevision++
    }
  }
  fun updateFilter(next: String) {
    filter = next
    navigation.rememberSelection("automation-filter", next)
  }
  val effectiveBottomInset = resolveBottomDockInset(isRootTab, searchOpen, bottomChromeInset)
  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().padding(insets).then(sidebarGesture),
    header = {
      XopcPageHeader(
        backTag = if (isRootTab) "automations-header-sidebar" else "automations-header-back",
        onBack = if (isRootTab) onOpenSidebar else (onBack ?: onOpenSidebar),
        title = stringResource(R.string.progress_automations),
        leadingContent = if (isRootTab) {
          { PageSidebarButton("automations-header-sidebar", onOpenSidebar) }
        } else null,
        modifier = Modifier.testTag("automations-header"),
      ) {
        AutomationHeaderFilterButton(
          items = state.items,
          filter = filter,
          onFilter = ::updateFilter,
          onOpenMenu = {
            if (searchOpen) {
              focusManager.clearFocus(force = true)
              keyboard?.hide()
              searchOpen = false
            }
          },
        )
      }
    },
  ) {
    AutomationListContent(
      state = state,
      gatewayId = gatewayId,
      onRefresh = onRefresh,
      onOpen = onOpen,
      searchOpen = searchOpen,
      filter = filter,
      onFilter = ::updateFilter,
      onEdit = onEdit,
      onRunNow = onRunNow,
      onToggle = onToggle,
      onDelete = onDelete,
      onSearchOpenChange = { searchOpen = it },
      searchResetRevision = searchResetRevision,
      onSearchActiveChange = { searchActive = it },
      bottomInset = effectiveBottomInset,
      hasTabBarBelow = isRootTab,
      bottomContentPadding = BOTTOM_SEARCH_CLEARANCE + effectiveBottomInset + 16.dp,
      scrollToTopRevision = scrollToTopRevision,
      onSchedule = onSchedule,
    )
  }
}

@Composable
internal fun AutomationListContent(
  state: AutomationUiState,
  gatewayId: String?,
  onRefresh: () -> Unit,
  onOpen: (String) -> Unit,
  searchOpen: Boolean,
  filter: String = "all",
  onFilter: (String) -> Unit = {},
  onEdit: (String) -> Unit = {},
  onRunNow: (String) -> Unit = {},
  onToggle: (String, String) -> Unit = { _, _ -> },
  onDelete: (String, String) -> Unit = { _, _ -> },
  onSearchOpenChange: (Boolean) -> Unit = {},
  searchResetRevision: Int = 0,
  onSearchActiveChange: (Boolean) -> Unit = {},
  dockSearchQuery: String? = null,
  bottomInset: Dp = 0.dp,
  hasTabBarBelow: Boolean = false,
  bottomContentPadding: Dp = BOTTOM_SEARCH_CLEARANCE + bottomInset + 16.dp,
  scrollToTopRevision: Int = 0,
  onSchedule: (String) -> Unit = {},
) {
  val focusManager = LocalFocusManager.current
  val keyboard = LocalSoftwareKeyboardController.current
  var search by rememberSaveable(gatewayId) { mutableStateOf("") }
  LaunchedEffect(searchResetRevision) {
    if (searchResetRevision > 0) search = ""
  }
  LaunchedEffect(search) {
    onSearchActiveChange(search.isNotBlank())
  }
  val query = (dockSearchQuery ?: search).trim()
  val listState = rememberLazyListState()
  val motionAllowed = rememberMotionAllowed()
  LaunchedEffect(scrollToTopRevision) {
    if (scrollToTopRevision > 0) {
      if (motionAllowed) listState.animateScrollToItem(0) else listState.scrollToItem(0)
    }
  }
  val visibleItems = remember(state.items) { visibleUserAutomations(state.items) }
  val previewsById = remember(visibleItems) {
    visibleItems.associate { it.id to sanitizeAutomationPreview(it.description, it.instruction) }
  }
  val shown = remember(visibleItems, previewsById, query, filter) {
    visibleItems.filter { item ->
      if (!automationMatchesFilter(item, filter)) return@filter false
      if (query.isEmpty()) return@filter true
      val preview = previewsById[item.id].orEmpty()
      item.name.contains(query, ignoreCase = true) ||
        preview.contains(query, ignoreCase = true) ||
        item.instruction.contains(query, ignoreCase = true)
    }
  }
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  val dismissSearch = {
    if (searchOpen) {
      focusManager.clearFocus(force = true)
      keyboard?.hide()
      onSearchOpenChange(false)
    }
  }
  Box(modifier = Modifier.fillMaxSize()) {
    XopcPullToRefreshBox(
      isRefreshing = state.listLoading && visibleItems.isNotEmpty(),
      onRefresh = onRefresh,
      modifier = Modifier.fillMaxSize(),
    ) {
      LazyColumn(
        state = listState,
        modifier = Modifier
          .fillMaxSize()
          .padding(horizontal = XopcDesignTokens.PagePaddingX),
        verticalArrangement = Arrangement.spacedBy(12.dp),
        contentPadding = PaddingValues(top = headerTopPadding + 4.dp, bottom = bottomContentPadding),
      ) {
        if (!searchOpen && query.isNotEmpty() && dockSearchQuery == null) {
          item(key = "automation-active-search") {
            ActiveSearchChip(
              query = query,
              onEdit = { onSearchOpenChange(true) },
              onClear = { search = "" },
              chipTag = "automation-active-search-chip",
              clearTag = "automation-active-search-clear",
            )
          }
        }
        if (state.listLoading && visibleItems.isEmpty()) {
          item(key = "automation-loading") {
            XopcListSkeleton(modifier = Modifier.testTag("automation-list-loading"), rows = 4)
          }
        }
        if (state.listError) {
          item(key = "automation-error") {
            XopcErrorState(
              message = stringResource(R.string.progress_load_failed),
              retryLabel = stringResource(R.string.progress_refresh),
              onRetry = onRefresh,
              retryTag = "automation-list-retry",
            )
          }
        }
        if (state.actionError || state.deleteError) {
          item(key = "automation-action-error") {
            XopcInlineBanner(
              message = stringResource(if (state.deleteError) R.string.automation_delete_error else R.string.automation_action_error),
              tone = XopcBannerTone.Danger,
            )
          }
        }
        items(shown, key = { it.id }) { item ->
          AutomationTaskCard(
            item = item,
            preview = previewsById[item.id].orEmpty(),
            busy = state.actionBusy || state.deleteBusy,
            onOpen = {
              dismissSearch()
              onOpen(item.id)
            },
            onRunNow = {
              dismissSearch()
              onRunNow(item.id)
            },
            onEdit = {
              dismissSearch()
              onEdit(item.id)
            },
            onToggle = onToggle,
            onDelete = onDelete,
          )
        }
        if (state.listLoaded && !state.listError) {
          if (filter == "all" && query.isBlank() && visibleItems.isEmpty()) {
            item(key = "automation-empty") {
              AutomationEmptyNotice()
            }
          } else if (shown.isEmpty()) {
            item(key = "automation-no-matches") {
              XopcEmptyState(
                message = stringResource(R.string.progress_no_matches),
                actionLabel = stringResource(R.string.clear_filters),
                onAction = {
                  dismissSearch()
                  search = ""
                  onFilter("all")
                },
              )
            }
          }
        }
        if (query.isEmpty() && (!state.listLoading || visibleItems.isNotEmpty())) {
          item(key = "automation-starters") {
            AutomationStarterSection(
              projectScoped = false,
              onSelect = { prompt ->
                dismissSearch()
                onSchedule(prompt)
              },
            )
          }
        }
      }
    }
    if (dockSearchQuery == null) {
      BottomActionSearchBar(
        label = stringResource(R.string.automation_search),
        expanded = searchOpen,
        query = search,
        onOpen = { onSearchOpenChange(true) },
        onChange = { search = it },
        onCollapse = {
          focusManager.clearFocus(force = true)
          keyboard?.hide()
          if (search.isBlank()) search = ""
          onSearchOpenChange(false)
        },
        onClose = {
          focusManager.clearFocus(force = true)
          keyboard?.hide()
          search = ""
          onSearchOpenChange(false)
        },
        bottomInset = bottomInset,
        hasTabBarBelow = hasTabBarBelow,
        searchButtonTag = "automation-open-search",
        inputTag = "automation-search",
        clearTag = "automation-search-clear",
        closeButtonTag = "automation-open-search-close",
        modifier = Modifier.align(Alignment.BottomCenter),
      ) {
        Surface(
          modifier = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT),
          shape = CircleShape,
          color = floatingPillSurfaceColor(MaterialTheme.colorScheme),
        ) {
          Box(Modifier.padding(4.dp), contentAlignment = Alignment.Center) {
            DockCreateButton(
              label = stringResource(R.string.automation_new_short),
              tag = "automation-create",
              enabled = !state.actionBusy && !state.deleteBusy,
            ) {
              dismissSearch()
              onSchedule("")
            }
          }
        }
      }
    }
  }
}

@Composable
private fun AutomationEmptyNotice() {
  val scheme = MaterialTheme.colorScheme
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = 20.dp, vertical = 28.dp)
      .testTag("automation-empty-state"),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Box(
      modifier = Modifier
        .size(48.dp)
        .clip(themedCorners(16))
        .background(scheme.surface),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        painter = painterResource(R.drawable.action_clock),
        contentDescription = null,
        modifier = Modifier.size(22.dp),
        tint = scheme.onSurfaceVariant,
      )
    }
    Text(
      text = stringResource(R.string.automation_empty_title),
      style = MaterialTheme.typography.titleMedium,
      fontWeight = FontWeight.SemiBold,
      color = scheme.onSurface,
      textAlign = TextAlign.Center,
    )
    Text(
      text = stringResource(R.string.automation_empty_desc),
      style = MaterialTheme.typography.bodySmall,
      color = scheme.onSurfaceVariant,
      textAlign = TextAlign.Center,
    )
  }
}

@Composable
private fun AutomationTaskCard(
  item: AutomationSummary,
  preview: String,
  busy: Boolean,
  onOpen: () -> Unit,
  onRunNow: () -> Unit,
  onEdit: () -> Unit,
  onToggle: (String, String) -> Unit,
  onDelete: (String, String) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val attention = automationNeedsAttention(item)
  val activelyRunning = !item.runningRunId.isNullOrBlank()
  val hasMenu = item.canRun || (item.updatedAtMs > 0 && (item.canEditSchedule || item.canToggle || item.canDelete))
  Card(
    onClick = onOpen,
    shape = themedCorners(20),
    colors = CardDefaults.cardColors(containerColor = scheme.surface),
    modifier = Modifier
      .fillMaxWidth()
      .testTag("automation-${item.id}"),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(start = 16.dp, end = 14.dp, top = 12.dp, bottom = 13.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = stringResource(automationFrequencyCategoryRes(item)),
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.Medium,
          color = if (item.enabled) scheme.primary else scheme.onSurfaceVariant,
          maxLines = 1,
        )
        if (hasMenu) {
          AutomationCardMenu(
            item = item,
            busy = busy,
            onRunNow = onRunNow,
            onEdit = onEdit,
            onToggle = onToggle,
            onDelete = onDelete,
          )
        }
      }
      Text(
        text = item.name,
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.SemiBold,
        color = scheme.onSurface,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.padding(top = 2.dp, end = 4.dp),
      )
      if (preview.isNotBlank()) {
        Text(
          text = preview,
          style = MaterialTheme.typography.bodySmall,
          color = scheme.onSurfaceVariant,
          maxLines = 3,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier
            .padding(top = 6.dp, end = 4.dp)
            .testTag("automation-preview-${item.id}"),
        )
      }
      HorizontalDivider(
        color = scheme.outlineVariant.copy(alpha = 0.5f),
        modifier = Modifier.padding(top = 12.dp, bottom = 9.dp),
      )
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = automationFooterScheduleLabel(item),
          style = MaterialTheme.typography.bodySmall,
          color = scheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f).padding(end = 8.dp),
        )
        when {
          activelyRunning -> Text(
            text = stringResource(R.string.automation_status_running),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Medium,
            color = scheme.primary,
            maxLines = 1,
          )
          attention -> Text(
            text = "● ${stringResource(R.string.automation_attention)}",
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Medium,
            color = scheme.error,
            maxLines = 1,
          )
          item.enabled -> Text(
            text = stringResource(R.string.automation_status_active),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Medium,
            color = scheme.onSurfaceVariant,
            maxLines = 1,
          )
          isCompletedOneTimeAutomation(item) -> Text(
            text = stringResource(R.string.automation_status_completed),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Medium,
            color = scheme.onSurfaceVariant.copy(alpha = 0.65f),
            maxLines = 1,
          )
          else -> Text(
            text = stringResource(R.string.automation_paused),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Medium,
            color = scheme.onSurfaceVariant.copy(alpha = 0.65f),
            maxLines = 1,
          )
        }
      }
    }
  }
}

@Composable
private fun AutomationCardMenu(
  item: AutomationSummary,
  busy: Boolean,
  onRunNow: () -> Unit,
  onEdit: () -> Unit,
  onToggle: (String, String) -> Unit,
  onDelete: (String, String) -> Unit,
) {
  var open by rememberSaveable(item.id) { mutableStateOf(false) }
  var confirming by rememberSaveable(item.id) { mutableStateOf(false) }
  val deleteKey = rememberSaveable(item.id, item.updatedAtMs) { UUID.randomUUID().toString() }
  Box {
    IconButton(
      onClick = { open = true },
      enabled = !busy,
      modifier = Modifier
        .size(30.dp)
        .testTag("automation-card-menu-${item.id}"),
    ) {
      ActionIcon(
        R.drawable.action_more_horizontal,
        contentDescription = stringResource(R.string.automation_more),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        size = 18.dp,
      )
    }
    XopcDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
      if (item.canRun) {
        DropdownMenuItem(
          text = { Text(stringResource(R.string.automation_run_now)) },
          modifier = Modifier.testTag("automation-card-run"),
          onClick = {
            open = false
            onRunNow()
          },
        )
      }
      DropdownMenuItem(
        text = { Text(stringResource(R.string.automation_edit)) },
        modifier = Modifier.testTag("automation-card-edit"),
        onClick = {
          open = false
          onEdit()
        },
      )
      if (item.canToggle && item.updatedAtMs > 0) {
        DropdownMenuItem(
          text = {
            Text(stringResource(if (item.enabled) R.string.automation_pause_task else R.string.automation_resume_task))
          },
          modifier = Modifier.testTag("automation-card-toggle"),
          onClick = {
            open = false
            onToggle(item.id, if (item.enabled) "pause" else "resume")
          },
        )
      }
      if (item.canDelete && item.updatedAtMs > 0) {
        XopcMenuDangerSeparator()
        DropdownMenuItem(
          text = { Text(stringResource(R.string.automation_delete), color = MaterialTheme.colorScheme.error) },
          modifier = Modifier.testTag("automation-card-delete"),
          onClick = {
            open = false
            confirming = true
          },
        )
      }
    }
  }
  if (confirming) {
    XopcConfirmDialog(
      onDismiss = { confirming = false },
      onConfirm = {
        confirming = false
        onDelete(item.id, deleteKey)
      },
      title = stringResource(R.string.automation_delete),
      message = stringResource(R.string.automation_delete_confirm),
      confirmLabel = stringResource(R.string.progress_confirm),
      destructive = true,
      confirmTag = "automation-card-delete-confirm",
    )
  }
}
