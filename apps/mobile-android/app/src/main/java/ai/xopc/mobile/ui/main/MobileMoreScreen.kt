package ai.xopc.mobile.ui.main


import ai.xopc.mobile.theme.LocalNoteSemanticColors
import ai.xopc.mobile.gateway.ReplaceableMobileTab


import android.content.Context
import android.provider.Settings
import ai.xopc.mobile.R
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Card
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.graphics.Color
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.zIndex

internal enum class MoreGroup { Workspace, Capabilities, Me }

internal enum class MoreEntry(val id: String, val label: Int, val group: MoreGroup) {
  Workshop("more-spaces", R.string.more_app_workshop, MoreGroup.Workspace),
  Projects("more-projects", R.string.progress_projects, MoreGroup.Workspace),
  Tasks("more-tasks", R.string.progress_tasks, MoreGroup.Workspace),
  Automations("more-automations", R.string.progress_automations, MoreGroup.Workspace),
  Notes("more-notes", R.string.tab_notes, MoreGroup.Workspace),
  Library("more-library", R.string.library_title, MoreGroup.Workspace),
  Skills("more-capability-skills", R.string.capability_skills, MoreGroup.Capabilities),
  Connections("more-capability-connections", R.string.capability_connections, MoreGroup.Capabilities),
  Devices("more-capability-devices", R.string.capability_devices, MoreGroup.Capabilities),
  Agents("more-capability-agents", R.string.capability_agents, MoreGroup.Capabilities),
  Channels("more-capability-channels", R.string.capability_channels, MoreGroup.Capabilities),
  About("more-about-you", R.string.about_you_title, MoreGroup.Me),
  Share("more-share-center", R.string.sidebar_share_center, MoreGroup.Me);

  val pinTab: ReplaceableMobileTab?
    get() = when (this) {
      Automations -> ReplaceableMobileTab.Automations
      Notes -> ReplaceableMobileTab.Notes
      Library -> ReplaceableMobileTab.Library
      else -> null
    }
}

internal fun readMoreOrder(saved: String?): List<MoreEntry> {
  val defaults = MoreEntry.entries
  val entriesById = defaults.associateBy { it.id }
  return (saved.orEmpty().split(',').mapNotNull(entriesById::get) + defaults).distinct()
}

internal data class MoreCardDrag(val entry: MoreEntry, val start: Offset, val travel: Offset = Offset.Zero) {
  val location: Offset get() = start + travel
}

@Composable
internal fun MobileMoreScreen(
  insets: PaddingValues,
  bottomInset: Dp,
  onSidebar: () -> Unit,
  asDestination: Boolean = false,
  sidebarGesture: Modifier = Modifier,
  dockSearchQuery: String = "",
  onReorderingChange: (Boolean) -> Unit = {},
  visibleTabs: List<MobileTab>,
  onReplaceShortcut: (ReplaceableMobileTab, ReplaceableMobileTab) -> Unit,
  onOpen: (MobileRoute) -> Unit,
) {
  val context = LocalContext.current
  val preferences = remember(context) { context.getSharedPreferences("more-layout", android.content.Context.MODE_PRIVATE) }
  var savedOrder by remember(preferences) { mutableStateOf(readMoreOrder(preferences.getString("card-order", null))) }
  var draftOrder by remember { mutableStateOf<List<MoreEntry>?>(null) }
  var localQuery by remember { mutableStateOf("") }
  var localSearchOpen by remember { mutableStateOf(false) }
  val editing = draftOrder != null
  val order = draftOrder ?: savedOrder
  val activeQuery = if (asDestination) localQuery else dockSearchQuery
  val keyword = activeQuery.trim()
  val matchingEntries = order.filter { stringResource(it.label).contains(keyword, ignoreCase = true) }
  val workspaceEntries = matchingEntries.filter { it.group == MoreGroup.Workspace }
  val capabilityEntries = matchingEntries.filter { it.group == MoreGroup.Capabilities }
  val meEntries = matchingEntries.filter { it.group == MoreGroup.Me }
  LaunchedEffect(editing) { onReorderingChange(editing) }
  val frames = remember { mutableMapOf<MoreEntry, Rect>() }
  var drag by remember { mutableStateOf<MoreCardDrag?>(null) }
  var dropTarget by remember { mutableStateOf<MoreEntry?>(null) }
  val palette = LocalNoteSemanticColors.current
  val scheme = MaterialTheme.colorScheme
  val motionAllowed = rememberMotionAllowed()
  val wiggle = if (editing && motionAllowed) {
    val transition = rememberInfiniteTransition(label = "More card editing")
    transition.animateFloat(
      initialValue = -1.1f, targetValue = 1.1f,
      animationSpec = infiniteRepeatable(tween(205), RepeatMode.Reverse), label = "Card rotation",
    )
  } else null

  fun moveCard(source: MoreEntry, target: MoreEntry) {
    val current = draftOrder ?: return
    if (source == target || source.group != target.group) return
    draftOrder = current.toMutableList().apply {
      val destination = indexOf(target)
      remove(source)
      add(destination, source)
    }
  }

  fun cancelEditing() {
    drag = null
    dropTarget = null
    draftOrder = null
  }

  fun saveOrder() {
    val next = draftOrder ?: return
    preferences.edit().putString("card-order", next.joinToString(",") { it.id }).apply()
    savedOrder = next
    cancelEditing()
  }

  BackHandler(enabled = editing || (asDestination && (localSearchOpen || localQuery.isNotBlank()))) {
    if (editing) cancelEditing()
    else {
      localSearchOpen = false
      localQuery = ""
    }
  }
  val renderCard: @Composable (MoreEntry, Modifier) -> Unit = { entry, itemModifier ->
    val (icon, route) = when (entry) {
      MoreEntry.Workshop -> R.drawable.more_workshop to MobileRoute.SpacesHub
      MoreEntry.Projects -> R.drawable.more_projects to MobileRoute.ProjectsBrowse
      MoreEntry.Tasks -> R.drawable.action_check_circle to MobileRoute.TasksBrowse
      MoreEntry.Automations -> R.drawable.more_automations to MobileRoute.Automations
      MoreEntry.Notes -> R.drawable.more_notes to MobileRoute.NotesBrowse
      MoreEntry.Library -> R.drawable.more_library to MobileRoute.LibraryBrowse
      MoreEntry.Skills -> R.drawable.more_skills to MobileRoute.Capabilities("skills")
      MoreEntry.Connections -> R.drawable.more_connections to MobileRoute.Capabilities("connections")
      MoreEntry.Devices -> R.drawable.more_devices to MobileRoute.Capabilities("devices")
      MoreEntry.Agents -> R.drawable.more_agents to MobileRoute.Capabilities("agents")
      MoreEntry.Channels -> R.drawable.more_channels to MobileRoute.Capabilities("channels")
      MoreEntry.About -> R.drawable.more_profile to MobileRoute.AboutYou()
      MoreEntry.Share -> R.drawable.more_share to MobileRoute.ShareCenter
    }
    val (fill, tint) = when (entry) {
      MoreEntry.Projects, MoreEntry.Skills -> palette.amberBg to palette.amberFg
      MoreEntry.Automations, MoreEntry.Agents -> palette.purpleBg to palette.purpleFg
      MoreEntry.Notes, MoreEntry.Connections, MoreEntry.Channels, MoreEntry.Share -> palette.mintBg to palette.mintFg
      MoreEntry.Library, MoreEntry.Devices -> scheme.surfaceContainer to scheme.onSurfaceVariant
      else -> palette.blueBg to palette.blueFg
    }
    val pinTab = entry.pinTab
    val activeDrag = drag?.takeIf { it.entry == entry }
    val group = when (entry.group) {
      MoreGroup.Workspace -> workspaceEntries
      MoreGroup.Capabilities -> capabilityEntries
      MoreGroup.Me -> meEntries
    }
    val position = group.indexOf(entry)
    val earlier = stringResource(R.string.more_move_earlier)
    val later = stringResource(R.string.more_move_later)
    val dragModifier = if (editing) Modifier
      .pointerInput(entry) {
        detectDragGestures(
          onDragStart = { local ->
            val frame = frames[entry]
            if (frame != null) drag = MoreCardDrag(entry, frame.topLeft + local)
          },
          onDrag = { change, amount ->
            val current = drag
            if (current?.entry == entry) {
              change.consume()
              val next = current.copy(travel = current.travel + amount)
              drag = next
              dropTarget = frames.entries.firstOrNull { (candidate, frame) ->
                candidate != entry && candidate.group == entry.group && next.location in frame
              }?.key
            }
          },
          onDragEnd = {
            dropTarget?.let { moveCard(entry, it) }
            drag = null
            dropTarget = null
          },
          onDragCancel = {
            drag = null
            dropTarget = null
          },
        )
      }
      .semantics {
        customActions = buildList {
          group.getOrNull(position - 1)?.let { target ->
            add(CustomAccessibilityAction(earlier) { moveCard(entry, target); true })
          }
          group.getOrNull(position + 1)?.let { target ->
            add(CustomAccessibilityAction(later) { moveCard(entry, target); true })
          }
        }
      }
    else Modifier
    DisposableEffect(entry) { onDispose { frames.remove(entry) } }
    Box(
      itemModifier.zIndex(if (activeDrag != null) 2f else 0f)
        .onGloballyPositioned { frames[entry] = it.boundsInWindow() }
        .then(dragModifier),
    ) {
      MoreCard(
        label = entry.label, icon = icon, tag = entry.id, fill = fill, tint = tint,
        pinTargets = if (pinTab != null) BottomTabLayoutEditor.shortcutReplacementTargets(visibleTabs, pinTab) else emptyList(),
        onPin = { target -> pinTab?.let { onReplaceShortcut(it, target) } },
        editing = editing,
        dropTarget = dropTarget == entry,
        modifier = Modifier.graphicsLayer {
          translationX = activeDrag?.travel?.x ?: 0f
          translationY = activeDrag?.travel?.y ?: 0f
          scaleX = if (activeDrag == null) 1f else 1.035f
          scaleY = scaleX
          rotationZ = if (activeDrag == null) (wiggle?.value ?: 0f) * if (position % 2 == 0) 1f else -1f else 0f
        },
        onReorder = { draftOrder = savedOrder },
        onClick = { onOpen(route) },
      )
    }
  }

  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().padding(insets).background(scheme.background)
      .then(if (editing) Modifier else sidebarGesture),
    header = {
      XopcPageHeader(
        backTag = "more-back",
        onBack = {
          if (asDestination && (localSearchOpen || localQuery.isNotBlank())) {
            localSearchOpen = false
            localQuery = ""
          } else {
            onSidebar()
          }
        },
        title = stringResource(if (editing) R.string.more_reorder else R.string.tab_more),
        leadingContent = when {
          editing -> { { MoreHeaderButton(R.drawable.action_close, R.string.progress_cancel, "more-reorder-cancel", ::cancelEditing) } }
          asDestination -> null
          else -> { { MoreHeaderButton(R.drawable.action_menu, R.string.chat_open_drawer, "more-sidebar", onSidebar) } }
        },
        actions = {
          if (editing) {
            MoreHeaderButton(R.drawable.action_check_circle, R.string.more_reorder_done, "more-reorder-done", ::saveOrder)
          } else {
            MoreHeaderButton(R.drawable.action_settings, R.string.settings_title, "more-settings") {
              onOpen(MobileRoute.Settings())
            }
          }
        },
      )
    },
  ) { headerTopPadding ->
    Box(Modifier.fillMaxSize()) {
      Column(
        Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
      ) {
        LazyVerticalGrid(
          columns = GridCells.Fixed(2),
          modifier = Modifier.widthIn(max = 592.dp).fillMaxWidth().weight(1f).testTag("more-list"),
          contentPadding = PaddingValues(
            start = 16.dp,
            end = 16.dp,
            top = headerTopPadding + 8.dp,
            bottom = if (asDestination && !editing) BOTTOM_SEARCH_CLEARANCE else bottomInset + 16.dp,
          ),
      verticalArrangement = Arrangement.spacedBy(12.dp),
      horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      if (workspaceEntries.isNotEmpty()) {
        item("workspace-heading", span = { GridItemSpan(maxLineSpan) }) {
          Text(stringResource(R.string.more_section_workspace), Modifier.padding(start = 4.dp, top = 2.dp),
            style = MaterialTheme.typography.labelLarge, color = scheme.onSurfaceVariant)
        }
        items(workspaceEntries, key = { it.id }) { entry ->
          renderCard(entry, if (keyword.isEmpty()) Modifier.animateItem() else Modifier)
        }
      }
      if (capabilityEntries.isNotEmpty()) {
        item("capabilities-heading", span = { GridItemSpan(maxLineSpan) }) {
          Text(stringResource(R.string.more_section_capabilities), Modifier.padding(start = 4.dp, top = 4.dp),
            style = MaterialTheme.typography.labelLarge, color = scheme.onSurfaceVariant)
        }
        items(capabilityEntries, key = { it.id }) { entry ->
          renderCard(entry, if (keyword.isEmpty()) Modifier.animateItem() else Modifier)
        }
      }
      if (meEntries.isNotEmpty()) {
        item("profile-heading", span = { GridItemSpan(maxLineSpan) }) {
          Text(stringResource(R.string.tab_me), Modifier.padding(start = 4.dp, top = 4.dp),
            style = MaterialTheme.typography.labelLarge, color = scheme.onSurfaceVariant)
        }
        items(meEntries, key = { it.id }) { entry ->
          renderCard(entry, if (keyword.isEmpty()) Modifier.animateItem() else Modifier)
        }
      }
      if (keyword.isNotEmpty() && workspaceEntries.isEmpty() && capabilityEntries.isEmpty() && meEntries.isEmpty()) {
        item("no-results", span = { GridItemSpan(maxLineSpan) }) {
          XopcEmptyState(message = stringResource(R.string.dock_search_no_results))
        }
      }
      if (!editing && keyword.isEmpty()) item("more-pin-hint", span = { GridItemSpan(maxLineSpan) }) {
        Text(stringResource(R.string.more_pin_hint),
          Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 12.dp).testTag("more-pin-hint"),
          style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, textAlign = TextAlign.Center)
      }
    }
  }
  if (asDestination && !editing) {
    PageBottomSearchBar(
      label = stringResource(R.string.dock_search_hint),
      expanded = localSearchOpen,
      query = localQuery,
      onOpen = { localSearchOpen = true },
      onChange = { localQuery = it },
      onCollapse = {
        if (localQuery.isBlank()) localQuery = ""
        localSearchOpen = false
      },
      onClose = {
        localQuery = ""
        localSearchOpen = false
      },
      openTag = "more-open-search",
      inputTag = "more-search",
      clearTag = "more-search-clear",
      closeTag = "more-open-search-close",
      modifier = Modifier.align(Alignment.BottomCenter),
    )
  }
  }
  }
}

@Composable
internal fun MoreHeaderButton(
  @androidx.annotation.DrawableRes icon: Int,
  @androidx.annotation.StringRes label: Int,
  tag: String,
  onClick: () -> Unit,
) {
  IconButton(
    onClick = onClick,
    modifier = Modifier.size(44.dp).background(floatingPillSurfaceColor(MaterialTheme.colorScheme), CircleShape).testTag(tag),
  ) {
    Icon(painterResource(icon), stringResource(label), Modifier.size(22.dp))
  }
}

@Composable
internal fun MoreCard(
  @androidx.annotation.StringRes label: Int,
  @androidx.annotation.DrawableRes icon: Int,
  tag: String,
  fill: Color,
  tint: Color,
  pinTargets: List<ReplaceableMobileTab> = emptyList(),
  onPin: (ReplaceableMobileTab) -> Unit = {},
  editing: Boolean,
  dropTarget: Boolean,
  modifier: Modifier,
  onReorder: () -> Unit,
  onClick: () -> Unit,
) {
  val pinMenu = remember { androidx.compose.animation.core.MutableTransitionState(false) }
  var queuedMenuAction by remember { mutableStateOf<(() -> Unit)?>(null) }
  val scheme = MaterialTheme.colorScheme
  val shape = MaterialTheme.shapes.large
  val pinAction = stringResource(R.string.more_pin_to_tab)
  val haptics = LocalHapticFeedback.current
  val systemConfiguration = LocalViewConfiguration.current
  val cardConfiguration = remember(systemConfiguration) {
    object : ViewConfiguration by systemConfiguration {
      override val longPressTimeoutMillis = systemConfiguration.longPressTimeoutMillis.let { duration ->
        if (duration > 500L) duration else duration.coerceAtMost(300L)
      }
    }
  }
  var cardBoundsInRoot by remember { mutableStateOf(androidx.compose.ui.geometry.Rect.Zero) }
  LaunchedEffect(pinMenu.isIdle, pinMenu.currentState) {
    if (pinMenu.isIdle && !pinMenu.currentState) {
      val action = queuedMenuAction
      queuedMenuAction = null
      action?.invoke()
    }
  }
  Box(modifier.onGloballyPositioned { cardBoundsInRoot = it.boundsInRoot() }) {
    val interaction = if (editing) Modifier else Modifier.combinedClickable(
      onClick = onClick, role = Role.Button, hapticFeedbackEnabled = false,
      onLongClick = {
        haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
        pinMenu.targetState = true
      },
    )
    CompositionLocalProvider(LocalViewConfiguration provides cardConfiguration) {
      Column(
        modifier = Modifier.fillMaxWidth().heightIn(min = 108.dp).clip(shape).background(scheme.surface)
          .then(if (dropTarget) Modifier.border(1.dp, scheme.primary, shape) else Modifier)
          .then(interaction).testTag(tag).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
          Box(Modifier.size(40.dp).background(fill, MaterialTheme.shapes.medium), contentAlignment = Alignment.Center) {
            Icon(painterResource(icon), null, Modifier.size(24.dp), tint = tint)
          }
        }
        Text(stringResource(label), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
      }
    }
    if (!editing) {
      XopcFloatingMenuPopup(
        visible = pinMenu,
        anchorBoundsInRoot = cardBoundsInRoot,
        onDismiss = { pinMenu.targetState = false },
        menuWidth = 236.dp,
      ) {
        if (pinTargets.isNotEmpty()) Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp)) {
          Text(pinAction, style = MaterialTheme.typography.titleSmall)
          Text(stringResource(R.string.more_pin_replace), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
        }
        pinTargets.forEach { target ->
          val (title, icon) = when (target) {
            ReplaceableMobileTab.Notes -> R.string.tab_notes to R.drawable.more_notes
            ReplaceableMobileTab.Automations -> R.string.progress_automations to R.drawable.more_automations
            ReplaceableMobileTab.Library -> R.string.library_title to R.drawable.more_library
            ReplaceableMobileTab.Conversations -> R.string.tab_conversations to R.drawable.chat_dock_conversations
          }
          DropdownMenuItem(
            text = { Text(stringResource(title)) },
            leadingIcon = { Icon(painterResource(icon), null, Modifier.size(20.dp)) },
            modifier = Modifier.testTag("more-pin-replace-${target.wireKey}"),
            onClick = {
              if (pinMenu.targetState) {
                queuedMenuAction = { onPin(target) }
                pinMenu.targetState = false
              }
            },
          )
        }
        DropdownMenuItem(
          text = { Text(stringResource(R.string.more_reorder)) },
          modifier = Modifier.testTag("more-reorder-menu"),
          onClick = {
            if (pinMenu.targetState) {
              queuedMenuAction = onReorder
              pinMenu.targetState = false
            }
          },
        )
      }
    }
  }
}

