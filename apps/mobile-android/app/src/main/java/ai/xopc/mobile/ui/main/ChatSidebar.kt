package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationUnreadItem
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.SpringSpec
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.changedToDownIgnoreConsumed
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.isSecondaryPressed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalConfiguration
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
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.math.abs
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

private fun VelocityTracker.addRootPointerChange(
  change: PointerInputChange,
  toRoot: (Offset) -> Offset,
) {
  if (change.changedToDownIgnoreConsumed()) {
    resetTracking()
    addPosition(change.uptimeMillis, toRoot(change.position))
    return
  }
  for (sample in change.historical) {
    addPosition(sample.uptimeMillis, toRoot(sample.position))
  }
  // Ignore stationary ACTION_UP timestamps so velocity does not collapse to zero at finger lift.
  if (!change.changedToUpIgnoreConsumed()) {
    addPosition(change.uptimeMillis, toRoot(change.position))
  }
}

internal fun Modifier.horizontalSwipe(
  enabled: Boolean = true,
  leftGestureEdge: Int = 0,
  rightGestureEdge: Int = 0,
  allowLeft: Boolean = true,
  allowRight: Boolean = true,
  respectExclusions: Boolean = false,
  enabledProvider: (() -> Boolean)? = null,
  onPrepare: (() -> Unit)? = null,
  onCancelPrepare: (() -> Unit)? = null,
  onDrag: (Float) -> Unit = {},
  onRelease: (Float, Float) -> Unit,
  onCancel: () -> Unit = {},
): Modifier = composed {
  val currentEnabled by rememberUpdatedState(enabledProvider ?: { enabled })
  val currentPrepare by rememberUpdatedState(onPrepare)
  val currentCancelPrepare by rememberUpdatedState(onCancelPrepare)
  val currentDrag by rememberUpdatedState(onDrag)
  val currentRelease by rememberUpdatedState(onRelease)
  val currentCancel by rememberUpdatedState(onCancel)
  val exclusions = if (respectExclusions) LocalHorizontalSwipeExclusions.current else null
  var hostCoordinates by remember { mutableStateOf<LayoutCoordinates?>(null) }
  onGloballyPositioned { coords ->
    hostCoordinates = if (coords.isAttached) coords else null
  }.pointerInput(leftGestureEdge, rightGestureEdge, allowLeft, allowRight, exclusions) {
    val toRoot: (Offset) -> Offset = { local ->
      val coords = hostCoordinates
      if (coords != null && coords.isAttached) coords.localToRoot(local) else local
    }
    awaitEachGesture {
      val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
      if (!currentEnabled()) return@awaitEachGesture
      if (down.position.x < leftGestureEdge || down.position.x > size.width - rightGestureEdge) return@awaitEachGesture
      val downRoot = toRoot(down.position)
      if (exclusions != null && exclusions.contains(downRoot)) return@awaitEachGesture
      val tracker = VelocityTracker()
      tracker.addRootPointerChange(down, toRoot)
      val touchSlop = viewConfiguration.touchSlop
      val maxFlingVelocity = viewConfiguration.maximumFlingVelocity
      var dragging = false
      var dragStartX = 0f
      var prepared = false
      var suppressedTap = false
      try {
        while (true) {
          val event = awaitPointerEvent(PointerEventPass.Initial)
          val change = event.changes.firstOrNull { it.id == down.id } ?: break
          if (change.isConsumed || event.changes.count { it.pressed } > 1) break
          if (!dragging && !currentEnabled()) break
          tracker.addRootPointerChange(change, toRoot)
          val offset = toRoot(change.position) - downRoot
          if (!change.pressed) {
            if (dragging) {
              dragging = false
              prepared = false
              change.consume()
              val velocityX = tracker.calculateVelocity(Velocity(maxFlingVelocity, maxFlingVelocity)).x
              currentRelease(offset.x - dragStartX, velocityX)
            } else if (suppressedTap) {
              change.consume()
            }
            break
          }
          if (!dragging) {
            if (!prepared && currentPrepare != null) {
              val earlyInAllowedDir = (allowRight && offset.x > touchSlop * 0.35f) ||
                (allowLeft && offset.x < -touchSlop * 0.35f)
              if (earlyInAllowedDir && abs(offset.x) > abs(offset.y)) {
                prepared = true
                currentPrepare?.invoke()
              }
            }
            when (classifyHorizontalSwipeMove(offset.x, offset.y, touchSlop, allowLeft, allowRight)) {
              HorizontalSwipeMoveDecision.Yield -> break
              HorizontalSwipeMoveDecision.Continue -> continue
              HorizontalSwipeMoveDecision.SuppressTapAndContinue -> {
                suppressedTap = true
                continue
              }
              HorizontalSwipeMoveDecision.StartDrag -> {
                dragging = true
                // Subtract only touchSlop so slow drags start cleanly at 0px without swallowing fast flicks.
                dragStartX = offset.x.coerceIn(-touchSlop, touchSlop)
              }
            }
          }
          change.consume()
          currentDrag(offset.x - dragStartX)
        }
      } finally {
        if (dragging) {
          currentCancel()
        } else if (prepared) {
          currentCancelPrepare?.invoke()
        }
      }
    }
  }
}

internal const val SIDEBAR_CONTENT_PARALLAX_FRACTION = 0.16f
internal const val SIDEBAR_OPEN_SPRING_STIFFNESS = 560f
internal const val SIDEBAR_CLOSE_SPRING_STIFFNESS = 680f
internal const val SIDEBAR_VISIBILITY_THRESHOLD = 0.0005f
private const val SIDEBAR_MOMENTUM_HORIZON_SEC = 0.16f
private const val SIDEBAR_MIN_COMMIT_TRAVEL_DP = 16f
private const val SIDEBAR_FLICK_SPEED_DP = 280f
private const val SIDEBAR_CANCEL_REVERSE_SPEED_DP = -280f
private const val SIDEBAR_DISTANCE_RATIO = 0.22f
private const val SIDEBAR_MAX_DISTANCE_THRESHOLD_DP = 68f

internal fun shouldSwitchSidebar(travelDp: Float, speedDp: Float, widthDp: Float): Boolean {
  if (widthDp <= 0f || speedDp <= SIDEBAR_CANCEL_REVERSE_SPEED_DP) return false
  val thresholdDp = minOf(widthDp * SIDEBAR_DISTANCE_RATIO, SIDEBAR_MAX_DISTANCE_THRESHOLD_DP)
  if (travelDp >= SIDEBAR_MIN_COMMIT_TRAVEL_DP && speedDp >= SIDEBAR_FLICK_SPEED_DP) return true
  val projectedDp = travelDp + speedDp * SIDEBAR_MOMENTUM_HORIZON_SEC
  return travelDp >= SIDEBAR_MIN_COMMIT_TRAVEL_DP && projectedDp >= thresholdDp
}

internal fun sidebarSpringSpec(opening: Boolean): SpringSpec<Float> = spring(
  dampingRatio = Spring.DampingRatioNoBouncy,
  stiffness = if (opening) SIDEBAR_OPEN_SPRING_STIFFNESS else SIDEBAR_CLOSE_SPRING_STIFFNESS,
  visibilityThreshold = SIDEBAR_VISIBILITY_THRESHOLD,
)

internal fun sidebarSettleInitialVelocity(
  from: Float,
  target: Float,
  rawVelocity: Float,
  stiffness: Float,
): Float {
  val remaining = target - from
  if (remaining == 0f || rawVelocity == 0f) return 0f
  // For a critically damped spring (zeta = 1), x(t) approaches target monotonically without overshoot
  // whenever forward velocity <= omega0 * |remaining|.
  val omega0 = sqrt(stiffness)
  val maxForward = minOf(omega0 * abs(remaining), 14f)
  return if (remaining > 0f) {
    rawVelocity.coerceIn(-4f, maxForward)
  } else {
    rawVelocity.coerceIn(-maxForward, 4f)
  }
}

@Stable
internal class ChatSidebarState {
  private var _open by mutableStateOf(false)
  var open: Boolean
    get() = _open
    set(value) {
      if (_open == value) return
      _open = value
      if (!dragging) {
        launchSettle(value)
      }
    }

  var progress by mutableFloatStateOf(0f)
    private set
  private var preparing by mutableStateOf(false)
  private var dragOrigin: Float? = null
  private var releaseVelocity = 0f
  var motionRevision by mutableIntStateOf(0)
    private set
  private var motionScope: CoroutineScope? = null
  private var motionAllowed: Boolean = true
  private var settleJob: Job? = null

  val visible by derivedStateOf { _open || preparing || progress > 0f }
  val dragging: Boolean get() = dragOrigin != null

  internal fun bindMotion(scope: CoroutineScope, allowed: Boolean) {
    val scopeChanged = motionScope !== scope
    motionScope = scope
    motionAllowed = allowed
    if (!dragging) {
      val target = if (_open) 1f else 0f
      if (!allowed) {
        settleJob?.cancel()
        settleJob = null
        progress = target
      } else if (progress != target && (scopeChanged || settleJob?.isActive != true)) {
        launchSettle(_open)
      }
    }
  }

  internal fun unbindMotion(scope: CoroutineScope) {
    if (motionScope === scope) {
      settleJob?.cancel()
      settleJob = null
      motionScope = null
    }
  }

  fun prepareDrag() {
    if (!_open && !dragging && progress == 0f) {
      preparing = true
    }
  }

  fun cancelPrepare() {
    if (preparing && !dragging) {
      preparing = false
    }
  }

  fun drag(distance: Float, width: Float) {
    if (width <= 0f) return
    if (!dragging) {
      settleJob?.cancel()
      settleJob = null
      preparing = false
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
    dragOrigin = null
    preparing = false
    releaseVelocity = if (width > 0f) speed / width else 0f
    motionRevision++
    if (commit) {
      _open = opening
    }
    launchSettle(_open)
    return commit
  }

  fun finishDrag(velocity: Float = 0f) {
    dragOrigin = null
    preparing = false
    releaseVelocity = velocity
    motionRevision++
    launchSettle(_open)
  }

  private fun launchSettle(targetOpen: Boolean) {
    val target = if (targetOpen) 1f else 0f
    val velocity = releaseVelocity
    releaseVelocity = 0f
    settleJob?.cancel()
    settleJob = null
    val scope = motionScope ?: return
    if (!motionAllowed || progress == target) {
      progress = target
      return
    }
    val revision = motionRevision
    val stiffness = if (targetOpen) SIDEBAR_OPEN_SPRING_STIFFNESS else SIDEBAR_CLOSE_SPRING_STIFFNESS
    val initialVelocity = sidebarSettleInitialVelocity(progress, target, velocity, stiffness)
    val spec = sidebarSpringSpec(opening = targetOpen)
    // Start UNDISPATCHED so the spring registers for the immediate next VSYNC frame with zero gap after ACTION_UP.
    settleJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
      try {
        animate(
          initialValue = progress,
          targetValue = target,
          initialVelocity = initialVelocity,
          animationSpec = spec,
        ) { value, _ ->
          if (motionRevision == revision) {
            progress = value.coerceIn(0f, 1f)
          }
        }
        if (motionRevision == revision) {
          progress = target
        }
      } catch (e: CancellationException) {
        throw e
      }
    }
  }
}

internal fun resolveSidebarUserDisplayName(
  bootstrapDisplayName: String?,
  cloudProfileEmail: String?,
  bootstrapEmail: String?,
  profileName: String?,
): String = listOf(bootstrapDisplayName, cloudProfileEmail, bootstrapEmail, profileName)
  .firstNotNullOfOrNull { it?.trim()?.takeIf(String::isNotEmpty) }
  ?: "XOPC"

internal fun resolveSidebarUserInitial(displayName: String): String {
  val trimmed = displayName.trim()
  if (trimmed.isEmpty()) return "X"
  val cp = trimmed.codePointAt(0)
  return String(Character.toChars(cp)).uppercase()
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
  onSettings: () -> Unit,
  onNew: () -> Unit,
  canDelete: (ConversationSummary) -> Boolean,
  onConversationAction: (SidebarConversationAction, ConversationSummary) -> Unit,
  actionError: String? = null,
  sidebarDisplay: SidebarDisplayState = SidebarDisplayState(),
  hiddenConversationIds: Set<String> = emptySet(),
  displayActions: SidebarDisplayActions = SidebarDisplayActions(),
  userDisplayName: String = "XOPC",
  connectedCapabilities: List<SidebarCapabilityTile> = emptyList(),
  onConnectApps: () -> Unit = {},
) {
  val listState = rememberLazyListState()
  val motionAllowed = rememberMotionAllowed()
  val motionScope = rememberCoroutineScope()
  SideEffect {
    state.bindMotion(motionScope, motionAllowed)
  }
  DisposableEffect(state, motionScope) {
    onDispose { state.unbindMotion(motionScope) }
  }
  if (!state.visible) return
  val recentRows = remember(recentConversations, hiddenConversationIds, sidebarDisplay.filter) {
    recentConversations.filter { it.id !in hiddenConversationIds && it.matchesSidebarFilter(sidebarDisplay.filter) }
  }
  val archivedRows = remember(sidebarDisplay.archivedConversations, hiddenConversationIds, sidebarDisplay.filter) {
    sidebarDisplay.archivedConversations.filter { it.id !in hiddenConversationIds && it.matchesSidebarFilter(sidebarDisplay.filter) }
  }
  val recentPinned = remember(recentRows) {
    recentRows.filter { it.status == "pinned" }
  }
  val recentUnpinned = remember(recentRows) {
    recentRows.filterNot { it.status == "pinned" }
  }
  val recentPeriods = remember(recentUnpinned) {
    SidebarOrdering.groupRecentByPeriod(recentUnpinned)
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
  val edgeOverlapPx = with(density) { 4.dp.toPx() }
  val drawerShape = remember {
    RoundedCornerShape(
      topEnd = XopcDesignTokens.RadiusLg.dp,
      bottomEnd = XopcDesignTokens.RadiusLg.dp,
    )
  }
  val isZh = LocalConfiguration.current.locales[0].language.startsWith("zh")
  val justNowLabel = stringResource(R.string.sidebar_time_just_now)
  val yesterdayLabel = if (isZh) stringResource(R.string.sidebar_period_yesterday) else "1d"
  val rowFormat = remember(isZh, justNowLabel, yesterdayLabel) {
    SidebarRowFormat(isZh = isZh, justNowLabel = justNowLabel, yesterdayLabel = yesterdayLabel)
  }
  val viewConfiguration = LocalViewConfiguration.current
  val sidebarViewConfiguration = remember(viewConfiguration) {
    object : ViewConfiguration by viewConfiguration {
      override val longPressTimeoutMillis = 300L
    }
  }
  val scrimInteraction = remember { MutableInteractionSource() }
  Box(
    Modifier
      .fillMaxSize()
      .horizontalSwipe(
        enabledProvider = { state.open && widthPx > 0f && menuId == null },
        allowRight = false,
        onDrag = { state.drag(it, widthPx) },
        onRelease = { distance, speed ->
          if (state.release(distance, speed, widthPx, density.density, opening = false)) onClose()
        },
        onCancel = { state.finishDrag() },
      ),
  ) {
    val scrimColor = ai.xopc.mobile.theme.LocalStatusColors.current.scrim
    Box(
      Modifier
        .matchParentSize()
        .graphicsLayer { alpha = state.progress }
        .background(scrimColor)
        .then(
          if (state.open) {
            Modifier
              .clickable(
                interactionSource = scrimInteraction,
                indication = null,
                role = Role.Button,
                onClick = onClose,
              )
              .semantics { contentDescription = dismissLabel }
              .testTag("chat-sidebar-scrim")
          } else {
            Modifier
          },
        ),
    )
    // Soft GPU-composited trailing edge depth behind the drawer's rounded right edge.
    Box(
      Modifier
        .align(BiasAbsoluteAlignment(-1f, 0f))
        .width(20.dp)
        .fillMaxHeight()
        .graphicsLayer {
          val p = state.progress
          alpha = p
          translationX = p * widthPx - edgeOverlapPx
        }
        .background(
          Brush.horizontalGradient(
            colors = listOf(Color.Black.copy(alpha = 0.12f), Color.Transparent),
          ),
        ),
    )
    Column(
      Modifier
        .align(BiasAbsoluteAlignment(-1f, 0f))
        .width(width)
        .fillMaxHeight()
        .graphicsLayer {
          translationX = (state.progress - 1f) * size.width
          shape = drawerShape
          clip = true
        }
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
      val activeProjectId = remember(selectedConversationId, recentRows, sidebarDisplay) {
        selectedConversationId?.let { id ->
          recentRows.firstOrNull { it.id == id }?.projectId
            ?: sidebarDisplay.pinnedSessions.firstOrNull { it.id == id }?.projectId
            ?: sidebarDisplay.projectGroups.firstNotNullOfOrNull { g -> g.sessions.firstOrNull { it.id == id }?.projectId }
        }
      }
      val settingsLabel = stringResource(R.string.settings_title)
      val userInitial = remember(userDisplayName) { resolveSidebarUserInitial(userDisplayName) }
      Row(
        Modifier
          .fillMaxWidth()
          .padding(start = 4.dp, end = 2.dp, top = 8.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Row(
          modifier = Modifier
            .weight(1f)
            .heightIn(min = 42.dp)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onSettings)
            .padding(end = 8.dp)
            .semantics { contentDescription = "$userDisplayName, $settingsLabel" }
            .testTag("chat-sidebar-settings"),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Box(
            modifier = Modifier
              .size(34.dp)
              .clip(CircleShape)
              .background(scheme.primaryContainer),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              text = userInitial,
              style = MaterialTheme.typography.titleSmall,
              fontWeight = FontWeight.SemiBold,
              color = scheme.primary,
              maxLines = 1,
            )
          }
          Text(
            text = userDisplayName,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
          )
        }
        IconButton(
          onClick = onSearch,
          modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .background(scheme.surfaceContainer)
            .testTag("chat-sidebar-search"),
        ) {
          Icon(
            painterResource(R.drawable.sidebar_search),
            contentDescription = stringResource(R.string.conversations_search),
            modifier = Modifier.size(19.dp),
            tint = scheme.onSurface,
          )
        }
        SidebarDisplayOptionsButton(sidebarDisplay, activeProjectId, displayActions)
      }

      if (actionError != null) XopcInlineBanner(actionError, tone = XopcBannerTone.Danger)
      var inboxCollapsed by remember { mutableStateOf(false) }
      var pinnedExpanded by remember { mutableStateOf(false) }
      CompositionLocalProvider(
        LocalViewConfiguration provides sidebarViewConfiguration,
        LocalSidebarRowFormat provides rowFormat,
      ) {
      LazyColumn(
        Modifier.weight(1f).fillMaxWidth().testTag("chat-sidebar-list"),
        state = listState,
        verticalArrangement = Arrangement.spacedBy(2.dp),
        contentPadding = PaddingValues(bottom = 12.dp),
      ) {
        if (sidebarDisplay.filter != SidebarSessionFilter.All || sidebarDisplay.archivedOnly) {
          item("active-filter-chip") {
            val chipText = when {
              sidebarDisplay.archivedOnly && sidebarDisplay.filter != SidebarSessionFilter.All -> {
                val filterValue = stringResource(
                  if (sidebarDisplay.filter == SidebarSessionFilter.Automation) R.string.sidebar_filter_automation
                  else R.string.sidebar_filter_chat,
                )
                "${stringResource(R.string.conversations_archived)} · $filterValue"
              }
              sidebarDisplay.archivedOnly -> stringResource(R.string.conversations_archived)
              else -> {
                val filterValue = stringResource(
                  if (sidebarDisplay.filter == SidebarSessionFilter.Automation) R.string.sidebar_filter_automation
                  else R.string.sidebar_filter_chat,
                )
                stringResource(R.string.sidebar_filter_chip, filterValue)
              }
            }
            Row(
              Modifier
                .padding(horizontal = 10.dp, vertical = 4.dp)
                .clip(CircleShape)
                .background(scheme.primaryContainer)
                .padding(start = 10.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
              Text(
                chipText,
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.Medium,
                color = scheme.primary,
              )
              IconButton(
                onClick = {
                  if (sidebarDisplay.filter != SidebarSessionFilter.All) {
                    displayActions.onSelectFilter(SidebarSessionFilter.All)
                  }
                  if (sidebarDisplay.archivedOnly) {
                    displayActions.onToggleArchivedOnly(false)
                  }
                },
                modifier = Modifier.size(20.dp).testTag("chat-sidebar-filter-clear"),
              ) {
                Icon(
                  painterResource(R.drawable.action_close),
                  contentDescription = stringResource(R.string.sidebar_filter_clear),
                  modifier = Modifier.size(12.dp),
                  tint = scheme.primary,
                )
              }
            }
          }
        }
        if (sidebarDisplay.archivedOnly) {
          item("archived-heading") {
            SidebarSectionHeaderRow(title = stringResource(R.string.conversations_archived))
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
              SidebarSectionHeaderRow(title = stringResource(R.string.conversations_pinned))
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
              val unpinned = SidebarOrdering.filterUnpinned(group.sessions, pinnedIds)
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
                        key(row.id) {
                          SidebarConversationRow(
                            row, row.id == selectedConversationId, menuId == row.id,
                            unreadByConversation[row.id], hasUnreadSummary, canDelete(row),
                            projectName = null,
                            onOpen = onRecent,
                            onMenuChange = { if (it) menuId = row.id else if (menuId == row.id) menuId = null },
                            onAction = { if (it == SidebarConversationAction.Delete) deleteTarget = row else onConversationAction(it, row) },
                          )
                        }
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
            val inbox = SidebarOrdering.filterUnpinned(
              sidebarDisplay.inboxSessions.filterNot { it.id in hiddenConversationIds },
              pinnedIds,
            )
            if (inbox.isNotEmpty()) {
              if (sidebarDisplay.projectGroups.isNotEmpty()) {
                item("inbox-divider") { HorizontalDivider(Modifier.padding(horizontal = 8.dp, vertical = 6.dp)) }
              }
              item("inbox-heading") {
                Row(
                  Modifier
                    .fillMaxWidth()
                    .clip(MaterialTheme.shapes.small)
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
          val pinned = recentPinned
          if (pinned.isNotEmpty()) {
            val pinnedSlice = SidebarPreferencesStore.resolvePinnedVisibility(
              pinned, selectedConversationId, pinnedExpanded,
            ) { it.id }
            item("pinned-heading") {
              SidebarSectionHeaderRow(title = stringResource(R.string.conversations_pinned))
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
          val periods = recentPeriods
          if (periods.isEmpty()) {
            item("recent-heading") {
              SidebarSectionHeaderRow(title = stringResource(R.string.conversations_recent))
            }
          } else {
            periods.forEach { (period, rows) ->
              val titleRes = when (period) {
                SidebarRecentPeriod.Today -> R.string.sidebar_period_today
                SidebarRecentPeriod.Yesterday -> R.string.sidebar_period_yesterday
                SidebarRecentPeriod.Older -> R.string.sidebar_period_older
              }
              item("period-${period.name}") {
                SidebarSectionHeaderRow(title = stringResource(titleRes))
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
        val connectAppsLabel = stringResource(R.string.connect_apps_title)
        val miniTileShape = remember { RoundedCornerShape(6.dp) }
        val miniHaloShape = remember { RoundedCornerShape(7.dp) }
        Surface(
          onClick = onConnectApps,
          shape = CircleShape,
          color = scheme.surfaceContainer,
          modifier = Modifier
            .heightIn(min = 44.dp)
            .semantics { contentDescription = connectAppsLabel }
            .testTag("chat-sidebar-connect-apps"),
        ) {
          Row(
            modifier = Modifier
              .heightIn(min = 44.dp)
              .padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy((-5).dp),
          ) {
            if (connectedCapabilities.isEmpty()) {
              Box(
                modifier = Modifier
                  .background(scheme.surfaceContainer, miniHaloShape)
                  .padding(1.dp),
                contentAlignment = Alignment.Center,
              ) {
                Box(
                  modifier = Modifier
                    .size(22.dp)
                    .clip(miniTileShape)
                    .background(scheme.surfaceContainerHigh),
                  contentAlignment = Alignment.Center,
                ) {
                  Icon(
                    painterResource(R.drawable.more_connections),
                    contentDescription = null,
                    modifier = Modifier.size(13.dp),
                    tint = scheme.onSurfaceVariant,
                  )
                }
              }
            } else {
              connectedCapabilities.take(3).forEach { tile ->
                key(tile.id) {
                  Box(
                    modifier = Modifier
                      .background(scheme.surfaceContainer, miniHaloShape)
                      .padding(1.dp),
                    contentAlignment = Alignment.Center,
                  ) {
                    CapabilityLogo(
                      reference = tile.iconUrl,
                      origin = tile.origin,
                      label = if (tile.preferFallbackIcon) "" else tile.name,
                      fallback = tile.fallbackIcon,
                      extent = 22.dp,
                      shape = miniTileShape,
                    )
                  }
                }
              }
            }
            Box(
              modifier = Modifier
                .background(scheme.surfaceContainer, miniHaloShape)
                .padding(1.dp),
              contentAlignment = Alignment.Center,
            ) {
              Box(
                modifier = Modifier
                  .size(22.dp)
                  .clip(miniTileShape)
                  .background(scheme.onSurface),
                contentAlignment = Alignment.Center,
              ) {
                Icon(
                  painterResource(R.drawable.action_add),
                  contentDescription = null,
                  modifier = Modifier.size(13.dp),
                  tint = scheme.surface,
                )
              }
            }
          }
        }
      }
    }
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


@Immutable
private data class SidebarRowFormat(
  val isZh: Boolean,
  val justNowLabel: String,
  val yesterdayLabel: String,
)

private val LocalSidebarRowFormat = staticCompositionLocalOf {
  SidebarRowFormat(isZh = false, justNowLabel = "", yesterdayLabel = "1d")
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
  val format = LocalSidebarRowFormat.current
  val relativeTime = remember(conversation.updatedAt, format) {
    SidebarOrdering.compactRelativeTime(
      iso = conversation.updatedAt,
      justNowLabel = format.justNowLabel,
      yesterdayLabel = format.yesterdayLabel,
      isZh = format.isZh,
    )
  }
  val unreadDescription = if (unreadCount > 0) {
    pluralStringResource(R.plurals.conversations_unread_messages, unreadCount, unreadCount)
  } else null
  val canMarkRead = unreadCount > 0 && !(unreadItem?.transcriptId ?: conversation.transcriptId).isNullOrEmpty()
  val haptic = LocalHapticFeedback.current
  val openMenu by rememberUpdatedState { onMenuChange(true) }
  var mountMenu by remember { mutableStateOf(false) }
  if (menuOpen && !mountMenu) mountMenu = true
  Box(Modifier.fillMaxWidth()) {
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
          onLongClick = { haptic.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate); openMenu() },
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
      if (!conversation.activeScheduleMode.isNullOrBlank()) {
        Icon(
          painterResource(if (conversation.activeScheduleMode == "direct") R.drawable.action_clock else R.drawable.action_eye),
          contentDescription = null,
          modifier = Modifier.size(13.dp),
          tint = ai.xopc.mobile.theme.LocalStatusColors.current.success,
        )
      }
      if (conversation.isAutomationSetup) {
        Icon(
          painterResource(R.drawable.action_bolt),
          contentDescription = null,
          modifier = Modifier.size(13.dp),
          tint = scheme.onSurfaceVariant,
        )
      } else if (conversation.isAutomationRun) {
        Icon(
          painterResource(R.drawable.action_clock),
          contentDescription = null,
          modifier = Modifier.size(13.dp),
          tint = scheme.onSurfaceVariant,
        )
      }
      if (relativeTime.isNotEmpty()) {
        Text(
          relativeTime,
          style = MaterialTheme.typography.labelSmall,
          color = scheme.onSurfaceVariant.copy(alpha = 0.85f),
        )
      }
    }
    if (mountMenu) {
      SidebarConversationContextMenu(
        conversation = conversation,
        menuOpen = menuOpen,
        canMarkRead = canMarkRead,
        canDelete = canDelete,
        onMenuChange = onMenuChange,
        onAction = onAction,
        onUnmounted = { mountMenu = false },
      )
    }
  }
}

@Composable
private fun SidebarConversationContextMenu(
  conversation: ConversationSummary,
  menuOpen: Boolean,
  canMarkRead: Boolean,
  canDelete: Boolean,
  onMenuChange: (Boolean) -> Unit,
  onAction: (SidebarConversationAction) -> Unit,
  onUnmounted: () -> Unit,
) {
  val visible = remember { MutableTransitionState(false) }
  var pendingAction by remember { mutableStateOf<SidebarConversationAction?>(null) }
  val latestMenuChange by rememberUpdatedState(onMenuChange)
  val latestAction by rememberUpdatedState(onAction)
  val latestUnmounted by rememberUpdatedState(onUnmounted)
  DisposableEffect(Unit) {
    onDispose {
      latestMenuChange(false)
      val action = pendingAction
      pendingAction = null
      action?.let(latestAction)
    }
  }
  visible.targetState = menuOpen
  LaunchedEffect(visible.isIdle, menuOpen) {
    if (!menuOpen && visible.isIdle) {
      val action = pendingAction
      pendingAction = null
      action?.let(latestAction)
      latestUnmounted()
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
