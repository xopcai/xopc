package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.LocalStatusColors
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

@Composable
internal fun SidebarDisplayOptionsButton(
  display: SidebarDisplayState,
  activeProjectId: String?,
  actions: SidebarDisplayActions,
) {
  val scheme = MaterialTheme.colorScheme
  var open by remember { mutableStateOf(false) }
  var expandedSection by remember { mutableStateOf<String?>(null) }
  val visible = remember { MutableTransitionState(false) }
  visible.targetState = open
  val allCollapsed = remember(display.projectGroups, display.collapseState, activeProjectId) {
    display.projectGroups.isNotEmpty() && display.projectGroups.withIndex().all { (idx, group) ->
      SidebarPreferencesStore.isProjectCollapsed(group.project.id, idx, activeProjectId, display.collapseState)
    }
  }
  val label = stringResource(R.string.sidebar_display_options)
  val hasActiveFilter = display.archivedOnly || display.filter != SidebarSessionFilter.All
  var triggerBoundsInRoot by remember { mutableStateOf(Rect.Zero) }

  Box {
    val bgColor = when {
      hasActiveFilter -> scheme.primaryContainer
      open -> scheme.surfaceContainerHigh
      else -> scheme.background
    }
    Box(
      modifier = Modifier
        .size(44.dp)
        .onGloballyPositioned { triggerBoundsInRoot = it.boundsInRoot() }
        .clip(CircleShape)
        .background(bgColor)
        .clickable(role = Role.Button) {
          open = !open
          if (!open) expandedSection = null
        }
        .semantics { contentDescription = label }
        .testTag("chat-sidebar-display-options"),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        painterResource(R.drawable.settings_sliders),
        contentDescription = null,
        modifier = Modifier.size(21.dp),
        tint = if (hasActiveFilter) scheme.primary else scheme.onSurface,
      )
    }

    XopcFloatingMenuPopup(
      visible = visible,
      anchorBoundsInRoot = triggerBoundsInRoot,
      onDismiss = {
        open = false
        expandedSection = null
      },
      alignToEnd = true,
      menuWidth = 240.dp,
      bottomClearance = 72.dp,
    ) {
      Column(
        Modifier.padding(vertical = 6.dp).testTag("chat-sidebar-display-options-menu"),
      ) {
        ExpandableOptionHeader(
          title = stringResource(R.string.sidebar_group_by),
          value = stringResource(
            if (display.groupBy == SidebarGroupBy.Projects) R.string.sidebar_group_project
            else R.string.sidebar_group_recent,
          ),
          expanded = expandedSection == "group",
          onClick = { expandedSection = if (expandedSection == "group") null else "group" },
        )
        if (expandedSection == "group") {
          Column(Modifier.padding(start = 14.dp, end = 6.dp)) {
            OptionRadioRow(
              title = stringResource(R.string.sidebar_group_project),
              selected = display.groupBy == SidebarGroupBy.Projects,
              tag = "chat-sidebar-group-projects",
              onClick = {
                actions.onSelectGroupBy(SidebarGroupBy.Projects)
                expandedSection = null
              },
            )
            OptionRadioRow(
              title = stringResource(R.string.sidebar_group_recent),
              selected = display.groupBy == SidebarGroupBy.Recent,
              tag = "chat-sidebar-group-recent",
              onClick = {
                actions.onSelectGroupBy(SidebarGroupBy.Recent)
                expandedSection = null
              },
            )
          }
        }

        if (display.groupBy == SidebarGroupBy.Projects && !display.archivedOnly) {
          ExpandableOptionHeader(
            title = stringResource(R.string.sidebar_sort_by),
            value = stringResource(
              if (display.sortBy == SidebarSortBy.Manual) R.string.sidebar_sort_manual
              else R.string.sidebar_sort_recent,
            ),
            expanded = expandedSection == "sort",
            onClick = { expandedSection = if (expandedSection == "sort") null else "sort" },
          )
          if (expandedSection == "sort") {
            Column(Modifier.padding(start = 14.dp, end = 6.dp)) {
              OptionRadioRow(
                title = stringResource(R.string.sidebar_sort_manual),
                selected = display.sortBy == SidebarSortBy.Manual,
                tag = "chat-sidebar-sort-manual",
                onClick = {
                  actions.onSelectSortBy(SidebarSortBy.Manual)
                  expandedSection = null
                },
              )
              OptionRadioRow(
                title = stringResource(R.string.sidebar_sort_recent),
                selected = display.sortBy == SidebarSortBy.Recent,
                tag = "chat-sidebar-sort-recent",
                onClick = {
                  actions.onSelectSortBy(SidebarSortBy.Recent)
                  expandedSection = null
                },
              )
            }
          }
        }

        ExpandableOptionHeader(
          title = stringResource(R.string.sidebar_filter_by),
          value = stringResource(
            when (display.filter) {
              SidebarSessionFilter.All -> R.string.sidebar_filter_all
              SidebarSessionFilter.Chat -> R.string.sidebar_filter_chat
              SidebarSessionFilter.Automation -> R.string.sidebar_filter_automation
              SidebarSessionFilter.Channel -> R.string.sidebar_filter_channel
            },
          ),
          expanded = expandedSection == "filter",
          onClick = { expandedSection = if (expandedSection == "filter") null else "filter" },
        )
        if (expandedSection == "filter") {
          Column(Modifier.padding(start = 14.dp, end = 6.dp)) {
            OptionRadioRow(
              title = stringResource(R.string.sidebar_filter_all),
              selected = display.filter == SidebarSessionFilter.All,
              tag = "chat-sidebar-filter-all",
              onClick = {
                actions.onSelectFilter(SidebarSessionFilter.All)
                expandedSection = null
              },
            )
            OptionRadioRow(
              title = stringResource(R.string.sidebar_filter_chat),
              selected = display.filter == SidebarSessionFilter.Chat,
              tag = "chat-sidebar-filter-chat",
              onClick = {
                actions.onSelectFilter(SidebarSessionFilter.Chat)
                expandedSection = null
              },
            )
            OptionRadioRow(
              title = stringResource(R.string.sidebar_filter_automation),
              selected = display.filter == SidebarSessionFilter.Automation,
              tag = "chat-sidebar-filter-automation",
              onClick = {
                actions.onSelectFilter(SidebarSessionFilter.Automation)
                expandedSection = null
              },
            )
            OptionRadioRow(
              title = stringResource(R.string.sidebar_filter_channel),
              selected = display.filter == SidebarSessionFilter.Channel,
              tag = "chat-sidebar-filter-channel",
              onClick = {
                actions.onSelectFilter(SidebarSessionFilter.Channel)
                expandedSection = null
              },
            )
          }
        }

        val archivedLabel = stringResource(R.string.sidebar_archived_only)
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 42.dp)
            .clickable(role = Role.Switch) { actions.onToggleArchivedOnly(!display.archivedOnly) }
            .padding(horizontal = 12.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.SpaceBetween,
        ) {
          Text(
            archivedLabel,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
            color = scheme.onSurface,
          )
          XopcSwitch(
            checked = display.archivedOnly,
            onCheckedChange = { actions.onToggleArchivedOnly(it) },
            modifier = Modifier
              .testTag("chat-sidebar-archived-only")
              .semantics { contentDescription = archivedLabel },
          )
        }

        if (display.groupBy == SidebarGroupBy.Projects && !display.archivedOnly && display.projectGroups.size > 1) {
          HorizontalDivider(Modifier.padding(horizontal = 10.dp, vertical = 4.dp))
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .heightIn(min = 40.dp)
              .clickable(role = Role.Button) {
                actions.onToggleAllProjectsCollapsed(activeProjectId)
                open = false
                expandedSection = null
              }
              .padding(horizontal = 12.dp)
              .testTag("chat-sidebar-toggle-collapse-all"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(
              stringResource(if (allCollapsed) R.string.sidebar_expand_all else R.string.sidebar_collapse_all),
              style = MaterialTheme.typography.bodyMedium,
              fontWeight = FontWeight.Medium,
              color = scheme.onSurfaceVariant,
            )
          }
        }
      }
    }
  }
}

@Composable
private fun ExpandableOptionHeader(
  title: String,
  value: String,
  expanded: Boolean,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 40.dp)
      .clickable(role = Role.Button, onClick = onClick)
      .padding(horizontal = 12.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Text(
      title,
      Modifier.weight(1f),
      style = MaterialTheme.typography.bodyMedium,
      fontWeight = FontWeight.Medium,
      color = scheme.onSurface,
    )
    Text(value, style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant)
    Icon(
      painterResource(R.drawable.action_chevron_right),
      contentDescription = null,
      modifier = Modifier.size(14.dp).rotate(if (expanded) 90f else 0f),
      tint = scheme.onSurfaceVariant,
    )
  }
}

@Composable
private fun OptionRadioRow(
  title: String,
  selected: Boolean,
  tag: String,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 36.dp)
      .clip(RoundedCornerShape(8.dp))
      .clickable(role = Role.RadioButton, onClick = onClick)
      .padding(horizontal = 10.dp)
      .testTag(tag),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.SpaceBetween,
  ) {
    Text(
      title,
      style = MaterialTheme.typography.bodySmall,
      fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
      color = if (selected) scheme.onSurface else scheme.onSurfaceVariant,
    )
    if (selected) {
      Icon(
        painterResource(R.drawable.action_check_circle),
        contentDescription = null,
        modifier = Modifier.size(14.dp),
        tint = scheme.primary,
      )
    }
  }
}

@Composable
internal fun SidebarStatusDot(
  indicator: SidebarConversationIndicator,
  modifier: Modifier = Modifier,
) {
  if (indicator == SidebarConversationIndicator.None) return
  val scheme = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  when (indicator) {
    SidebarConversationIndicator.None -> Unit
    SidebarConversationIndicator.Running -> {
      val motionAllowed = rememberMotionAllowed()
      val ringProgress = if (motionAllowed) {
        val transition = rememberInfiniteTransition(label = "sidebar-running-dot")
        val animated by transition.animateFloat(
          initialValue = 0f,
          targetValue = 1f,
          animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1400, easing = LinearOutSlowInEasing),
            repeatMode = RepeatMode.Restart,
          ),
          label = "sidebar-running-ring",
        )
        animated
      } else {
        0f
      }
      Box(modifier = modifier.size(10.dp), contentAlignment = Alignment.Center) {
        Canvas(modifier = Modifier.size(10.dp)) {
          val baseRadius = 3.25.dp.toPx()
          if (motionAllowed) {
            val radius = baseRadius + baseRadius * 0.9f * ringProgress
            val alpha = (1f - ringProgress) * 0.7f
            drawCircle(
              color = scheme.primary.copy(alpha = alpha),
              radius = radius,
            )
          } else {
            drawCircle(
              color = scheme.primary.copy(alpha = 0.26f),
              radius = 5.5.dp.toPx(),
            )
          }
          drawCircle(
            color = scheme.primary,
            radius = baseRadius,
          )
        }
      }
    }
    SidebarConversationIndicator.Completed -> {
      Box(modifier = modifier.size(10.dp), contentAlignment = Alignment.Center) {
        Box(Modifier.size(7.dp).background(statusColors.success, CircleShape))
      }
    }
  }
}

@Composable
internal fun SidebarProjectHeaderRow(
  project: SidebarProjectInfo,
  isCollapsed: Boolean,
  hasActiveSession: Boolean,
  totalCount: Int,
  indicator: SidebarConversationIndicator,
  onToggle: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 38.dp)
      .clip(MaterialTheme.shapes.small)
      .clickable(role = Role.Button, onClick = onToggle)
      .padding(horizontal = 8.dp)
      .testTag("chat-sidebar-project-${project.id}"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Icon(
      painterResource(R.drawable.action_chevron_right),
      contentDescription = null,
      modifier = Modifier.size(12.dp).rotate(if (isCollapsed) 0f else 90f),
      tint = scheme.onSurfaceVariant,
    )
    Icon(
      painterResource(if (isCollapsed) R.drawable.action_folder else R.drawable.material_folder_open),
      contentDescription = null,
      modifier = Modifier.size(15.dp),
      tint = if (hasActiveSession) scheme.onSurface else scheme.onSurfaceVariant,
    )
    Text(
      project.name,
      modifier = Modifier.weight(1f),
      style = MaterialTheme.typography.labelLarge,
      fontWeight = FontWeight.SemiBold,
      color = if (hasActiveSession) scheme.onSurface else scheme.onSurfaceVariant,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
    if (project.pinnedAt != null) {
      Icon(
        painterResource(R.drawable.action_pin),
        contentDescription = null,
        modifier = Modifier.size(11.dp),
        tint = scheme.onSurfaceVariant.copy(alpha = 0.75f),
      )
    }
    if (isCollapsed) {
      if (indicator != SidebarConversationIndicator.None) {
        SidebarStatusDot(indicator = indicator)
      }
      if (totalCount > 0) {
        Text(
          totalCount.toString(),
          style = MaterialTheme.typography.labelSmall,
          color = scheme.onSurfaceVariant,
        )
      }
    }
  }
}
