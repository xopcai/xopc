package ai.xopc.mobile.ui.main

import android.content.Context
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import android.webkit.WebView
import androidx.core.view.NestedScrollingChild3
import androidx.core.view.NestedScrollingChildHelper
import androidx.core.view.ViewCompat
import kotlin.math.abs
import kotlin.math.roundToInt

internal enum class ChatWebViewTouchAxis {
  Undecided,
  VerticalParent,
  VerticalInternal,
  HorizontalWebView,
}

internal sealed interface ChatWebViewMoveAction {
  data object PassToWebView : ChatWebViewMoveAction
  data class ForwardVerticalToParent(val deltaY: Int, val cancelWebView: Boolean) : ChatWebViewMoveAction
  data object HandleInternalVertical : ChatWebViewMoveAction
}

/**
 * Pure touch-routing state machine shared by [ChatNestedScrollWebView] and JVM unit tests.
 *
 * Uses raw screen coordinates (`rawX`, `rawY`) and integer-rounded residual tracking so parent
 * LazyColumn translation never causes coordinate feedback loops and slow 120Hz drags never lose
 * sub-pixel movement to per-frame rounding.
 */
internal class ChatWebViewTouchRouter(
  private val touchSlopPx: Float,
  private val allowInternalVerticalScroll: Boolean,
  private val horizontalDominanceRatio: Float = 1.25f,
) {
  var axis: ChatWebViewTouchAxis = ChatWebViewTouchAxis.Undecided
    private set

  private var downRawX: Float = 0f
  private var downRawY: Float = 0f
  private var lastRawY: Float = 0f

  fun onDown(rawX: Float, rawY: Float) {
    axis = ChatWebViewTouchAxis.Undecided
    downRawX = rawX
    downRawY = rawY
    lastRawY = rawY
  }

  /**
   * Rebases coordinate tracking when the active pointer changes mid-gesture (`ACTION_POINTER_UP`)
   * without discarding an already-committed scroll axis lock.
   */
  fun rebasePointer(rawX: Float, rawY: Float) {
    if (axis == ChatWebViewTouchAxis.Undecided) {
      downRawX = rawX
      downRawY = rawY
    }
    lastRawY = rawY
  }

  fun onMove(
    rawX: Float,
    rawY: Float,
    canScrollInternally: (direction: Int) -> Boolean,
  ): ChatWebViewMoveAction {
    if (axis == ChatWebViewTouchAxis.Undecided) {
      val totalDx = rawX - downRawX
      val totalDy = rawY - downRawY
      val absDx = abs(totalDx)
      val absDy = abs(totalDy)
      if (absDx <= touchSlopPx && absDy <= touchSlopPx) {
        return ChatWebViewMoveAction.PassToWebView
      }
      if (absDx > absDy * horizontalDominanceRatio) {
        axis = ChatWebViewTouchAxis.HorizontalWebView
        lastRawY = rawY
        return ChatWebViewMoveAction.PassToWebView
      }
      val deltaY = consumeRoundedDeltaY(rawY)
      val scrollDir = if (deltaY >= 0) 1 else -1
      return if (allowInternalVerticalScroll && canScrollInternally(scrollDir)) {
        axis = ChatWebViewTouchAxis.VerticalInternal
        ChatWebViewMoveAction.HandleInternalVertical
      } else {
        axis = ChatWebViewTouchAxis.VerticalParent
        ChatWebViewMoveAction.ForwardVerticalToParent(deltaY = deltaY, cancelWebView = true)
      }
    }

    return when (axis) {
      ChatWebViewTouchAxis.HorizontalWebView -> {
        lastRawY = rawY
        ChatWebViewMoveAction.PassToWebView
      }
      ChatWebViewTouchAxis.VerticalParent -> {
        val deltaY = consumeRoundedDeltaY(rawY)
        ChatWebViewMoveAction.ForwardVerticalToParent(deltaY = deltaY, cancelWebView = false)
      }
      ChatWebViewTouchAxis.VerticalInternal -> {
        val exactDeltaY = lastRawY - rawY
        val scrollDir = if (exactDeltaY >= 0f) 1 else -1
        if (exactDeltaY == 0f || canScrollInternally(scrollDir)) {
          lastRawY = rawY
          ChatWebViewMoveAction.HandleInternalVertical
        } else {
          // WebView reached its vertical scroll boundary; hand off cleanly to parent LazyColumn.
          val deltaY = consumeRoundedDeltaY(rawY)
          axis = ChatWebViewTouchAxis.VerticalParent
          ChatWebViewMoveAction.ForwardVerticalToParent(deltaY = deltaY, cancelWebView = true)
        }
      }
      ChatWebViewTouchAxis.Undecided -> ChatWebViewMoveAction.PassToWebView
    }
  }

  private fun consumeRoundedDeltaY(rawY: Float): Int {
    val deltaY = (lastRawY - rawY).roundToInt()
    lastRawY -= deltaY
    return deltaY
  }

  fun reset() {
    axis = ChatWebViewTouchAxis.Undecided
    downRawX = 0f
    downRawY = 0f
    lastRawY = 0f
  }
}

/**
 * WebView implementing [NestedScrollingChild3] so vertical drags and flings bridge into Compose's
 * `AndroidViewHolder` (`NestedScrollingParent3`) and parent `LazyColumn`.
 *
 * - Set [allowInternalVerticalScroll] = `false` for auto-sized inline content (`MathMarkdownView`,
 *   `ChartMarkdownView`) so vertical scrolls immediately drive the chat timeline while preserving
 *   taps, links, and horizontal pan/scroll inside the WebView.
 * - Set [allowInternalVerticalScroll] = `true` for bounded frames (`ChatPreviewPanel`,
 *   `ChatMcpAppPanel`) so scrollable HTML scrolls internally first and chains boundary overflow
 *   (or non-scrollable content) to the chat timeline without simultaneous double-scrolling.
 */
internal class ChatNestedScrollWebView(
  context: Context,
  private val allowInternalVerticalScroll: Boolean = false,
) : WebView(context), NestedScrollingChild3 {

  private val childHelper = NestedScrollingChildHelper(this)
  private val viewConfig = ViewConfiguration.get(context)
  private val touchRouter = ChatWebViewTouchRouter(
    touchSlopPx = viewConfig.scaledTouchSlop.toFloat(),
    allowInternalVerticalScroll = allowInternalVerticalScroll,
  )
  private val scrollConsumed = IntArray(2)
  private val scrollOffset = IntArray(2)

  private var velocityTracker: VelocityTracker? = null
  private var activePointerId: Int = MotionEvent.INVALID_POINTER_ID

  init {
    isNestedScrollingEnabled = true
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    val action = event.actionMasked
    if (action == MotionEvent.ACTION_DOWN) {
      recycleVelocityTracker()
      velocityTracker = VelocityTracker.obtain()
      activePointerId = event.getPointerId(0)
      touchRouter.onDown(event.rawX, event.rawY)
      startNestedScroll(ViewCompat.SCROLL_AXIS_VERTICAL, ViewCompat.TYPE_TOUCH)
      trackRawMovement(event)
      return super.onTouchEvent(event)
    }

    if (activePointerId == MotionEvent.INVALID_POINTER_ID) {
      return super.onTouchEvent(event)
    }

    val pointerIndex = event.findPointerIndex(activePointerId)
    if (pointerIndex < 0) {
      if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
        finishGesture()
      }
      return super.onTouchEvent(event)
    }

    when (action) {
      MotionEvent.ACTION_MOVE -> {
        trackRawMovement(event)
        val rawX = if (pointerIndex == 0) event.rawX else event.getX(pointerIndex) + (event.rawX - event.x)
        val rawY = if (pointerIndex == 0) event.rawY else event.getY(pointerIndex) + (event.rawY - event.y)
        return when (val move = touchRouter.onMove(rawX, rawY) { dir -> canScrollVertically(dir) }) {
          ChatWebViewMoveAction.PassToWebView -> {
            if (touchRouter.axis == ChatWebViewTouchAxis.HorizontalWebView) {
              parent?.requestDisallowInterceptTouchEvent(true)
            }
            super.onTouchEvent(event)
          }

          is ChatWebViewMoveAction.ForwardVerticalToParent -> {
            if (move.cancelWebView) {
              dispatchCancelToWebView(event)
            }
            dispatchVerticalNestedScroll(move.deltaY)
            true
          }

          ChatWebViewMoveAction.HandleInternalVertical -> {
            // Let Chromium scroll internally without forwarding duplicate deltas to LazyColumn.
            parent?.requestDisallowInterceptTouchEvent(true)
            super.onTouchEvent(event)
          }
        }
      }

      MotionEvent.ACTION_POINTER_UP -> {
        val liftedIndex = event.actionIndex
        if (event.getPointerId(liftedIndex) == activePointerId) {
          val newIndex = if (liftedIndex == 0) 1 else 0
          if (newIndex < event.pointerCount) {
            activePointerId = event.getPointerId(newIndex)
            val newRawX = event.getX(newIndex) + (event.rawX - event.x)
            val newRawY = event.getY(newIndex) + (event.rawY - event.y)
            touchRouter.rebasePointer(newRawX, newRawY)
          }
        }
        return if (touchRouter.axis == ChatWebViewTouchAxis.VerticalParent) true else super.onTouchEvent(event)
      }

      MotionEvent.ACTION_UP -> {
        trackRawMovement(event)
        val axis = touchRouter.axis
        val nestedVelocityY = computeNestedVelocityY()
        val chainedFromInternalEdge = axis == ChatWebViewTouchAxis.VerticalInternal &&
          abs(nestedVelocityY) >= viewConfig.scaledMinimumFlingVelocity &&
          !canScrollVertically(if (nestedVelocityY > 0f) 1 else -1)
        if (axis == ChatWebViewTouchAxis.VerticalParent || chainedFromInternalEdge) {
          if (chainedFromInternalEdge) {
            dispatchCancelToWebView(event)
          }
          dispatchParentFling(nestedVelocityY)
        }
        finishGesture()
        // Avoid synthesizing a click or duplicate internal fling after handing off to parent scroll.
        return if (axis == ChatWebViewTouchAxis.VerticalParent || chainedFromInternalEdge) {
          true
        } else {
          super.onTouchEvent(event)
        }
      }

      MotionEvent.ACTION_CANCEL -> {
        val axis = touchRouter.axis
        finishGesture()
        return if (axis == ChatWebViewTouchAxis.VerticalParent) true else super.onTouchEvent(event)
      }
    }

    return super.onTouchEvent(event)
  }

  private fun trackRawMovement(event: MotionEvent) {
    val tracker = velocityTracker ?: return
    val rawEvent = MotionEvent.obtain(event)
    rawEvent.offsetLocation(event.rawX - event.x, event.rawY - event.y)
    tracker.addMovement(rawEvent)
    rawEvent.recycle()
  }

  private fun dispatchCancelToWebView(source: MotionEvent) {
    val cancelEvent = MotionEvent.obtain(source)
    cancelEvent.action = MotionEvent.ACTION_CANCEL
    super.onTouchEvent(cancelEvent)
    cancelEvent.recycle()
  }

  private fun dispatchVerticalNestedScroll(deltaY: Int) {
    if (deltaY == 0) return
    scrollConsumed[0] = 0
    scrollConsumed[1] = 0
    dispatchNestedPreScroll(0, deltaY, scrollConsumed, scrollOffset, ViewCompat.TYPE_TOUCH)
    val preConsumedY = scrollConsumed[1]
    val unconsumedY = deltaY - preConsumedY
    scrollConsumed[0] = 0
    scrollConsumed[1] = 0
    dispatchNestedScroll(0, preConsumedY, 0, unconsumedY, scrollOffset, ViewCompat.TYPE_TOUCH, scrollConsumed)
  }

  private fun computeNestedVelocityY(): Float {
    val tracker = velocityTracker ?: return 0f
    tracker.computeCurrentVelocity(1000, viewConfig.scaledMaximumFlingVelocity.toFloat())
    val rawVelocityY = if (activePointerId != MotionEvent.INVALID_POINTER_ID) {
      tracker.getYVelocity(activePointerId)
    } else {
      tracker.yVelocity
    }
    return -rawVelocityY
  }

  private fun dispatchParentFling(nestedVelocityY: Float) {
    if (abs(nestedVelocityY) >= viewConfig.scaledMinimumFlingVelocity) {
      if (!dispatchNestedPreFling(0f, nestedVelocityY)) {
        dispatchNestedFling(0f, nestedVelocityY, false)
      }
    }
  }

  private fun finishGesture() {
    stopNestedScroll(ViewCompat.TYPE_TOUCH)
    touchRouter.reset()
    activePointerId = MotionEvent.INVALID_POINTER_ID
    recycleVelocityTracker()
  }

  private fun recycleVelocityTracker() {
    velocityTracker?.recycle()
    velocityTracker = null
  }

  override fun onDetachedFromWindow() {
    finishGesture()
    super.onDetachedFromWindow()
  }

  // NestedScrollingChild / NestedScrollingChild2 / NestedScrollingChild3 delegation

  override fun setNestedScrollingEnabled(enabled: Boolean) {
    childHelper.isNestedScrollingEnabled = enabled
  }

  override fun isNestedScrollingEnabled(): Boolean = childHelper.isNestedScrollingEnabled

  override fun startNestedScroll(axes: Int): Boolean = childHelper.startNestedScroll(axes)

  override fun startNestedScroll(axes: Int, type: Int): Boolean = childHelper.startNestedScroll(axes, type)

  override fun stopNestedScroll() {
    childHelper.stopNestedScroll()
  }

  override fun stopNestedScroll(type: Int) {
    childHelper.stopNestedScroll(type)
  }

  override fun hasNestedScrollingParent(): Boolean = childHelper.hasNestedScrollingParent()

  override fun hasNestedScrollingParent(type: Int): Boolean = childHelper.hasNestedScrollingParent(type)

  override fun dispatchNestedScroll(
    dxConsumed: Int,
    dyConsumed: Int,
    dxUnconsumed: Int,
    dyUnconsumed: Int,
    offsetInWindow: IntArray?,
  ): Boolean = childHelper.dispatchNestedScroll(dxConsumed, dyConsumed, dxUnconsumed, dyUnconsumed, offsetInWindow)

  override fun dispatchNestedScroll(
    dxConsumed: Int,
    dyConsumed: Int,
    dxUnconsumed: Int,
    dyUnconsumed: Int,
    offsetInWindow: IntArray?,
    type: Int,
  ): Boolean = childHelper.dispatchNestedScroll(dxConsumed, dyConsumed, dxUnconsumed, dyUnconsumed, offsetInWindow, type)

  override fun dispatchNestedScroll(
    dxConsumed: Int,
    dyConsumed: Int,
    dxUnconsumed: Int,
    dyUnconsumed: Int,
    offsetInWindow: IntArray?,
    type: Int,
    consumed: IntArray,
  ) {
    childHelper.dispatchNestedScroll(dxConsumed, dyConsumed, dxUnconsumed, dyUnconsumed, offsetInWindow, type, consumed)
  }

  override fun dispatchNestedPreScroll(
    dx: Int,
    dy: Int,
    consumed: IntArray?,
    offsetInWindow: IntArray?,
  ): Boolean = childHelper.dispatchNestedPreScroll(dx, dy, consumed, offsetInWindow)

  override fun dispatchNestedPreScroll(
    dx: Int,
    dy: Int,
    consumed: IntArray?,
    offsetInWindow: IntArray?,
    type: Int,
  ): Boolean = childHelper.dispatchNestedPreScroll(dx, dy, consumed, offsetInWindow, type)

  override fun dispatchNestedFling(velocityX: Float, velocityY: Float, consumed: Boolean): Boolean =
    childHelper.dispatchNestedFling(velocityX, velocityY, consumed)

  override fun dispatchNestedPreFling(velocityX: Float, velocityY: Float): Boolean =
    childHelper.dispatchNestedPreFling(velocityX, velocityY)
}
