package ai.xopc.mobile.ui.main

import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.abs

/**
 * One-shot guard that dismisses the soft keyboard once a user's vertical scroll gesture passes
 * [dismissThresholdPx], avoiding repeated InputMethodManager IPC on every drag frame.
 */
internal class ChatScrollKeyboardDismissGuard(
  private val dismissThresholdPx: Float,
) {
  private var accumulatedDragPx: Float = 0f
  private var dismissedInGesture: Boolean = false

  fun onVerticalUserDrag(deltaY: Float, keyboardActive: Boolean): Boolean {
    if (!keyboardActive) {
      resetGesture()
      return false
    }
    if (dismissedInGesture || deltaY == 0f) return false
    accumulatedDragPx += abs(deltaY)
    if (accumulatedDragPx >= dismissThresholdPx) {
      dismissedInGesture = true
      return true
    }
    return false
  }

  fun resetGesture() {
    accumulatedDragPx = 0f
    dismissedInGesture = false
  }
}

/**
 * Hysteresis-backed vertical scroll direction tracker for chat timelines.
 *
 * Prevents a single-frame finger-lift wobble at the end of an upward drag from flipping
 * "scrolling toward latest" to true and prematurely re-locking auto-follow at the bottom.
 */
internal class ChatScrollDirectionTracker(
  private val directionDeadzonePx: Float,
) {
  private var pendingDirection: Int = 0
  private var pendingDistancePx: Float = 0f
  private var committedTowardLatest: Boolean = false

  fun onVerticalUserDrag(deltaY: Float): Boolean {
    if (deltaY == 0f) return committedTowardLatest
    val direction = if (deltaY < 0f) -1 else 1
    if (direction != pendingDirection) {
      pendingDirection = direction
      pendingDistancePx = abs(deltaY)
    } else {
      pendingDistancePx += abs(deltaY)
    }
    if (pendingDistancePx >= directionDeadzonePx) {
      committedTowardLatest = direction < 0
    }
    return committedTowardLatest
  }

  fun reset() {
    pendingDirection = 0
    pendingDistancePx = 0f
    committedTowardLatest = false
  }
}

/**
 * Returns true when an initial touch-down on the chat timeline should pause auto-follow.
 * Only pauses while a run is actively streaming, sending, or rendering live output so that
 * tapping an idle conversation to dismiss the IME still keeps bottom-tracking intact.
 */
internal fun shouldPauseAutoFollowOnTouchDown(
  activeRunId: String?,
  sending: Boolean,
  hasLiveMessages: Boolean,
): Boolean = activeRunId != null || sending || hasLiveMessages

/**
 * Gates programmatic auto-follow scrolls so `requestScrollToItem` never snaps the timeline
 * back to the bottom while the user is actively dragging or flinging.
 */
internal fun shouldAllowAutoFollowScroll(
  hasJumpJob: Boolean,
  waitingForUserScrollEnd: Boolean,
  hasOlderAnchor: Boolean,
  isScrollInProgress: Boolean,
  isUserDragged: Boolean,
  positionedAtLatest: Boolean,
  followBottom: Boolean,
  force: Boolean,
): Boolean {
  if (hasJumpJob || waitingForUserScrollEnd || hasOlderAnchor) return false
  if (!force && (isScrollInProgress || isUserDragged)) return false
  if (positionedAtLatest && !followBottom && !force) return false
  return true
}

/**
 * On Android API 30+, `WindowInsets.isImeVisible` flips to `false` at the start of the hide
 * animation while `WindowInsets.ime` is still animating down from full keyboard height to 0.
 * Keep chrome in its IME-active layout until the IME inset actually reaches 0 so the tab bar
 * and context collar do not pop in on top of the closing keyboard.
 */
internal fun shouldTreatImeAsOccupying(
  imeVisible: Boolean,
  imeBottomPx: Int,
): Boolean = imeVisible || imeBottomPx > 0

/**
 * Computes the layout-phase spacer height below the root chat composer when the floating tab bar
 * is hidden. While the IME animates through the tab-bar band (`0..tabDockHeightPx`), bridging
 * `tabDockHeightPx - imeBottomPx` keeps the composer bottom stationary until the keyboard meets
 * it, eliminating the frame-1 downward drop on open and upward spike on close.
 */
internal fun computeRootDockImeSpacerHeightPx(
  imeBottomPx: Int,
  navBarBottomPx: Int,
  tabDockHeightPx: Int,
  keyboardSpacingPx: Int,
  imeAnimating: Boolean,
  bridgeTabDock: Boolean,
): Int {
  val safeImePx = imeBottomPx.coerceAtLeast(0)
  val safeNavPx = navBarBottomPx.coerceAtLeast(0)
  val safeSpacingPx = keyboardSpacingPx.coerceAtLeast(0)
  val unconsumedNavPx = (safeNavPx - safeImePx).coerceAtLeast(0)
  val baseHeightPx = unconsumedNavPx + safeSpacingPx
  if (!bridgeTabDock || tabDockHeightPx <= 0) return baseHeightPx
  if (safeImePx == 0 && !imeAnimating) return baseHeightPx
  return maxOf(baseHeightPx, (tabDockHeightPx - safeImePx).coerceAtLeast(0))
}

/**
 * Resolves the initial top clearance before the floating chat header finishes its first measure pass.
 * Matching [XOPC_PAGE_HEADER_HEIGHT] for automation conversation headers avoids a frame-2 12dp jump.
 */
internal fun resolveChatHeaderClearance(
  measuredHeightDp: Dp?,
  chatTopInset: Dp,
  isAdaChat: Boolean,
  hasAutomationHeader: Boolean,
): Dp = measuredHeightDp ?: (chatTopInset + when {
  isAdaChat -> 110.dp
  hasAutomationHeader -> XOPC_PAGE_HEADER_HEIGHT
  else -> 72.dp
})

/**
 * Keeps the shared chat skeleton mounted while an automation conversation is still completing its
 * cold initial fetch (history or runs), preventing a partial runs-only flash before messages arrive.
 */
internal fun shouldShowAutomationColdLoading(
  isAutomationConversationRoute: Boolean,
  historyLoading: Boolean,
  automationRunsLoading: Boolean,
): Boolean = isAutomationConversationRoute && (historyLoading || automationRunsLoading)

/**
 * Delays timeline reveal until the initial scroll to latest commits whenever any timeline entry
 * (chat message or automation run) is present, preventing a frame-1 flash of the oldest run.
 */
internal fun shouldRevealChatTimeline(
  positionedAtLatest: Boolean,
  timelineEmpty: Boolean,
): Boolean = positionedAtLatest || timelineEmpty
