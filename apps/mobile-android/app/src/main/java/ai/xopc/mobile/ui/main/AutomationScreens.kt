package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.AutomationRunSummary
import ai.xopc.mobile.gateway.AutomationSummary
import ai.xopc.mobile.theme.themedCorners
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.IconButton
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.DateFormat
import java.util.Date
import java.util.UUID

internal fun automationMatchesFilter(item: AutomationSummary, filter: String): Boolean = when (filter) {
  "enabled" -> item.enabled
  "paused" -> !item.enabled
  "attention" -> item.lastRunStatus in setOf("failed", "timeout", "timed_out")
  else -> true
}

@Composable
internal fun AutomationFilterMenuButton(
  items: List<AutomationSummary>,
  filter: String,
  onFilter: (String) -> Unit,
  modifier: Modifier = Modifier,
) {
  var open by remember { mutableStateOf(false) }
  val scheme = MaterialTheme.colorScheme
  val active = filter != "all"
  val options = listOf(
    "all" to R.string.progress_filter_all,
    "enabled" to R.string.automation_enabled,
    "paused" to R.string.automation_paused,
    "attention" to R.string.automation_attention,
  )
  Box(modifier = modifier) {
    XopcHeaderIconButton(
      onClick = { open = true },
      accent = active,
      modifier = Modifier.testTag("automation-filter-button"),
    ) {
      ActionIcon(
        R.drawable.action_filter_lines,
        contentDescription = stringResource(R.string.automation_filter),
        color = if (active) scheme.primary else scheme.onSurface,
        size = XopcDesignTokens.IconHeader,
      )
    }
    DropdownMenu(
      expanded = open,
      onDismissRequest = { open = false },
      offset = DpOffset(0.dp, 8.dp),
      shape = themedCorners(22),
      containerColor = scheme.surfaceContainerHigh,
      modifier = Modifier.widthIn(min = 216.dp).testTag("automation-filter-menu"),
    ) {
      options.forEach { (key, labelRes) ->
        val isSelected = filter == key
        val count = if (key == "all") null else items.count { automationMatchesFilter(it, key) }
        val subtitle = count?.let {
          if (it == 0) stringResource(R.string.automation_filter_empty)
          else pluralStringResource(R.plurals.automation_filter_count, it, it)
        }
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.RadioButton) {
              open = false
              onFilter(key)
            }
            .semantics { selected = isSelected }
            .testTag("automation-filter-$key")
            .padding(horizontal = 18.dp, vertical = 12.dp),
          verticalAlignment = Alignment.Top,
          horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          Box(
            modifier = Modifier.width(20.dp).height(22.dp),
            contentAlignment = Alignment.Center,
          ) {
            if (isSelected) {
              ActionIcon(R.drawable.action_check, color = scheme.onSurface, size = 18.dp)
            }
          }
          Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = stringResource(labelRes),
              style = MaterialTheme.typography.titleMedium,
              fontWeight = FontWeight.Medium,
              color = scheme.onSurface,
            )
            if (subtitle != null) {
              Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurfaceVariant,
              )
            }
          }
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
  dockSearchQuery: String,
  scrollToTopRevision: Int,
  sidebarGesture: Modifier,
  onOpenSidebar: () -> Unit,
  onRefresh: () -> Unit,
  onOpen: (String) -> Unit,
  onEdit: (String) -> Unit,
  onToggle: (String, String) -> Unit,
  onDelete: (String, String) -> Unit,
  onSchedule: (String) -> Unit,
) {
  val navigation = rememberNavigationPreferences()
  var filter by rememberSaveable(gatewayId) {
    mutableStateOf(navigation.selection("automation-filter", listOf("all", "enabled", "paused", "attention"), "all"))
  }
  fun updateFilter(next: String) {
    filter = next
    navigation.rememberSelection("automation-filter", next)
  }
  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().padding(insets).then(sidebarGesture),
    header = {
      XopcPageHeader(
        backTag = "automations-header-sidebar",
        onBack = onOpenSidebar,
        title = stringResource(R.string.progress_automations),
        plainTitle = true,
        leadingContent = {
          MoreHeaderButton(R.drawable.action_menu, R.string.chat_open_drawer, "automations-header-sidebar", onOpenSidebar)
        },
        modifier = Modifier.testTag("automations-header"),
      ) {
        AutomationFilterMenuButton(state.items, filter, ::updateFilter)
        XopcHeaderIconButton(
          onClick = { onSchedule("") },
          accent = true,
          modifier = Modifier.testTag("automation-create"),
        ) {
          ActionIcon(
            R.drawable.action_add,
            contentDescription = stringResource(R.string.automation_new),
            color = MaterialTheme.colorScheme.primary,
            size = XopcDesignTokens.IconHeader,
          )
        }
      }
    },
  ) {
    AutomationListContent(
      state = state,
      gatewayId = gatewayId,
      onRefresh = onRefresh,
      onOpen = onOpen,
      searchOpen = false,
      filter = filter,
      onFilter = ::updateFilter,
      onEdit = onEdit,
      onToggle = onToggle,
      onDelete = onDelete,
      dockSearchQuery = dockSearchQuery,
      bottomContentPadding = bottomChromeInset + 16.dp,
      scrollToTopRevision = scrollToTopRevision,
      onSchedule = onSchedule,
    )
  }
}

@Composable
internal fun AutomationListContent(state: AutomationUiState, gatewayId: String?,
  onRefresh: () -> Unit, onOpen: (String) -> Unit, searchOpen: Boolean, filter: String = "all", onFilter: (String) -> Unit = {},
  onEdit: (String) -> Unit = {}, onToggle: (String, String) -> Unit = { _, _ -> },
  onDelete: (String, String) -> Unit = { _, _ -> },
  onSearchOpenChange: (Boolean) -> Unit = {},
  searchResetRevision: Int = 0,
  onSearchActiveChange: (Boolean) -> Unit = {},
  dockSearchQuery: String? = null,
  bottomContentPadding: Dp = BOTTOM_SEARCH_CLEARANCE,
  scrollToTopRevision: Int = 0,
  onSchedule: (String) -> Unit = {}) {
  var search by rememberSaveable(gatewayId) { mutableStateOf("") }
  LaunchedEffect(searchResetRevision) {
    if (searchResetRevision > 0) search = ""
  }
  LaunchedEffect(search) {
    onSearchActiveChange(search.isNotBlank())
  }
  val query = (dockSearchQuery ?: search).trim()
  var ideasOpen by rememberSaveable(gatewayId) { mutableStateOf(false) }
  val listState = rememberLazyListState()
  val motionAllowed = rememberMotionAllowed()
  LaunchedEffect(scrollToTopRevision) {
    if (scrollToTopRevision > 0) {
      if (motionAllowed) listState.animateScrollToItem(0) else listState.scrollToItem(0)
    }
  }
  val shown = state.items.filter { item ->
    item.name.contains(query, ignoreCase = true) && automationMatchesFilter(item, filter)
  }
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  Box(modifier = Modifier.fillMaxSize()) {
    LazyColumn(
      state = listState,
      modifier = Modifier.fillMaxSize().padding(horizontal = XopcDesignTokens.PagePaddingX),
      verticalArrangement = Arrangement.spacedBy(8.dp),
      contentPadding = PaddingValues(top = headerTopPadding, bottom = bottomContentPadding),
    ) {
      if (state.listLoading && state.items.isEmpty()) item {
        XopcListSkeleton(modifier = Modifier.testTag("automation-list-loading"), rows = 4)
      }
      if (state.listError) item {
        XopcErrorState(
          message = stringResource(R.string.progress_load_failed),
          retryLabel = stringResource(R.string.progress_refresh),
          onRetry = onRefresh,
          retryTag = "automation-list-retry",
        )
      }
      if (state.actionError || state.deleteError) item {
        XopcInlineBanner(
          message = stringResource(if (state.deleteError) R.string.automation_delete_error else R.string.automation_action_error),
          tone = XopcBannerTone.Danger,
        )
      }
      items(shown, key = { it.id }) { item ->
        AutomationCard(item, onOpen, onEdit, onToggle, onDelete, state.actionBusy || state.deleteBusy)
      }
      if (state.listLoaded && !state.listError) {
        if (filter == "all" && query.isBlank()) item {
          if (state.items.isNotEmpty()) {
            TextButton(onClick = { ideasOpen = !ideasOpen }, modifier = Modifier.testTag("automation-ideas-toggle")) {
              Text(stringResource(R.string.automation_ideas_title))
              ActionIcon(R.drawable.action_chevron_down, modifier = Modifier.rotate(if (ideasOpen) 180f else 0f), size = 14.dp)
            }
          }
          if (state.items.isEmpty() || ideasOpen) AutomationIdeas(showIntro = state.items.isEmpty(), showHeading = state.items.isEmpty(), onSelect = onSchedule)
        } else if (shown.isEmpty()) item {
          XopcEmptyState(message = stringResource(R.string.progress_no_matches),
            actionLabel = stringResource(R.string.clear_filters), onAction = { search = ""; onFilter("all") })
        }
      }
    }
    if (dockSearchQuery == null) {
      PageBottomSearchBar(
        label = stringResource(R.string.automation_search),
        expanded = searchOpen,
        query = search,
        onOpen = { onSearchOpenChange(true) },
        onChange = { search = it },
        onCollapse = {
          if (search.isBlank()) search = ""
          onSearchOpenChange(false)
        },
        onClose = {
          search = ""
          onSearchOpenChange(false)
        },
        openTag = "automation-open-search",
        inputTag = "automation-search",
        clearTag = "automation-search-clear",
        closeTag = "automation-open-search-close",
        modifier = Modifier.align(Alignment.BottomCenter),
      )
    }
  }
}

@Composable
internal fun AutomationEditContent(item: AutomationSummary, name: String, onNameChange: (String) -> Unit,
  instruction: String, onInstructionChange: (String) -> Unit, cron: String,
  onCronChange: (String) -> Unit, busy: Boolean, error: Boolean, onSave: () -> Unit) {
  val valid = name.trim().isNotEmpty() && name.trim().length <= 200 &&
    instruction.trim().isNotEmpty() && instruction.trim().length <= 50000 &&
    cron.trim().isNotEmpty() && cron.trim().length <= 256
  val changed = name != item.name || instruction != item.instruction || cron != item.schedule
  var advancedSchedule by rememberSaveable(item.id) { mutableStateOf(false) }
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(top = headerTopPadding, bottom = 16.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp)) {
    OutlinedTextField(name, { onNameChange(it.take(200)) },
      label = { Text(stringResource(R.string.automation_name)) }, readOnly = !item.canEditDetails,
      singleLine = true, modifier = Modifier.fillMaxWidth().testTag("automation-edit-name"))
    OutlinedTextField(instruction, { onInstructionChange(it.take(50000)) },
      label = { Text(stringResource(R.string.automation_instruction)) }, readOnly = !item.canEditDetails,
      minLines = 4, modifier = Modifier.fillMaxWidth().testTag("automation-edit-instruction"))
    Text(automationScheduleLabel(item.copy(schedule = cron)), style = MaterialTheme.typography.bodyLarge)
    TextButton(onClick = { advancedSchedule = !advancedSchedule },
      modifier = Modifier.testTag("automation-edit-advanced")) {
      Text(stringResource(R.string.automation_advanced_schedule))
    }
    if (advancedSchedule) OutlinedTextField(cron, { onCronChange(it.take(256)) },
      label = { Text(stringResource(R.string.automation_cron)) },
      singleLine = true, modifier = Modifier.fillMaxWidth().testTag("automation-edit-cron"))
    if (!item.canEditDetails) Text(stringResource(R.string.automation_managed_schedule_only),
      style = MaterialTheme.typography.bodySmall)
    if (error) Text(stringResource(R.string.automation_edit_error),
      color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag("automation-edit-error"))
    Button(onClick = onSave, enabled = valid && changed && !busy,
      modifier = Modifier.fillMaxWidth().testTag("automation-edit-save")) {
      Text(stringResource(R.string.automation_save))
    }
  }
}

private val fixedCronTimeField = Regex("[0-9]{1,2}")
private val cronWhitespace = Regex("""\s+""")

@Composable
private fun automationScheduleLabel(item: AutomationSummary): String {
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
private fun AutomationCard(item: AutomationSummary, onOpen: (String) -> Unit, onEdit: (String) -> Unit,
  onToggle: (String, String) -> Unit, onDelete: (String, String) -> Unit, busy: Boolean) {
  Box(Modifier.fillMaxWidth()) {
    Card(onClick = { onOpen(item.id) }, shape = themedCorners(18),
      colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
      modifier = Modifier.fillMaxWidth().testTag("automation-${item.id}")) {
      Row(Modifier.padding(start = 14.dp, end = 48.dp, top = 12.dp, bottom = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
        XopcListGlyph(R.drawable.action_clock)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
          Text(item.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Medium,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
          Text(automationScheduleLabel(item), maxLines = 1, overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
          Text(stringResource(if (item.enabled) R.string.automation_enabled else R.string.automation_paused),
            style = MaterialTheme.typography.labelMedium, color = if (item.enabled) MaterialTheme.colorScheme.primary
              else MaterialTheme.colorScheme.onSurfaceVariant)
          item.nextRunAtMs?.takeIf { item.enabled }?.let {
            Text(stringResource(R.string.automation_next_run, formatAutomationTime(it)),
              style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
        }
      }
    }
    if (item.updatedAtMs > 0 && (item.canEditSchedule || item.canToggle || item.canDelete)) {
      Box(Modifier.align(Alignment.TopEnd).padding(4.dp)) {
        AutomationCardMenu(item, busy, onEdit, onToggle, onDelete)
      }
    }
  }
}

@Composable
private fun AutomationCardMenu(item: AutomationSummary, busy: Boolean, onEdit: (String) -> Unit,
  onToggle: (String, String) -> Unit, onDelete: (String, String) -> Unit) {
  var open by rememberSaveable(item.id) { mutableStateOf(false) }
  var confirming by rememberSaveable(item.id) { mutableStateOf(false) }
  val deleteKey = rememberSaveable(item.id, item.updatedAtMs) { UUID.randomUUID().toString() }
  Box {
    IconButton(onClick = { open = true }, enabled = !busy, modifier = Modifier.testTag("automation-card-menu-${item.id}")) {
      ActionIcon(R.drawable.action_more_horizontal, contentDescription = stringResource(R.string.automation_more))
    }
    DropdownMenu(open, { open = false }, shape = themedCorners(18)) {
      if (item.canEditSchedule) DropdownMenuItem(text = { Text(stringResource(R.string.automation_edit)) },
        modifier = Modifier.testTag("automation-card-edit"), onClick = { open = false; onEdit(item.id) })
      if (item.canToggle) DropdownMenuItem(text = {
        Text(stringResource(if (item.enabled) R.string.automation_pause else R.string.automation_resume))
      }, modifier = Modifier.testTag("automation-card-toggle"),
        onClick = { open = false; onToggle(item.id, if (item.enabled) "pause" else "resume") })
      if (item.canDelete) DropdownMenuItem(text = {
        Text(stringResource(R.string.automation_delete), color = MaterialTheme.colorScheme.error)
      }, modifier = Modifier.testTag("automation-card-delete"), onClick = { open = false; confirming = true })
    }
  }
  if (confirming) XopcConfirmDialog(
    onDismiss = { confirming = false },
    onConfirm = { confirming = false; onDelete(item.id, deleteKey) },
    title = stringResource(R.string.automation_delete),
    message = stringResource(R.string.automation_delete_confirm),
    confirmLabel = stringResource(R.string.progress_confirm),
    destructive = true,
    confirmTag = "automation-card-delete-confirm",
  )
}

@Composable
internal fun AutomationDetailContent(state: AutomationUiState,
  onRetry: () -> Unit, onOpenRun: (String) -> Unit, onAction: (String) -> Unit = {},
  onEdit: () -> Unit = {}, onDelete: (String) -> Unit = {}) {
  val item = state.detail.takeIf { it?.id == state.selectedId }
  var expanded by rememberSaveable(state.selectedId) { mutableStateOf(false) }
  var confirmRun by rememberSaveable(state.selectedId) { mutableStateOf(false) }
  var confirmDelete by rememberSaveable(state.selectedId) { mutableStateOf(false) }
  val deleteKey = rememberSaveable(state.selectedId) { UUID.randomUUID().toString() }
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  LazyColumn(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(12.dp),
    contentPadding = PaddingValues(top = headerTopPadding, bottom = 20.dp)) {
    if (state.detailLoading && item == null) item {
      BrandLoadingPanel(modifier = Modifier.testTag("automation-detail-loading"))
    }
    if (state.detailError) item { OutlinedButton(onClick = onRetry,
      modifier = Modifier.testTag("automation-detail-retry")) { Text(stringResource(R.string.progress_load_failed)) } }
    if (state.actionError) item { Text(stringResource(R.string.automation_action_error),
      color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag("automation-action-error")) }
    if (state.deleteError) item { Text(stringResource(R.string.automation_delete_error),
      color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag("automation-delete-error")) }
    if (item != null) {
      item {
        Card(
          modifier = Modifier.fillMaxWidth(),
          shape = themedCorners(18),
          colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        ) {
          Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(if (item.enabled) R.string.automation_enabled else R.string.automation_paused),
              color = MaterialTheme.colorScheme.primary)
            if (item.description.isNotBlank()) Text(item.description)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              if (item.canRun) Button(onClick = { confirmRun = true }, enabled = !state.actionBusy,
                modifier = Modifier.weight(1f).testTag("automation-run-now")) {
                Text(stringResource(R.string.automation_run_now))
              }
              if (item.canToggle && item.updatedAtMs > 0) OutlinedButton(
                onClick = { onAction(if (item.enabled) "pause" else "resume") },
                enabled = !state.actionBusy,
                modifier = Modifier.weight(1f).testTag("automation-toggle")) {
                Text(stringResource(if (item.enabled) R.string.automation_pause else R.string.automation_resume))
              }
            }
          }
        }
      }
      item { Text(stringResource(R.string.automation_definition), style = MaterialTheme.typography.titleSmall) }
      item {
        Card(
          modifier = Modifier.fillMaxWidth(),
          shape = themedCorners(18),
          colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        ) {
          Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(automationScheduleLabel(item))
            item.nextRunAtMs?.let { Text(stringResource(R.string.automation_next_run, formatAutomationTime(it))) }
            item.lastRunAtMs?.let { Text(stringResource(R.string.automation_last_run, formatAutomationTime(it))) }
            item.lastError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (item.instruction.isNotBlank()) {
              MarkdownContent(item.instruction, maxLines = if (expanded) null else 6)
              TextButton(onClick = { expanded = !expanded }, modifier = Modifier.testTag("automation-definition-toggle")) {
                Text(stringResource(if (expanded) R.string.automation_hide_definition
                  else R.string.automation_show_definition))
              }
            }
          }
        }
      }
      if (item.canEditSchedule && item.updatedAtMs > 0) item {
        OutlinedButton(onClick = onEdit, enabled = !state.actionBusy && !state.deleteBusy,
          modifier = Modifier.fillMaxWidth().testTag("automation-edit")) {
          Text(stringResource(R.string.automation_edit))
        }
      }
      item { Text(stringResource(R.string.automation_recent_runs), style = MaterialTheme.typography.titleSmall) }
      if (state.runsError) item { OutlinedButton(onClick = onRetry,
        modifier = Modifier.testTag("automation-runs-retry")) { Text(stringResource(R.string.progress_load_failed)) } }
      if (!state.detailLoading && !state.runsError && state.runs.isEmpty()) item {
        Text(stringResource(R.string.automation_no_runs))
      }
      items(state.runs, key = { it.id }) { run ->
        Card(
          onClick = { onOpenRun(run.id) },
          enabled = !state.actionBusy,
          modifier = Modifier.fillMaxWidth().testTag("automation-run-${run.id}"),
          shape = themedCorners(16),
          colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        ) {
          Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(runStatusLabel(run.status), style = MaterialTheme.typography.titleMedium)
            Text(run.error ?: run.summary.orEmpty(), maxLines = 2, overflow = TextOverflow.Ellipsis)
          }
        }
      }
      if (item.canDelete && item.updatedAtMs > 0) item {
        TextButton(onClick = { confirmDelete = true }, enabled = !state.deleteBusy && !state.actionBusy,
          modifier = Modifier.fillMaxWidth().testTag("automation-delete")) {
          Text(stringResource(R.string.automation_delete), color = MaterialTheme.colorScheme.error)
        }
      }
    }
  }
  if (confirmRun) XopcConfirmDialog(
    onDismiss = { confirmRun = false },
    onConfirm = { confirmRun = false; onAction("run") },
    title = stringResource(R.string.automation_run_now),
    message = stringResource(R.string.automation_run_confirm),
    confirmLabel = stringResource(R.string.progress_confirm),
    confirmTag = "automation-run-confirm",
  )
  if (confirmDelete) XopcConfirmDialog(
    onDismiss = { confirmDelete = false },
    onConfirm = { confirmDelete = false; onDelete(deleteKey) },
    title = stringResource(R.string.automation_delete),
    message = stringResource(R.string.automation_delete_confirm),
    confirmLabel = stringResource(R.string.progress_confirm),
    destructive = true,
    confirmTag = "automation-delete-confirm",
  )
}

@Composable
internal fun AutomationRunContent(state: AutomationUiState,
  onRetry: () -> Unit, onOpenChat: (String) -> Unit, onOpenAutomation: (String) -> Unit,
  onAction: (String) -> Unit = {}) {
  val run = state.run.takeIf { it?.id == state.selectedRunId }
  var confirmCancel by rememberSaveable(state.selectedRunId) { mutableStateOf(false) }
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  LazyColumn(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(12.dp),
    contentPadding = PaddingValues(top = headerTopPadding, bottom = 20.dp)) {
    if (state.runLoading && run == null) item {
      BrandLoadingPanel(modifier = Modifier.testTag("automation-run-loading"))
    }
    if (state.runError) item { OutlinedButton(onClick = onRetry,
      modifier = Modifier.testTag("automation-run-retry")) { Text(stringResource(R.string.progress_load_failed)) } }
    if (state.runActionError) item { Text(stringResource(R.string.automation_run_action_error),
      color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag("automation-run-action-error")) }
    if (run != null) {
      item {
        Card(
          modifier = Modifier.fillMaxWidth(),
          shape = themedCorners(18),
          colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        ) {
          Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(runStatusLabel(run.status),
              style = MaterialTheme.typography.titleLarge.copy(fontSize = 22.sp, lineHeight = 30.sp))
            (run.startedAtMs ?: run.createdAtMs)?.let { Text(formatAutomationTime(it)) }
            run.summary?.takeIf { it.isNotBlank() }?.let {
              MarkdownContent(it, modifier = Modifier.fillMaxWidth().testTag("automation-run-summary"))
            }
            run.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (run.status in setOf("queued", "running", "cancelling")) {
              OutlinedButton(onClick = { confirmCancel = true }, enabled = !state.runActionBusy,
                modifier = Modifier.fillMaxWidth().testTag("automation-cancel-run")) {
                Text(stringResource(R.string.automation_cancel_run))
              }
            } else if (run.status in setOf("failed", "timeout", "cancelled")) {
              Button(onClick = { onAction("rerun") }, enabled = !state.runActionBusy,
                modifier = Modifier.fillMaxWidth().testTag("automation-rerun")) {
                Text(stringResource(R.string.automation_rerun))
              }
            }
          }
        }
      }
      item { Text(stringResource(R.string.automation_result), style = MaterialTheme.typography.titleSmall) }
      run.conversationId?.let { conversationId -> item {
        OutlinedButton(onClick = { onOpenChat(conversationId) },
          modifier = Modifier.fillMaxWidth().testTag("automation-open-chat")) {
          Text(stringResource(R.string.automation_open_chat))
        }
      } }
      item { OutlinedButton(onClick = { onOpenAutomation(run.automationId) },
        modifier = Modifier.fillMaxWidth().testTag("automation-view-definition")) {
        Text(stringResource(R.string.automation_view_definition))
      } }
      item { Text(stringResource(R.string.automation_timeline), style = MaterialTheme.typography.titleSmall) }
      if (state.eventsError) item { OutlinedButton(onClick = onRetry,
        modifier = Modifier.testTag("automation-events-retry")) { Text(stringResource(R.string.progress_load_failed)) } }
      if (!state.runLoading && !state.eventsError && state.events.isEmpty()) item {
        Text(stringResource(R.string.automation_no_events))
      }
      items(state.events, key = { it.id }) { event ->
        Column(modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
          Text(event.message, style = MaterialTheme.typography.bodyMedium)
          event.createdAtMs?.let { Text(formatAutomationTime(it),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
      }
    }
  }
  if (confirmCancel) XopcConfirmDialog(
    onDismiss = { confirmCancel = false },
    onConfirm = { confirmCancel = false; onAction("cancel") },
    title = stringResource(R.string.automation_cancel_run),
    message = stringResource(R.string.automation_cancel_confirm),
    confirmLabel = stringResource(R.string.progress_confirm),
    destructive = true,
    confirmTag = "automation-cancel-confirm",
  )
}

private fun formatAutomationTime(time: Long): String = DateFormat.getDateTimeInstance().format(Date(time))
