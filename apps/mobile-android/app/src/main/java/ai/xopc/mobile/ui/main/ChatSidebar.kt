package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationUnreadItem
import ai.xopc.mobile.theme.themedCorners
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.SpringSpec
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAbsoluteAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.changedToDownIgnoreConsumed
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.isSecondaryPressed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.layoutId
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
import androidx.compose.ui.unit.Constraints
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

internal const val HORIZONTAL_SWIPE_DIRECTION_RATIO: Float = 1.75f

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
  if (absX >= touchSlop && absX >= absY * HORIZONTAL_SWIPE_DIRECTION_RATIO) {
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
              if (earlyInAllowedDir && abs(offset.x) >= abs(offset.y) * HORIZONTAL_SWIPE_DIRECTION_RATIO) {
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
  var menuAnchor by remember { mutableStateOf<SidebarConversationMenuAnchor?>(null) }
  var menuOpen by remember { mutableStateOf(false) }
  var sidebarRootBounds by remember { mutableStateOf(Rect.Zero) }
  val menuId = if (menuOpen) menuAnchor?.conversation?.id else null
  var deleteTarget by remember { mutableStateOf<ConversationSummary?>(null) }
  val openConversationMenu: (ConversationSummary, String?, Rect) -> Unit = { row, proj, bounds ->
    menuAnchor = SidebarConversationMenuAnchor(row, proj, bounds)
    menuOpen = true
  }
  LaunchedEffect(state.open) {
    if (!state.open) {
      menuOpen = false
      menuAnchor = null
      deleteTarget = null
    }
  }
  BackHandler(enabled = menuOpen) {
    menuOpen = false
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
      .onGloballyPositioned { sidebarRootBounds = it.boundsInRoot() }
      .horizontalSwipe(
        enabledProvider = { state.open && widthPx > 0f && !menuOpen && menuAnchor == null },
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
          if (menuOpen && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            Modifier.blur(3.dp)
          } else {
            Modifier
          },
        )
        .then(
          if (state.open && !menuOpen) {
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
          .padding(start = 2.dp, top = 4.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Row(
          modifier = Modifier
            .weight(1f)
            .heightIn(min = 44.dp)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onSettings)
            .padding(end = 6.dp)
            .semantics { contentDescription = "$userDisplayName, $settingsLabel" }
            .testTag("chat-sidebar-settings"),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
          Box(
            modifier = Modifier
              .size(30.dp)
              .clip(CircleShape)
              .background(scheme.primaryContainer),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              text = userInitial,
              style = MaterialTheme.typography.labelLarge,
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
        val searchLabel = stringResource(R.string.conversations_search)
        val searchInteraction = remember { MutableInteractionSource() }
        // Each 36dp visual circle sits inside a 40x44dp hit target (2dp side inset each) + 6dp row gap = 10dp visual gap.
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Box(
            modifier = Modifier
              .size(width = 40.dp, height = 44.dp)
              .clickable(
                interactionSource = searchInteraction,
                indication = null,
                role = Role.Button,
                onClick = onSearch,
              )
              .semantics { contentDescription = searchLabel }
              .testTag("chat-sidebar-search"),
            contentAlignment = Alignment.Center,
          ) {
            Box(
              modifier = Modifier
                .size(36.dp)
                .clip(CircleShape)
                .background(scheme.background)
                .indication(searchInteraction, LocalIndication.current),
              contentAlignment = Alignment.Center,
            ) {
              Icon(
                painterResource(R.drawable.sidebar_search),
                contentDescription = null,
                modifier = Modifier.size(16.5.dp),
                tint = scheme.onSurface,
              )
            }
          }
          SidebarDisplayOptionsButton(sidebarDisplay, activeProjectId, displayActions)
        }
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
            val proj = row.projectId?.let { sidebarDisplay.projectNames[it] }
            SidebarConversationRow(
              row, row.id == selectedConversationId, menuId == row.id,
              unreadByConversation[row.id], hasUnreadSummary,
              projectName = proj,
              onOpen = onRecent,
              onOpenMenu = { bounds -> openConversationMenu(row, proj, bounds) },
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
              val proj = row.projectId?.let { sidebarDisplay.projectNames[it] }
              SidebarConversationRow(
                row, row.id == selectedConversationId, menuId == row.id,
                unreadByConversation[row.id], hasUnreadSummary,
                projectName = proj,
                onOpen = onRecent,
                onOpenMenu = { bounds -> openConversationMenu(row, proj, bounds) },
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
                            unreadByConversation[row.id], hasUnreadSummary,
                            projectName = null,
                            onOpen = onRecent,
                            onOpenMenu = { bounds -> openConversationMenu(row, null, bounds) },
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
                    unreadByConversation[row.id], hasUnreadSummary,
                    projectName = null,
                    onOpen = onRecent,
                    onOpenMenu = { bounds -> openConversationMenu(row, null, bounds) },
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
              val proj = row.projectId?.let { sidebarDisplay.projectNames[it] }
              SidebarConversationRow(
                row, row.id == selectedConversationId, menuId == row.id,
                unreadByConversation[row.id], hasUnreadSummary,
                projectName = proj,
                onOpen = onRecent,
                onOpenMenu = { bounds -> openConversationMenu(row, proj, bounds) },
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
                val proj = row.projectId?.let { sidebarDisplay.projectNames[it] }
                SidebarConversationRow(
                  row, row.id == selectedConversationId, menuId == row.id,
                  unreadByConversation[row.id], hasUnreadSummary,
                  projectName = proj,
                  onOpen = onRecent,
                  onOpenMenu = { bounds -> openConversationMenu(row, proj, bounds) },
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
        Modifier.fillMaxWidth().padding(vertical = 4.dp).testTag("chat-sidebar-toolbar"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        val newChatLabel = stringResource(R.string.assistant_action_new_chat)
        val newChatTint = if (creatingConversation) scheme.onSurfaceVariant else scheme.primary
        val newChatInteraction = remember { MutableInteractionSource() }
        Box(
          modifier = Modifier
            .height(44.dp)
            .clickable(
              enabled = !creatingConversation,
              interactionSource = newChatInteraction,
              indication = null,
              role = Role.Button,
              onClick = onNew,
            )
            .semantics { contentDescription = newChatLabel }
            .testTag("chat-sidebar-new"),
          contentAlignment = Alignment.Center,
        ) {
          Row(
            modifier = Modifier
              .height(34.dp)
              .clip(CircleShape)
              .background(scheme.primaryContainer)
              .indication(newChatInteraction, LocalIndication.current)
              .padding(start = 10.dp, end = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Icon(painterResource(R.drawable.sidebar_compose), null, Modifier.size(16.dp), tint = newChatTint)
            Text(
              stringResource(R.string.assistant_new_action),
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.SemiBold,
              color = newChatTint,
            )
          }
        }
        Spacer(Modifier.weight(1f))
        val connectAppsLabel = stringResource(R.string.connect_apps_title)
        val connectInteraction = remember { MutableInteractionSource() }
        val miniTileShape = remember { RoundedCornerShape(5.5.dp) }
        val miniHaloShape = remember { RoundedCornerShape(7.dp) }
        Box(
          modifier = Modifier
            .height(44.dp)
            .clickable(
              interactionSource = connectInteraction,
              indication = null,
              role = Role.Button,
              onClick = onConnectApps,
            )
            .semantics { contentDescription = connectAppsLabel }
            .testTag("chat-sidebar-connect-apps"),
          contentAlignment = Alignment.Center,
        ) {
          Row(
            modifier = Modifier
              .height(32.dp)
              .clip(CircleShape)
              .background(scheme.background)
              .indication(connectInteraction, LocalIndication.current)
              .padding(horizontal = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Row(
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy((-4).dp),
            ) {
              if (connectedCapabilities.isEmpty()) {
                Box(
                  modifier = Modifier
                    .size(20.dp)
                    .clip(miniTileShape)
                    .background(scheme.surface),
                  contentAlignment = Alignment.Center,
                ) {
                  Icon(
                    painterResource(R.drawable.more_connections),
                    contentDescription = null,
                    modifier = Modifier.size(11.dp),
                    tint = scheme.onSurfaceVariant,
                  )
                }
              } else {
                connectedCapabilities.take(3).forEach { tile ->
                  key(tile.id) {
                    Box(
                      modifier = Modifier
                        .background(scheme.background, miniHaloShape)
                        .padding(1.5.dp),
                      contentAlignment = Alignment.Center,
                    ) {
                      CapabilityLogo(
                        reference = tile.iconUrl,
                        origin = tile.origin,
                        label = if (tile.preferFallbackIcon) "" else tile.name,
                        fallback = tile.fallbackIcon,
                        extent = 19.dp,
                        shape = miniTileShape,
                      )
                    }
                  }
                }
              }
            }
            Spacer(Modifier.width(3.dp))
            Box(
              modifier = Modifier
                .size(20.dp)
                .clip(miniTileShape)
                .background(scheme.surfaceContainer),
              contentAlignment = Alignment.Center,
            ) {
              Icon(
                painterResource(R.drawable.action_add),
                contentDescription = null,
                modifier = Modifier.size(11.dp),
                tint = scheme.onSurfaceVariant,
              )
            }
          }
        }
      }
    }
    val activeAnchor = menuAnchor
    if (activeAnchor != null) {
      val resolvedConversation = recentRows.firstOrNull { it.id == activeAnchor.conversation.id }
        ?: archivedRows.firstOrNull { it.id == activeAnchor.conversation.id }
        ?: sidebarDisplay.pinnedSessions.firstOrNull { it.id == activeAnchor.conversation.id }
        ?: sidebarDisplay.projectGroups.firstNotNullOfOrNull { g -> g.sessions.firstOrNull { it.id == activeAnchor.conversation.id } }
        ?: sidebarDisplay.inboxSessions.firstOrNull { it.id == activeAnchor.conversation.id }
      LaunchedEffect(resolvedConversation, menuOpen) {
        if (menuOpen && resolvedConversation == null) {
          menuOpen = false
        }
      }
      val liveConversation = resolvedConversation ?: activeAnchor.conversation
      CompositionLocalProvider(LocalSidebarRowFormat provides rowFormat) {
        SidebarConversationSpotlightOverlay(
          anchor = activeAnchor.copy(conversation = liveConversation),
          sidebarRootBounds = sidebarRootBounds,
          drawerWidth = width,
          menuOpen = menuOpen,
          unreadItem = unreadByConversation[liveConversation.id],
          hasUnreadSummary = hasUnreadSummary,
          canDelete = canDelete(liveConversation),
          onDismiss = { menuOpen = false },
          onAction = { action ->
            if (action == SidebarConversationAction.Delete) deleteTarget = liveConversation
            else onConversationAction(action, liveConversation)
          },
          onUnmounted = { menuAnchor = null },
        )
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

@Immutable
private data class SidebarConversationMenuAnchor(
  val conversation: ConversationSummary,
  val projectName: String?,
  val rowBoundsInRoot: Rect,
)

@Composable
private fun SidebarConversationRow(
  conversation: ConversationSummary,
  isSelected: Boolean,
  menuOpen: Boolean,
  unreadItem: ConversationUnreadItem?,
  hasUnreadSummary: Boolean,
  projectName: String? = null,
  onOpen: (String) -> Unit,
  onOpenMenu: (Rect) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val unreadCount = resolveConversationRowUnreadCount(unreadItem, conversation.unreadCount, hasUnreadSummary)
  val running = unreadItem?.hasActiveRun ?: (!hasUnreadSummary && conversation.hasActiveRun)
  val unreadDescription = if (unreadCount > 0) {
    pluralStringResource(R.plurals.conversations_unread_messages, unreadCount, unreadCount)
  } else null
  val haptic = LocalHapticFeedback.current
  var rowBoundsInRoot by remember { mutableStateOf(Rect.Zero) }
  val triggerMenu by rememberUpdatedState { onOpenMenu(rowBoundsInRoot) }
  Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
    modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp)
      .onGloballyPositioned { rowBoundsInRoot = it.boundsInRoot() }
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
              triggerMenu()
            }
          }
        }
      }
      .combinedClickable(
        role = Role.Button,
        onClick = { onOpen(conversation.id) },
        onLongClickLabel = stringResource(R.string.conversations_more_actions),
        onLongClick = { haptic.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate); triggerMenu() },
        hapticFeedbackEnabled = false,
      )
      .semantics {
        selected = isSelected
        if (unreadDescription != null) stateDescription = unreadDescription
      }
      .padding(horizontal = 10.dp, vertical = if (projectName.isNullOrBlank()) 10.dp else 8.dp)
      .testTag("chat-sidebar-conversation-${conversation.id}"),
  ) {
    SidebarConversationRowBody(
      conversation = conversation,
      isSelected = isSelected,
      projectName = projectName,
      showsIndicator = running || unreadCount > 0,
    )
  }
}

@Composable
private fun RowScope.SidebarConversationRowBody(
  conversation: ConversationSummary,
  isSelected: Boolean,
  projectName: String?,
  showsIndicator: Boolean,
) {
  val scheme = MaterialTheme.colorScheme
  val format = LocalSidebarRowFormat.current
  val relativeTime = remember(conversation.updatedAt, format) {
    SidebarOrdering.compactRelativeTime(
      iso = conversation.updatedAt,
      justNowLabel = format.justNowLabel,
      yesterdayLabel = format.yesterdayLabel,
      isZh = format.isZh,
    )
  }
  if (showsIndicator) {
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

@Composable
private fun SidebarConversationSpotlightOverlay(
  anchor: SidebarConversationMenuAnchor,
  sidebarRootBounds: Rect,
  drawerWidth: Dp,
  menuOpen: Boolean,
  unreadItem: ConversationUnreadItem?,
  hasUnreadSummary: Boolean,
  canDelete: Boolean,
  onDismiss: () -> Unit,
  onAction: (SidebarConversationAction) -> Unit,
  onUnmounted: () -> Unit,
) {
  val visible = remember { MutableTransitionState(false) }
  var pendingAction by remember { mutableStateOf<SidebarConversationAction?>(null) }
  val latestDismiss by rememberUpdatedState(onDismiss)
  val latestAction by rememberUpdatedState(onAction)
  val latestUnmounted by rememberUpdatedState(onUnmounted)
  DisposableEffect(Unit) {
    onDispose {
      latestDismiss()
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

  val motionAllowed = rememberMotionAllowed()
  val enterMs = xopcMotionDuration(XopcMotionTokens.ExitMs, motionAllowed)
  val exitMs = xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed)
  val scheme = MaterialTheme.colorScheme
  val statusColors = ai.xopc.mobile.theme.LocalStatusColors.current
  val scrimColor = statusColors.scrim.copy(alpha = statusColors.scrim.alpha * 0.72f)
  val scrimInteraction = remember { MutableInteractionSource() }
  val dismissLabel = stringResource(R.string.assistant_close)

  val conversation = anchor.conversation
  val unreadCount = resolveConversationRowUnreadCount(unreadItem, conversation.unreadCount, hasUnreadSummary)
  val running = unreadItem?.hasActiveRun ?: (!hasUnreadSummary && conversation.hasActiveRun)
  val canMarkRead = unreadCount > 0 && !(unreadItem?.transcriptId ?: conversation.transcriptId).isNullOrEmpty()

  val selectAction: (SidebarConversationAction) -> Unit = {
    if (menuOpen) {
      when (it) {
        SidebarConversationAction.MarkRead,
        SidebarConversationAction.Pin,
        SidebarConversationAction.Unpin,
        SidebarConversationAction.Archive,
        SidebarConversationAction.Unarchive -> {
          onDismiss()
          onAction(it)
        }
        SidebarConversationAction.Rename,
        SidebarConversationAction.Share,
        SidebarConversationAction.Delete -> {
          pendingAction = it
          onDismiss()
        }
      }
    }
  }

  val density = LocalDensity.current
  val drawerWidthPx = with(density) { drawerWidth.toPx() }
  val topInsetPx = WindowInsets.safeDrawing.getTop(density)
  val bottomInsetPx = WindowInsets.safeDrawing.getBottom(density)
  val spotlightShape = themedCorners(XopcDesignTokens.RadiusSm)
  val menuShape = themedCorners(XopcDesignTokens.RadiusMd)

  Box(Modifier.fillMaxSize()) {
    AnimatedVisibility(
      visibleState = visible,
      enter = fadeIn(tween(enterMs, easing = XopcMotionTokens.StandardEasing)),
      exit = fadeOut(tween(exitMs, easing = XopcMotionTokens.StandardEasing)),
    ) {
      Box(
        Modifier
          .fillMaxSize()
          .background(scrimColor)
          .clickable(
            interactionSource = scrimInteraction,
            indication = null,
            role = Role.Button,
            onClick = onDismiss,
          )
          .semantics { contentDescription = dismissLabel }
          .testTag("chat-sidebar-conversation-menu-scrim"),
      )
    }

    val rowLeft = (anchor.rowBoundsInRoot.left - sidebarRootBounds.left).coerceAtLeast(0f)
    val rowTop = (anchor.rowBoundsInRoot.top - sidebarRootBounds.top).coerceAtLeast(0f)
    val rowWidth = anchor.rowBoundsInRoot.width.coerceAtLeast(with(density) { 120.dp.toPx() })
    val rowHeight = anchor.rowBoundsInRoot.height.coerceAtLeast(with(density) { 44.dp.toPx() })

    Layout(
      modifier = Modifier.fillMaxSize(),
      content = {
        // Child 0: Spotlight lifted conversation row replica
        AnimatedVisibility(
          visibleState = visible,
          modifier = Modifier.layoutId("spotlight"),
          enter = fadeIn(tween(enterMs, easing = XopcMotionTokens.StandardEasing)) +
            scaleIn(
              tween(enterMs, easing = XopcMotionTokens.StandardEasing),
              initialScale = if (motionAllowed) 0.985f else 1f,
            ),
          exit = fadeOut(tween(exitMs, easing = XopcMotionTokens.StandardEasing)) +
            scaleOut(
              tween(exitMs, easing = XopcMotionTokens.StandardEasing),
              targetScale = if (motionAllowed) 0.985f else 1f,
            ),
        ) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
              .fillMaxWidth()
              .heightIn(min = 44.dp)
              .graphicsLayer {
                val liftScale = if (motionAllowed) 1.015f else 1f
                scaleX = liftScale
                scaleY = liftScale
              }
              .clip(spotlightShape)
              .background(scheme.surface)
              .border(0.5.dp, scheme.outlineVariant, spotlightShape)
              .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onDismiss,
              )
              .semantics { hideFromAccessibility() }
              .padding(horizontal = 10.dp, vertical = if (anchor.projectName.isNullOrBlank()) 10.dp else 8.dp),
          ) {
            SidebarConversationRowBody(
              conversation = conversation,
              isSelected = true,
              projectName = anchor.projectName,
              showsIndicator = running || unreadCount > 0,
            )
          }
        }

        // Child 1: Elevated grouped context menu card
        AnimatedVisibility(
          visibleState = visible,
          modifier = Modifier.layoutId("menu"),
          enter = fadeIn(tween(enterMs, easing = XopcMotionTokens.StandardEasing)) +
            scaleIn(
              tween(enterMs, easing = XopcMotionTokens.StandardEasing),
              initialScale = 0.95f,
              transformOrigin = TransformOrigin(0.15f, 0.5f),
            ),
          exit = fadeOut(tween(exitMs, easing = XopcMotionTokens.StandardEasing)) +
            scaleOut(
              tween(exitMs, easing = XopcMotionTokens.StandardEasing),
              targetScale = 0.95f,
              transformOrigin = TransformOrigin(0.15f, 0.5f),
            ),
        ) {
          Column(
            modifier = Modifier
              .clip(menuShape)
              .background(scheme.surface)
              .border(0.5.dp, scheme.outlineVariant, menuShape)
              .verticalScroll(rememberScrollState())
              .testTag("chat-sidebar-conversation-menu"),
          ) {
            Column(
              modifier = Modifier.fillMaxWidth().padding(6.dp),
              verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
              if (conversation.status == "archived") {
                SidebarMenuItem(SidebarConversationAction.Unarchive, R.string.conversations_unarchive, R.drawable.action_archive, selectAction)
              } else {
                if (canMarkRead) {
                  SidebarMenuItem(
                    SidebarConversationAction.MarkRead,
                    R.string.conversations_mark_read,
                    R.drawable.action_check_circle,
                    selectAction,
                    emphasized = true,
                  )
                }
                if (conversation.status == "pinned") {
                  SidebarMenuItem(SidebarConversationAction.Unpin, R.string.conversations_unpin, R.drawable.action_pin, selectAction)
                } else {
                  SidebarMenuItem(SidebarConversationAction.Pin, R.string.conversations_pin, R.drawable.action_pin, selectAction)
                }
                SidebarMenuItem(SidebarConversationAction.Rename, R.string.conversations_rename, R.drawable.sidebar_compose, selectAction)
                SidebarMenuItem(SidebarConversationAction.Share, R.string.sidebar_share_conversation, R.drawable.message_share, selectAction)
                SidebarMenuItem(SidebarConversationAction.Archive, R.string.conversations_archive, R.drawable.action_archive, selectAction)
              }
            }
            XopcMenuDangerSeparator()
            Column(
              modifier = Modifier.fillMaxWidth().padding(6.dp),
            ) {
              SidebarMenuItem(
                action = SidebarConversationAction.Delete,
                title = R.string.conversations_delete,
                icon = R.drawable.action_delete,
                onAction = selectAction,
                enabled = canDelete,
                disabledBadge = if (!canDelete) stringResource(R.string.execution_status_running) else null,
              )
            }
          }
        }
      },
    ) { measurables, constraints ->
      // AnimatedVisibility removes its LayoutNode once the exit transition finishes,
      // before LaunchedEffect unmounts this overlay; avoid indexing into an empty list.
      val spotlightMeasurable = measurables.firstOrNull { it.layoutId == "spotlight" }
      val menuMeasurable = measurables.firstOrNull { it.layoutId == "menu" }
      if (spotlightMeasurable == null && menuMeasurable == null) {
        return@Layout layout(constraints.maxWidth, constraints.maxHeight) {}
      }

      val gapPx = 8.dp.roundToPx()
      val marginX = 12.dp.roundToPx()
      val topSafe = topInsetPx + 8.dp.roundToPx()
      val bottomLimit = (constraints.maxHeight - bottomInsetPx - 64.dp.roundToPx()).coerceAtLeast(topSafe + 120.dp.roundToPx())
      val minHostWidth = minOf(marginX * 2 + 180.dp.roundToPx(), constraints.maxWidth)
      val hostWidth = drawerWidthPx.roundToInt().coerceIn(minHostWidth, constraints.maxWidth)
      val minMenuWidth = minOf(180.dp.roundToPx(), constraints.maxWidth)
      val menuWidthPx = minOf(240.dp.roundToPx(), (hostWidth - marginX * 2).coerceAtLeast(minMenuWidth))
        .coerceIn(0, constraints.maxWidth)

      val spotlightWidthConstraint = rowWidth.roundToInt().coerceIn(0, constraints.maxWidth)
      val spotlightPlaceable = spotlightMeasurable?.measure(
        Constraints(
          minWidth = spotlightWidthConstraint,
          maxWidth = spotlightWidthConstraint,
          minHeight = 0,
          maxHeight = constraints.maxHeight,
        ),
      )

      val spotlightW = spotlightPlaceable?.width ?: spotlightWidthConstraint
      val spotlightH = maxOf(spotlightPlaceable?.height ?: 0, rowHeight.roundToInt())
      val clampedRowY = rowTop.roundToInt().coerceIn(topSafe, (bottomLimit - spotlightH).coerceAtLeast(topSafe))
      val clampedRowX = rowLeft.roundToInt().coerceIn(0, (constraints.maxWidth - spotlightW).coerceAtLeast(0))

      val spaceBelow = (bottomLimit - (clampedRowY + spotlightH + gapPx)).coerceAtLeast(0)
      val spaceAbove = ((clampedRowY - gapPx) - topSafe).coerceAtLeast(0)
      val preferredSideSpace = maxOf(spaceBelow, spaceAbove).coerceAtLeast(120.dp.roundToPx())
      val fullVerticalBudget = (bottomLimit - topSafe).coerceAtLeast(120.dp.roundToPx())

      val estimatedMenuHeightPx = when {
        conversation.status == "archived" -> 122.dp.roundToPx()
        canMarkRead -> 314.dp.roundToPx()
        else -> 266.dp.roundToPx()
      }
      val naturalMenuHeight = menuMeasurable?.maxIntrinsicHeight(menuWidthPx)?.takeIf { it > 0 } ?: estimatedMenuHeightPx
      val placeBelow = spaceBelow >= naturalMenuHeight || spaceBelow >= spaceAbove
      val chosenSideSpace = if (placeBelow) spaceBelow else spaceAbove
      val maxMenuHeight = if (chosenSideSpace >= 120.dp.roundToPx()) chosenSideSpace else minOf(preferredSideSpace, fullVerticalBudget)

      val menuPlaceable = menuMeasurable?.measure(
        Constraints(
          minWidth = menuWidthPx,
          maxWidth = menuWidthPx,
          minHeight = 0,
          maxHeight = maxMenuHeight,
        ),
      )

      layout(constraints.maxWidth, constraints.maxHeight) {
        spotlightPlaceable?.place(clampedRowX, clampedRowY)
        if (menuPlaceable != null) {
          val belowY = clampedRowY + spotlightH + gapPx
          val aboveY = clampedRowY - gapPx - menuPlaceable.height
          val maxMenuY = (bottomLimit - menuPlaceable.height).coerceAtLeast(topSafe)
          val menuY = if (placeBelow) {
            belowY.coerceIn(topSafe, maxMenuY)
          } else {
            aboveY.coerceIn(topSafe, maxMenuY)
          }
          val maxMenuX = (hostWidth - menuPlaceable.width - marginX).coerceAtLeast(marginX)
          val menuX = clampedRowX.coerceIn(marginX, maxMenuX)
          menuPlaceable.place(menuX, menuY)
        }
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
  emphasized: Boolean = false,
  disabledBadge: String? = null,
) {
  val scheme = MaterialTheme.colorScheme
  val color = when {
    !enabled -> scheme.onSurface.copy(alpha = XopcDesignTokens.DisabledAlpha)
    action == SidebarConversationAction.Delete -> scheme.error
    emphasized -> scheme.primary
    else -> scheme.onSurface
  }
  val rowShape = themedCorners(10)
  Row(
    Modifier.fillMaxWidth().heightIn(min = 46.dp)
      .clip(rowShape)
      .clickable(enabled = enabled, role = Role.Button) { onAction(action) }
      .padding(horizontal = 12.dp)
      .testTag("chat-sidebar-action-${action.key}"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Icon(painterResource(icon), contentDescription = null, Modifier.size(20.dp), tint = color)
    Text(
      stringResource(title),
      modifier = Modifier.weight(1f),
      color = color,
      style = MaterialTheme.typography.bodyLarge,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
    if (!disabledBadge.isNullOrBlank()) {
      Text(
        text = disabledBadge,
        style = MaterialTheme.typography.labelSmall,
        color = scheme.onSurfaceVariant,
        modifier = Modifier
          .clip(CircleShape)
          .background(scheme.surface)
          .padding(horizontal = 7.dp, vertical = 2.dp),
      )
    }
  }
}
