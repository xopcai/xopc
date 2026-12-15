package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationUnreadItem
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAbsoluteAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.isSecondaryPressed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sqrt

internal enum class HorizontalSwipeMoveDecision {
  StartDrag,
  Yield,
  SuppressTapAndContinue,
  Continue,
}

internal enum class SidebarConversationAction(val key: String) {
  MarkRead("mark-read"), Pin("pin"), Unpin("unpin"), Rename("rename"), Share("share"), Archive("archive"), Unarchive("unarchive"), Delete("delete"),
}

internal fun classifyHorizontalSwipeMove(
  offsetX: Float,
  offsetY: Float,
  touchSlop: Float,
  allowLeft: Boolean,
  allowRight: Boolean,
): HorizontalSwipeMoveDecision {
  val absX = abs(offsetX)
  val absY = abs(offsetY)
  if (absY > touchSlop && absY >= absX) return HorizontalSwipeMoveDecision.Yield
  if (absX >= touchSlop && absX >= absY * 1.25f) {
    if (offsetX < 0f && !allowLeft || offsetX > 0f && !allowRight) {
      return HorizontalSwipeMoveDecision.Yield
    }
    return HorizontalSwipeMoveDecision.StartDrag
  }
  val inAllowedDirection = (offsetX > 0f && allowRight) || (offsetX < 0f && allowLeft)
  if (absX > touchSlop && absX > absY && inAllowedDirection) {
    return HorizontalSwipeMoveDecision.SuppressTapAndContinue
  }
  return HorizontalSwipeMoveDecision.Continue
}

internal class HorizontalSwipeExclusionRegistry {
  private val regions = LinkedHashMap<Any, Rect>()

  fun update(token: Any, rect: Rect) {
    regions[token] = rect
  }

  fun remove(token: Any) {
    regions.remove(token)
  }

  fun contains(rootPoint: Offset): Boolean = regions.values.any { it.contains(rootPoint) }
}

internal val LocalHorizontalSwipeExclusions = staticCompositionLocalOf<HorizontalSwipeExclusionRegistry?> { null }

internal fun Modifier.claimSidebarRightSwipe(active: Boolean): Modifier = composed {
  val registry = LocalHorizontalSwipeExclusions.current ?: return@composed this
  val token = remember { Any() }
  val latestActive by rememberUpdatedState(active)
  var lastBounds by remember { mutableStateOf<Rect?>(null) }
  DisposableEffect(registry, token) {
    onDispose { registry.remove(token) }
  }
  LaunchedEffect(registry, token, active, lastBounds) {
    val bounds = lastBounds
    if (active && bounds != null) registry.update(token, bounds)
    else registry.remove(token)
  }
  onGloballyPositioned { coords ->
    val bounds = if (coords.isAttached) coords.boundsInRoot() else null
    lastBounds = bounds
    if (latestActive && bounds != null) registry.update(token, bounds)
    else registry.remove(token)
  }
}

internal fun Modifier.horizontalSwipe(
  enabled: Boolean = true, leftGestureEdge: Int = 0, rightGestureEdge: Int = 0,
  allowLeft: Boolean = true, allowRight: Boolean = true,
  respectExclusions: Boolean = false,
  onDrag: (Float) -> Unit = {}, onRelease: (Float, Float) -> Unit, onCancel: () -> Unit = {},
): Modifier = if (!enabled) this else composed {
  val currentDrag by rememberUpdatedState(onDrag)
  val currentRelease by rememberUpdatedState(onRelease)
  val currentCancel by rememberUpdatedState(onCancel)
  val exclusions = if (respectExclusions) LocalHorizontalSwipeExclusions.current else null
  var hostRootOffset by remember { mutableStateOf(Offset.Zero) }
  onGloballyPositioned { coords ->
    if (coords.isAttached) hostRootOffset = coords.positionInRoot()
  }.pointerInput(leftGestureEdge, rightGestureEdge, allowLeft, allowRight, exclusions) {
    awaitEachGesture {
      val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
      if (down.position.x < leftGestureEdge || down.position.x > size.width - rightGestureEdge) return@awaitEachGesture
      if (exclusions != null && exclusions.contains(hostRootOffset + down.position)) return@awaitEachGesture
      val tracker = VelocityTracker()
      tracker.addPosition(down.uptimeMillis, down.position)
      var dragging = false
      var suppressedTap = false
      try {
        while (true) {
          val event = awaitPointerEvent(PointerEventPass.Initial)
          val change = event.changes.firstOrNull { it.id == down.id } ?: break
          if (change.isConsumed || event.changes.count { it.pressed } > 1) break
          tracker.addPosition(change.uptimeMillis, change.position)
          val offset = change.position - down.position
          if (!change.pressed) {
            if (dragging) {
              dragging = false
              change.consume()
              currentRelease(offset.x, tracker.calculateVelocity().x)
            } else if (suppressedTap) {
              change.consume()
            }
            break
          }
          if (!dragging) {
            when (classifyHorizontalSwipeMove(offset.x, offset.y, viewConfiguration.touchSlop, allowLeft, allowRight)) {
              HorizontalSwipeMoveDecision.Yield -> break
              HorizontalSwipeMoveDecision.Continue -> continue
              HorizontalSwipeMoveDecision.SuppressTapAndContinue -> {
                suppressedTap = true
                continue
              }
              HorizontalSwipeMoveDecision.StartDrag -> {
                dragging = true
              }
            }
          }
          change.consume()
          currentDrag(offset.x)
        }
      } finally {
        if (dragging) currentCancel()
      }
    }
  }
}

private val sidebarEaseOut = CubicBezierEasing(0f, 0f, 0.58f, 1f)

internal fun shouldSwitchSidebar(travelDp: Float, speedDp: Float, widthDp: Float): Boolean =
  widthDp > 0f && speedDp > -550f &&
    (travelDp >= minOf(widthDp * 0.32f, 96f) || travelDp >= 24f && speedDp >= 550f)

internal fun sidebarSettleMillis(remaining: Float, velocity: Float): Int {
  val distance = abs(remaining)
  if (distance == 0f) return 0
  val duration = XopcMotionTokens.StandardMs * sqrt(distance)
  val flick = if (remaining * velocity > 0f) 1600f * distance / abs(velocity) else duration
  return minOf(duration, flick).roundToInt().coerceIn(80, XopcMotionTokens.StandardMs)
}

@Stable
internal class ChatSidebarState {
  var open by mutableStateOf(false)
  var progress by mutableFloatStateOf(0f)
    private set
  private var dragOrigin: Float? = null
  private var releaseVelocity = 0f
  // A short drag can start and end between frames without changing the open flag.
  var motionRevision by mutableIntStateOf(0)
    private set
  val visible by derivedStateOf { open || progress > 0f }
  val dragging: Boolean get() = dragOrigin != null

  fun drag(distance: Float, width: Float) {
    if (!dragging) {
      dragOrigin = progress
      motionRevision++
    }
    progress = (requireNotNull(dragOrigin) + distance / width).coerceIn(0f, 1f)
  }

  fun release(distance: Float, speed: Float, width: Float, density: Float, opening: Boolean): Boolean {
    drag(distance, width)
    val direction = if (opening) 1f else -1f
    val travel = if (opening) progress else 1f - progress
    val commit = shouldSwitchSidebar(travel * width / density, direction * speed / density, width / density)
    finishDrag(speed / width)
    return commit
  }

  fun finishDrag(velocity: Float = 0f) {
    dragOrigin = null
    releaseVelocity = velocity
    motionRevision++
  }

  suspend fun settle(motionAllowed: Boolean) {
    if (dragging) return
    val revision = motionRevision
    val target = if (open) 1f else 0f
    val duration = sidebarSettleMillis(target - progress, releaseVelocity)
    releaseVelocity = 0f
    if (!motionAllowed || duration == 0) {
      progress = target
      return
    }
    animate(progress, target, animationSpec = tween(duration, easing = sidebarEaseOut)) { value, _ ->
      if (motionRevision == revision) progress = value
    }
  }
}

@Composable
internal fun ChatSidebar(
  state: ChatSidebarState,
  width: Dp,
  creatingConversation: Boolean,
  onClose: () -> Unit,
  onSearch: () -> Unit,
  recentConversations: List<ConversationSummary>,
  unreadByConversation: Map<String, ConversationUnreadItem>,
  hasUnreadSummary: Boolean,
  selectedConversationId: String?,
  nextOffset: Int?,
  loading: Boolean,
  loadError: Boolean,
  onLoadMore: () -> Unit,
  onRetry: () -> Unit,
  onRecent: (String) -> Unit,
  onHistory: () -> Unit,
  onSettings: () -> Unit,
  onMore: () -> Unit,
  onNew: () -> Unit,
  canDelete: (ConversationSummary) -> Boolean,
  onConversationAction: (SidebarConversationAction, ConversationSummary) -> Unit,
  actionError: String? = null,
  sidebarDisplay: SidebarDisplayState = SidebarDisplayState(),
  hiddenConversationIds: Set<String> = emptySet(),
  displayActions: SidebarDisplayActions = SidebarDisplayActions(),
) {
  val listState = rememberLazyListState()
  val motionAllowed = rememberMotionAllowed()
  LaunchedEffect(state, state.open, state.motionRevision, motionAllowed) {
    state.settle(motionAllowed)
  }
  if (!state.visible) return
  val recentRows = remember(recentConversations, hiddenConversationIds) {
    recentConversations.filterNot { it.id in hiddenConversationIds }
  }
  val archivedRows = remember(sidebarDisplay.archivedConversations, hiddenConversationIds) {
    sidebarDisplay.archivedConversations.filterNot { it.id in hiddenConversationIds }
  }
  var menuId by remember { mutableStateOf<String?>(null) }
  var deleteTarget by remember { mutableStateOf<ConversationSummary?>(null) }
  LaunchedEffect(state.open) {
    if (!state.open) {
      menuId = null
      deleteTarget = null
    }
  }
  deleteTarget?.let { target ->
    XopcConfirmDialog(
      onDismiss = { deleteTarget = null },
      onConfirm = {
        deleteTarget = null
        if (canDelete(target)) onConversationAction(SidebarConversationAction.Delete, target)
      },
      title = stringResource(R.string.conversations_delete),
      message = stringResource(R.string.sidebar_delete_conversation, target.title),
      cancelLabel = stringResource(R.string.conversations_cancel),
      confirmLabel = stringResource(R.string.conversations_delete),
      destructive = true,
      confirmTag = "chat-sidebar-delete-confirm",
    )
  }

  val scheme = MaterialTheme.colorScheme
  val dismissLabel = stringResource(R.string.assistant_close)
  val density = LocalDensity.current
  val widthPx = with(density) { width.toPx() }
  Box(
    Modifier
      .fillMaxSize()
      .horizontalSwipe(
        enabled = state.open && widthPx > 0f && menuId == null,
        allowRight = false,
        onDrag = { state.drag(it, widthPx) },
        onRelease = { distance, speed ->
          if (state.release(distance, speed, widthPx, density.density, opening = false)) onClose()
        },
        onCancel = { state.finishDrag() },
      ),
  ) {
    Box(
      Modifier
        .matchParentSize()
        .graphicsLayer { alpha = state.progress }
        .background(Color.Black.copy(alpha = 0.40f))
        .then(
          if (state.open) {
            Modifier
              .clickable(role = Role.Button, onClick = onClose)
              .semantics { contentDescription = dismissLabel }
              .testTag("chat-sidebar-scrim")
          } else {
            Modifier
          },
        ),
    )
    Column(
      Modifier
        .align(BiasAbsoluteAlignment(-1f, 0f))
        .width(width)
        .fillMaxHeight()
        .graphicsLayer { translationX = (state.progress - 1f) * size.width }
        .background(scheme.surface)
        .then(
          if (state.open) {
            Modifier.pointerInput(Unit) {
              awaitPointerEventScope { while (true) awaitPointerEvent() }
            }
          } else {
            Modifier.semantics { hideFromAccessibility() }
          },
        )
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical))
        .padding(horizontal = 14.dp)
        .testTag("chat-sidebar"),
    ) {
      Row(
        Modifier
          .fillMaxWidth()
          .padding(start = 12.dp, top = 6.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(0.dp),
      ) {
        Text(
          stringResource(R.string.tab_conversations),
          Modifier.weight(1f),
          style = MaterialTheme.typography.titleLarge,
          fontWeight = FontWeight.SemiBold,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        SidebarIcon(R.string.sidebar_all_conversations, R.drawable.sidebar_history, "chat-sidebar-history", onClick = onHistory)
        SidebarIcon(R.string.tab_more, R.drawable.chat_dock_more, "chat-sidebar-more", onClick = onMore)
        IconButton(
          onClick = onClose,
          modifier = Modifier
            .size(44.dp)
            .testTag("chat-sidebar-close")
            .background(scheme.surfaceContainer, CircleShape),
        ) {
          Icon(
            painterResource(R.drawable.action_close),
            dismissLabel,
            Modifier.size(22.dp),
            tint = scheme.onSurface,
          )
        }
      }

      if (actionError != null) XopcInlineBanner(actionError, tone = XopcBannerTone.Danger)
      var inboxCollapsed by remember { mutableStateOf(false) }
      var pinnedExpanded by remember { mutableStateOf(false) }
      val activeProjectId = remember(selectedConversationId, recentRows, sidebarDisplay) {
        selectedConversationId?.let { id ->
          recentRows.firstOrNull { it.id == id }?.projectId
            ?: sidebarDisplay.pinnedSessions.firstOrNull { it.id == id }?.projectId
            ?: sidebarDisplay.projectGroups.firstNotNullOfOrNull { g -> g.sessions.firstOrNull { it.id == id }?.projectId }
        }
      }
      LazyColumn(
        Modifier.weight(1f).fillMaxWidth().testTag("chat-sidebar-list"),
        state = listState,
        verticalArrangement = Arrangement.spacedBy(2.dp),
        contentPadding = PaddingValues(bottom = 12.dp),
      ) {
        if (sidebarDisplay.archivedOnly) {
          item("archived-heading") {
            SidebarSectionHeaderRow(
              title = stringResource(R.string.conversations_archived),
              trailing = { SidebarDisplayOptionsButton(sidebarDisplay, activeProjectId, displayActions) },
            )
          }
          items(archivedRows, key = { "arch:${it.id}" }) { row ->
            SidebarConversationRow(
              row, row.id == selectedConversationId, menuId == row.id,
              unreadByConversation[row.id], hasUnreadSummary, canDelete(row),
              projectName = row.projectId?.let { sidebarDisplay.projectNames[it] },
              onOpen = onRecent, onMenuChange = { if (it) menuId = row.id else if (menuId == row.id) menuId = null },
              onAction = { if (it == SidebarConversationAction.Delete) deleteTarget = row else onConversationAction(it, row) },
            )
          }
          when {
            sidebarDisplay.archivedLoading -> item("arch-loading") {
              Box(Modifier.fillMaxWidth().height(44.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
              }
            }
            sidebarDisplay.archivedError -> item("arch-retry") {
              SidebarRow(R.string.conversations_more_error, R.drawable.action_clock,
                "chat-sidebar-arch-retry", onClick = displayActions.onRetryArchived)
            }
            sidebarDisplay.archivedNextOffset != null -> item("arch-more-${sidebarDisplay.archivedNextOffset}") {
              LaunchedEffect(state.open, sidebarDisplay.archivedNextOffset) {
                if (state.open) displayActions.onLoadMoreArchived()
              }
              SidebarRow(R.string.conversations_load_more, R.drawable.action_clock,
                "chat-sidebar-arch-more", onClick = displayActions.onLoadMoreArchived)
            }
            archivedRows.isEmpty() -> item("arch-empty") {
              Text(stringResource(R.string.sidebar_archived_empty),
                Modifier.padding(horizontal = 10.dp, vertical = 12.dp), color = scheme.onSurfaceVariant)
            }
          }
        } else if (sidebarDisplay.groupBy == SidebarGroupBy.Projects) {
          val pinned = sidebarDisplay.pinnedSessions.filterNot { it.id in hiddenConversationIds }
          val pinnedIds = pinned.mapTo(mutableSetOf()) { it.id }
          if (pinned.isNotEmpty()) {
            val pinnedSlice = SidebarPreferencesStore.resolvePinnedVisibility(
              pinned, selectedConversationId, pinnedExpanded,
            ) { it.id }
            item("pinned-heading") {
              SidebarSectionHeaderRow(
                title = stringResource(R.string.conversations_pinned),
                trailing = { SidebarDisplayOptionsButton(sidebarDisplay, activeProjectId, displayActions) },
              )
            }
            items(pinnedSlice.visibleItems, key = { "pin:${it.id}" }) { row ->
              SidebarConversationRow(
                row, row.id == selectedConversationId, menuId == row.id,
                unreadByConversation[row.id], hasUnreadSummary, canDelete(row),
                projectName = row.projectId?.let { sidebarDisplay.projectNames[it] },
                onOpen = onRecent, onMenuChange = { if (it) menuId = row.id else if (menuId == row.id) menuId = null },
                onAction = { if (it == SidebarConversationAction.Delete) deleteTarget = row else onConversationAction(it, row) },
              )
            }
            if (pinnedSlice.canToggle) {
              item("pinned-toggle") {
                Row(
                  Modifier
                    .fillMaxWidth()
                    .heightIn(min = 34.dp)
                    .clip(MaterialTheme.shapes.small)
                    .clickable(role = Role.Button) { pinnedExpanded = !pinnedExpanded }
                    .padding(horizontal = 10.dp)
                    .testTag("chat-sidebar-pinned-toggle"),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                  Icon(
                    painterResource(R.drawable.action_chevron_down),
                    contentDescription = null,
                    modifier = Modifier.size(12.dp).graphicsLayer { rotationZ = if (pinnedSlice.showLess) 180f else 0f },
                    tint = scheme.onSurfaceVariant,
                  )
                  Text(
                    if (pinnedSlice.showLess) stringResource(R.string.sidebar_show_less)
                    else stringResource(R.string.sidebar_show_more_count, pinnedSlice.remainingCount),
                    style = MaterialTheme.typography.labelMedium,
                    color = scheme.onSurfaceVariant,
                  )
                }
              }
            }
            item("pinned-divider") { HorizontalDivider(Modifier.padding(horizontal = 8.dp, vertical = 6.dp)) }
          }
          item("projects-heading") {
            SidebarSectionHeaderRow(
              title = stringResource(R.string.sidebar_projects_heading),
              trailing = {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                  IconButton(
                    onClick = displayActions.onCreateProject,
                    modifier = Modifier.size(32.dp).testTag("chat-sidebar-new-project"),
                  ) {
                    Icon(
                      painterResource(R.drawable.action_folder),
                      contentDescription = stringResource(R.string.sidebar_new_project),
                      modifier = Modifier.size(16.dp),
                      tint = scheme.onSurfaceVariant,
                    )
                  }
                  if (pinned.isEmpty()) {
                    SidebarDisplayOptionsButton(sidebarDisplay, activeProjectId, displayActions)
                  }
                }
              },
            )
          }
          if (sidebarDisplay.projectsLoading && sidebarDisplay.projectGroups.isEmpty() && sidebarDisplay.inboxSessions.isEmpty()) {
            item("proj-loading") {
              Box(Modifier.fillMaxWidth().height(44.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
              }
            }
          } else if (sidebarDisplay.projectsError && sidebarDisplay.projectGroups.isEmpty() && sidebarDisplay.inboxSessions.isEmpty()) {
            item("proj-retry") {
              SidebarRow(R.string.conversations_more_error, R.drawable.action_clock,
                "chat-sidebar-proj-retry", onClick = displayActions.onReloadProjects)
            }
          } else {
            sidebarDisplay.projectGroups.forEachIndexed { idx, source ->
              val visible = source.sessions.filterNot { it.id in hiddenConversationIds }
              val group = source.copy(sessions = visible,
                sessionTotal = maxOf(visible.size, source.sessionTotal - (source.sessions.size - visible.size)))
              val unpinned = group.sessions.filterNot { it.id in pinnedIds }
              val activeIdx = unpinned.indexOfFirst { it.id == selectedConversationId }
              val hasActive = activeIdx >= 0
              val isCollapsed = SidebarPreferencesStore.isProjectCollapsed(
                group.project.id, idx, activeProjectId, sidebarDisplay.collapseState,
              )
              val isExpanded = group.project.id in sidebarDisplay.expandedProjectIds
              val baseLimit = if (hasActive) SidebarPreferencesStore.ACTIVE_PROJECT_PREVIEW_LIMIT
              else SidebarPreferencesStore.DEFAULT_PROJECT_PREVIEW_LIMIT
              val previewLimit = if (activeIdx >= 0) maxOf(baseLimit, activeIdx + 1) else baseLimit
              val visibleSessions = if (isExpanded) unpinned else unpinned.take(previewLimit)
              val pinnedInGroup = group.sessions.size - unpinned.size
              val totalUnpinned = maxOf(unpinned.size, group.sessionTotal - pinnedInGroup)
              val remaining = (totalUnpinned - visibleSessions.size).coerceAtLeast(0)
              val canToggleMore = group.sessionHasMore || unpinned.size > visibleSessions.size ||
                (isExpanded && unpinned.size > previewLimit)
              val showLess = isExpanded && !group.sessionHasMore && unpinned.size > previewLimit
              val hasActivityDot = unpinned.any { s ->
                val live = unreadByConversation[s.id]
                val running = live?.hasActiveRun ?: (!hasUnreadSummary && s.hasActiveRun)
                val unread = resolveConversationRowUnreadCount(live, s.unreadCount, hasUnreadSummary) > 0
                running || unread
              }
              item("proj-header:${group.project.id}") {
                SidebarProjectHeaderRow(
                  project = group.project,
                  isCollapsed = isCollapsed,
                  hasActiveSession = hasActive,
                  totalCount = totalUnpinned,
                  hasActivityDot = hasActivityDot,
                  onToggle = { displayActions.onToggleProjectCollapsed(group.project.id, idx, activeProjectId) },
                )
              }
              if (!isCollapsed && (visibleSessions.isNotEmpty() || canToggleMore)) {
                item("proj-body:${group.project.id}") {
                  Box(
                    Modifier
                      .fillMaxWidth()
                      .padding(start = 12.dp, bottom = 8.dp)
                      .height(IntrinsicSize.Min),
                  ) {
                    Box(
                      Modifier
                        .width(1.dp)
                        .fillMaxHeight()
                        .background(scheme.outlineVariant.copy(alpha = 0.6f)),
                    )
                    Column(
                      Modifier.fillMaxWidth().padding(start = 10.dp),
                      verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                      visibleSessions.forEach { row ->
                        SidebarConversationRow(
                          row, row.id == selectedConversationId, menuId == row.id,
                          unreadByConversation[row.id], hasUnreadSummary, canDelete(row),
                          projectName = null,
                          onOpen = onRecent,
                          onMenuChange = { if (it) menuId = row.id else if (menuId == row.id) menuId = null },
                          onAction = { if (it == SidebarConversationAction.Delete) deleteTarget = row else onConversationAction(it, row) },
                        )
                      }
                      if (canToggleMore) {
                        val loadingProject = group.project.id in sidebarDisplay.loadingProjectIds
                        Row(
                          Modifier
                            .fillMaxWidth()
                            .heightIn(min = 34.dp)
                            .clip(MaterialTheme.shapes.small)
                            .clickable(enabled = !loadingProject, role = Role.Button) {
                              displayActions.onToggleProjectExpanded(group.project.id)
                            }
                            .padding(horizontal = 10.dp),
                          verticalAlignment = Alignment.CenterVertically,
                          horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                          if (loadingProject) {
                            CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp)
                          } else {
                            Icon(
                              painterResource(R.drawable.action_chevron_down),
                              contentDescription = null,
                              modifier = Modifier.size(12.dp).graphicsLayer { rotationZ = if (showLess) 180f else 0f },
                              tint = scheme.onSurfaceVariant,
                            )
                          }
                          Text(
                            when {
                              showLess -> stringResource(R.string.sidebar_show_less)
                              remaining > 0 -> stringResource(R.string.sidebar_show_more_count, remaining)
                              else -> stringResource(R.string.sidebar_show_more)
                            },
                            style = MaterialTheme.typography.labelMedium,
                            color = scheme.onSurfaceVariant,
                          )
                        }
                      }
                    }
                  }
                }
              }
            }
            val inbox = sidebarDisplay.inboxSessions.filterNot { it.id in pinnedIds || it.id in hiddenConversationIds }
            if (inbox.isNotEmpty()) {
              if (sidebarDisplay.projectGroups.isNotEmpty()) {
                item("inbox-divider") { HorizontalDivider(Modifier.padding(horizontal = 8.dp, vertical = 6.dp)) }
              }
              item("inbox-heading") {
                Row(
                  Modifier
                    .fillMaxWidth()
                    .clickable(role = Role.Button) { inboxCollapsed = !inboxCollapsed }
                    .padding(horizontal = 10.dp, vertical = 6.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                  Text(
                    stringResource(R.string.sidebar_standalone_heading),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = scheme.onSurfaceVariant,
                  )
                  Icon(
                    painterResource(R.drawable.action_chevron_right),
                    contentDescription = null,
                    modifier = Modifier.size(12.dp).graphicsLayer { rotationZ = if (inboxCollapsed) 0f else 90f },
                    tint = scheme.onSurfaceVariant,
                  )
                }
              }
              if (!inboxCollapsed) {
                items(inbox, key = { "inbox:${it.id}" }) { row ->
                  SidebarConversationRow(
                    row, row.id == selectedConversationId, menuId == row.id,
                    unreadByConversation[row.id], hasUnreadSummary, canDelete(row),
                    projectName = null,
                    onOpen = onRecent, onMenuChange = { if (it) menuId = row.id else if (menuId == row.id) menuId = null },
                    onAction = { if (it == SidebarConversationAction.Delete) deleteTarget = row else onConversationAction(it, row) },
                  )
                }
              }
            }
            if (sidebarDisplay.projectGroups.isEmpty() && inbox.isEmpty() && pinned.isEmpty()) {
              item("proj-empty") {
                Text(stringResource(R.string.sidebar_no_conversations),
                  Modifier.padding(horizontal = 10.dp, vertical = 12.dp), color = scheme.onSurfaceVariant)
              }
            }
          }
        } else {
          val pinned = recentRows.filter { it.status == "pinned" }
          val unpinned = recentRows.filterNot { it.status == "pinned" }
          if (pinned.isNotEmpty()) {
            val pinnedSlice = SidebarPreferencesStore.resolvePinnedVisibility(
              pinned, selectedConversationId, pinnedExpanded,
            ) { it.id }
            item("pinned-heading") {
              SidebarSectionHeaderRow(
                title = stringResource(R.string.conversations_pinned),
                trailing = { SidebarDisplayOptionsButton(sidebarDisplay, activeProjectId, displayActions) },
              )
            }
            items(pinnedSlice.visibleItems, key = { it.id }) { row ->
              SidebarConversationRow(
                row, row.id == selectedConversationId, menuId == row.id,
                unreadByConversation[row.id], hasUnreadSummary, canDelete(row),
                projectName = row.projectId?.let { sidebarDisplay.projectNames[it] },
                onOpen = onRecent, onMenuChange = { if (it) menuId = row.id else if (menuId == row.id) menuId = null },
                onAction = { if (it == SidebarConversationAction.Delete) deleteTarget = row else onConversationAction(it, row) },
              )
            }
            if (pinnedSlice.canToggle) {
              item("pinned-toggle") {
                Row(
                  Modifier
                    .fillMaxWidth()
                    .heightIn(min = 34.dp)
                    .clip(MaterialTheme.shapes.small)
                    .clickable(role = Role.Button) { pinnedExpanded = !pinnedExpanded }
                    .padding(horizontal = 10.dp)
                    .testTag("chat-sidebar-pinned-toggle"),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                  Icon(
                    painterResource(R.drawable.action_chevron_down),
                    contentDescription = null,
                    modifier = Modifier.size(12.dp).graphicsLayer { rotationZ = if (pinnedSlice.showLess) 180f else 0f },
                    tint = scheme.onSurfaceVariant,
                  )
                  Text(
                    if (pinnedSlice.showLess) stringResource(R.string.sidebar_show_less)
                    else stringResource(R.string.sidebar_show_more_count, pinnedSlice.remainingCount),
                    style = MaterialTheme.typography.labelMedium,
                    color = scheme.onSurfaceVariant,
                  )
                }
              }
            }
            item("pinned-divider") { HorizontalDivider(Modifier.padding(horizontal = 8.dp, vertical = 6.dp)) }
          }
          val periods = SidebarOrdering.groupRecentByPeriod(unpinned)
          if (periods.isEmpty()) {
            item("recent-heading") {
              SidebarSectionHeaderRow(
                title = stringResource(R.string.conversations_recent),
                trailing = if (pinned.isEmpty()) {
                  { SidebarDisplayOptionsButton(sidebarDisplay, activeProjectId, displayActions) }
                } else null,
              )
            }
          } else {
            periods.forEachIndexed { idx, (period, rows) ->
              val titleRes = when (period) {
                SidebarRecentPeriod.Today -> R.string.sidebar_period_today
                SidebarRecentPeriod.Yesterday -> R.string.sidebar_period_yesterday
                SidebarRecentPeriod.Older -> R.string.sidebar_period_older
              }
              item("period-${period.name}") {
                SidebarSectionHeaderRow(
                  title = stringResource(titleRes),
                  trailing = if (pinned.isEmpty() && idx == 0) {
                    { SidebarDisplayOptionsButton(sidebarDisplay, activeProjectId, displayActions) }
                  } else null,
                )
              }
              items(rows, key = { it.id }) { row ->
                SidebarConversationRow(
                  row, row.id == selectedConversationId, menuId == row.id,
                  unreadByConversation[row.id], hasUnreadSummary, canDelete(row),
                  projectName = row.projectId?.let { sidebarDisplay.projectNames[it] },
                  onOpen = onRecent, onMenuChange = { if (it) menuId = row.id else if (menuId == row.id) menuId = null },
                  onAction = { if (it == SidebarConversationAction.Delete) deleteTarget = row else onConversationAction(it, row) },
                )
              }
            }
          }
          when {
            loading -> item("loading") {
              Box(Modifier.fillMaxWidth().height(44.dp).testTag("chat-sidebar-loading"),
                contentAlignment = Alignment.Center) {
                CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
              }
            }
            loadError -> item("retry") {
              SidebarRow(R.string.conversations_more_error, R.drawable.action_clock,
                "chat-sidebar-retry", onClick = onRetry)
            }
            nextOffset != null -> item("load-more-$nextOffset") {
              LaunchedEffect(state.open, nextOffset) {
                if (state.open) onLoadMore()
              }
              SidebarRow(R.string.conversations_load_more, R.drawable.action_clock,
                "chat-sidebar-load-more", onClick = onLoadMore)
            }
            recentRows.isEmpty() -> item("empty") {
              Text(stringResource(R.string.sidebar_no_conversations),
                Modifier.padding(horizontal = 10.dp, vertical = 12.dp), color = scheme.onSurfaceVariant)
            }
          }
        }
      }

      Row(
        Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("chat-sidebar-toolbar"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        val newChatLabel = stringResource(R.string.assistant_action_new_chat)
        Surface(
          onClick = onNew,
          enabled = !creatingConversation,
          shape = CircleShape,
          color = scheme.primaryContainer,
          contentColor = if (creatingConversation) scheme.onSurfaceVariant else scheme.primary,
          modifier = Modifier.testTag("chat-sidebar-new").semantics {
            contentDescription = newChatLabel
          },
        ) {
          Row(
            Modifier.heightIn(min = 44.dp).padding(horizontal = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Icon(painterResource(R.drawable.sidebar_compose), null, Modifier.size(20.dp))
            Text(stringResource(R.string.assistant_new_action), style = MaterialTheme.typography.labelLarge)
          }
        }
        Spacer(Modifier.weight(1f))
        Row(Modifier.background(scheme.surfaceContainerLow, CircleShape).padding(horizontal = 4.dp)) {
          SidebarIcon(R.string.conversations_search, R.drawable.sidebar_search, "chat-sidebar-search", onClick = onSearch)
          SidebarIcon(R.string.settings_title, R.drawable.sidebar_settings, "chat-sidebar-settings", onClick = onSettings)
        }
      }
    }
  }
}

@Composable
private fun SidebarIcon(
  @StringRes label: Int,
  @DrawableRes drawable: Int,
  tag: String,
  onClick: () -> Unit,
) {
  IconButton(onClick = onClick, modifier = Modifier.size(44.dp).testTag(tag)) {
    Icon(
      painterResource(drawable),
      stringResource(label),
      Modifier.size(22.dp),
      tint = MaterialTheme.colorScheme.onSurface,
    )
  }
}

@Composable
private fun SidebarSectionHeaderRow(
  title: String,
  trailing: (@Composable () -> Unit)? = null,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .padding(start = 10.dp, end = 6.dp, top = 8.dp, bottom = 2.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.SpaceBetween,
  ) {
    Text(
      text = title,
      style = MaterialTheme.typography.labelMedium,
      fontWeight = FontWeight.SemiBold,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    trailing?.invoke()
  }
}

@Composable
private fun SidebarRow(
  @StringRes label: Int,
  @DrawableRes icon: Int,
  tag: String,
  onClick: () -> Unit,
) {
  Row(
    Modifier
      .fillMaxWidth()
      .heightIn(min = 46.dp)
      .clip(MaterialTheme.shapes.small)
      .clickable(role = Role.Button, onClick = onClick)
      .padding(horizontal = 10.dp)
      .testTag(tag),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
      Icon(
        painterResource(icon),
        null,
        Modifier.size(21.dp),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
    Text(
      stringResource(label),
      Modifier.weight(1f),
      style = MaterialTheme.typography.bodyLarge,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      color = MaterialTheme.colorScheme.onSurface,
    )
  }
}


@Composable
private fun SidebarConversationRow(
  conversation: ConversationSummary,
  isSelected: Boolean,
  menuOpen: Boolean,
  unreadItem: ConversationUnreadItem?,
  hasUnreadSummary: Boolean,
  canDelete: Boolean,
  projectName: String? = null,
  onOpen: (String) -> Unit,
  onMenuChange: (Boolean) -> Unit,
  onAction: (SidebarConversationAction) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val unreadCount = resolveConversationRowUnreadCount(unreadItem, conversation.unreadCount, hasUnreadSummary)
  val running = unreadItem?.hasActiveRun ?: (!hasUnreadSummary && conversation.hasActiveRun)
  val isZh = androidx.compose.ui.platform.LocalConfiguration.current.locales[0].language.startsWith("zh")
  val relativeTime = SidebarOrdering.compactRelativeTime(
    iso = conversation.updatedAt,
    justNowLabel = stringResource(R.string.sidebar_time_just_now),
    yesterdayLabel = if (isZh) stringResource(R.string.sidebar_period_yesterday) else "1d",
    isZh = isZh,
  )
  val unreadDescription = if (unreadCount > 0) {
    pluralStringResource(R.plurals.conversations_unread_messages, unreadCount, unreadCount)
  } else null
  val canMarkRead = unreadCount > 0 && !(unreadItem?.transcriptId ?: conversation.transcriptId).isNullOrEmpty()
  val haptic = LocalHapticFeedback.current
  val viewConfiguration = LocalViewConfiguration.current
  val sidebarConfiguration = remember(viewConfiguration) {
    object : ViewConfiguration by viewConfiguration {
      override val longPressTimeoutMillis = 300L
    }
  }
  val visible = remember { MutableTransitionState(false) }
  var pendingAction by remember { mutableStateOf<SidebarConversationAction?>(null) }
  val openMenu by rememberUpdatedState { onMenuChange(true) }
  val latestMenuChange by rememberUpdatedState(onMenuChange)
  DisposableEffect(Unit) { onDispose { latestMenuChange(false) } }
  visible.targetState = menuOpen
  LaunchedEffect(visible.isIdle, menuOpen) {
    if (!menuOpen && visible.isIdle) {
      val action = pendingAction
      pendingAction = null
      action?.let(onAction)
    }
  }
  Box(Modifier.fillMaxWidth()) {
    CompositionLocalProvider(LocalViewConfiguration provides sidebarConfiguration) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp)
          .clip(MaterialTheme.shapes.small)
          .background(when {
            menuOpen -> scheme.secondaryContainer
            isSelected -> scheme.primaryContainer
            else -> Color.Transparent
          })
          .pointerInput(Unit) {
            awaitPointerEventScope {
              while (true) {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                if (event.type == PointerEventType.Press && event.buttons.isSecondaryPressed) {
                  event.changes.forEach { it.consume() }
                  openMenu()
                }
              }
            }
          }
          .combinedClickable(
            role = Role.Button,
            onClick = { onOpen(conversation.id) },
            onLongClickLabel = stringResource(R.string.conversations_more_actions),
            onLongClick = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); openMenu() },
            hapticFeedbackEnabled = false,
          )
          .semantics {
            selected = isSelected
            if (unreadDescription != null) stateDescription = unreadDescription
          }
          .padding(horizontal = 10.dp, vertical = if (projectName.isNullOrBlank()) 10.dp else 8.dp)
          .testTag("chat-sidebar-conversation-${conversation.id}"),
      ) {
        if (running || unreadCount > 0) {
          Box(Modifier.size(7.dp).background(scheme.primary, CircleShape))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Text(
            conversation.title.ifBlank { stringResource(R.string.assistant_action_new_chat) },
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          if (!projectName.isNullOrBlank()) {
            Text(
              projectName,
              style = MaterialTheme.typography.labelSmall,
              color = scheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
        if (relativeTime.isNotEmpty()) {
          Text(
            relativeTime,
            style = MaterialTheme.typography.labelSmall,
            color = scheme.onSurfaceVariant.copy(alpha = 0.85f),
          )
        }
      }
    }
    MoreCardMenu(visible, { onMenuChange(false) }, alignToStart = true, menuWidth = 220.dp, bottomClearance = 72.dp) {
      val selectAction: (SidebarConversationAction) -> Unit = {
        when (it) {
          SidebarConversationAction.MarkRead,
          SidebarConversationAction.Pin,
          SidebarConversationAction.Unpin,
          SidebarConversationAction.Archive,
          SidebarConversationAction.Unarchive -> {
            onMenuChange(false)
            onAction(it)
          }
          SidebarConversationAction.Rename,
          SidebarConversationAction.Share,
          SidebarConversationAction.Delete -> {
            pendingAction = it
            onMenuChange(false)
          }
        }
      }
      if (conversation.status == "archived") {
        SidebarMenuItem(SidebarConversationAction.Unarchive, R.string.conversations_unarchive, R.drawable.action_archive, selectAction)
        HorizontalDivider(Modifier.padding(horizontal = 12.dp))
        SidebarMenuItem(SidebarConversationAction.Delete, R.string.conversations_delete, R.drawable.action_delete, selectAction, canDelete)
      } else {
        if (canMarkRead) {
          SidebarMenuItem(SidebarConversationAction.MarkRead, R.string.conversations_mark_read, R.drawable.action_check_circle, selectAction)
        }
        if (conversation.status == "pinned") {
          SidebarMenuItem(SidebarConversationAction.Unpin, R.string.conversations_unpin, R.drawable.action_pin, selectAction)
        } else {
          SidebarMenuItem(SidebarConversationAction.Pin, R.string.conversations_pin, R.drawable.action_pin, selectAction)
        }
        SidebarMenuItem(SidebarConversationAction.Rename, R.string.conversations_rename, R.drawable.sidebar_compose, selectAction)
        SidebarMenuItem(SidebarConversationAction.Share, R.string.sidebar_share_conversation, R.drawable.message_share, selectAction)
        SidebarMenuItem(SidebarConversationAction.Archive, R.string.conversations_archive, R.drawable.action_archive, selectAction)
        HorizontalDivider(Modifier.padding(horizontal = 12.dp))
        SidebarMenuItem(SidebarConversationAction.Delete, R.string.conversations_delete, R.drawable.action_delete, selectAction, canDelete)
      }
    }
  }
}

@Composable
private fun SidebarMenuItem(
  action: SidebarConversationAction,
  @StringRes title: Int,
  @DrawableRes icon: Int,
  onAction: (SidebarConversationAction) -> Unit,
  enabled: Boolean = true,
) {
  val scheme = MaterialTheme.colorScheme
  val color = when {
    !enabled -> scheme.onSurface.copy(alpha = 0.38f)
    action == SidebarConversationAction.Delete -> scheme.error
    else -> scheme.onSurface
  }
  Row(
    Modifier.fillMaxWidth().heightIn(min = 44.dp)
      .clickable(enabled = enabled, role = Role.Button) { onAction(action) }
      .padding(horizontal = 14.dp)
      .testTag("chat-sidebar-action-${action.key}"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    Icon(painterResource(icon), contentDescription = null, Modifier.size(20.dp), tint = color)
    Text(stringResource(title), color = color, style = MaterialTheme.typography.bodyLarge)
  }
}
