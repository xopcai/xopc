package ai.xopc.mobile.ui.main

import org.junit.Assert.assertEquals
import org.junit.Test

class ChatNestedScrollWebViewTest {

  @Test
  fun inlineContentForwardsVerticalDragToParentAndCancelsWebViewOnce() {
    val router = ChatWebViewTouchRouter(
      touchSlopPx = 16f,
      allowInternalVerticalScroll = false,
    )
    router.onDown(rawX = 200f, rawY = 500f)

    // Sub-slop micro-movement passes through to WebView for taps/links.
    assertEquals(
      ChatWebViewMoveAction.PassToWebView,
      router.onMove(rawX = 203f, rawY = 492f) { false },
    )
    assertEquals(ChatWebViewTouchAxis.Undecided, router.axis)

    // Crossing vertical slop locks to parent LazyColumn and cancels WebView touch once.
    // Finger moved up from 500 -> 470 => nested dy = +30 (scroll toward newer messages).
    assertEquals(
      ChatWebViewMoveAction.ForwardVerticalToParent(deltaY = 30, cancelWebView = true),
      router.onMove(rawX = 204f, rawY = 470f) { false },
    )
    assertEquals(ChatWebViewTouchAxis.VerticalParent, router.axis)

    // Subsequent moves forward incremental rawY deltas without resending cancel.
    assertEquals(
      ChatWebViewMoveAction.ForwardVerticalToParent(deltaY = 25, cancelWebView = false),
      router.onMove(rawX = 206f, rawY = 445f) { false },
    )

    // Reversing direction (finger down) stays locked to parent with negative dy.
    assertEquals(
      ChatWebViewMoveAction.ForwardVerticalToParent(deltaY = -40, cancelWebView = false),
      router.onMove(rawX = 206f, rawY = 485f) { false },
    )
  }

  @Test
  fun horizontalPanLocksToWebViewForWideMathAndCharts() {
    val router = ChatWebViewTouchRouter(
      touchSlopPx = 16f,
      allowInternalVerticalScroll = false,
    )
    router.onDown(rawX = 200f, rawY = 500f)

    assertEquals(
      ChatWebViewMoveAction.PassToWebView,
      router.onMove(rawX = 240f, rawY = 505f) { false },
    )
    assertEquals(ChatWebViewTouchAxis.HorizontalWebView, router.axis)

    // Even if vertical component increases later in the same gesture, horizontal lock holds.
    assertEquals(
      ChatWebViewMoveAction.PassToWebView,
      router.onMove(rawX = 250f, rawY = 560f) { false },
    )
  }

  @Test
  fun boundedFrameScrollsInternallyThenHandsOffToParentAtBoundary() {
    val router = ChatWebViewTouchRouter(
      touchSlopPx = 16f,
      allowInternalVerticalScroll = true,
    )

    // Case 1: WebView has internal scrollable content in drag direction -> stays internal.
    router.onDown(rawX = 100f, rawY = 400f)
    assertEquals(
      ChatWebViewMoveAction.HandleInternalVertical,
      router.onMove(rawX = 102f, rawY = 370f) { dir -> dir > 0 },
    )
    assertEquals(ChatWebViewTouchAxis.VerticalInternal, router.axis)
    assertEquals(
      ChatWebViewMoveAction.HandleInternalVertical,
      router.onMove(rawX = 102f, rawY = 355f) { true },
    )

    // Reaching bottom boundary mid-drag cleanly hands off to parent and cancels WebView once.
    assertEquals(
      ChatWebViewMoveAction.ForwardVerticalToParent(deltaY = 20, cancelWebView = true),
      router.onMove(rawX = 102f, rawY = 335f) { false },
    )
    assertEquals(ChatWebViewTouchAxis.VerticalParent, router.axis)

    // Case 2: Reset and drag in a direction where WebView cannot scroll -> forwards to parent.
    router.reset()
    router.onDown(rawX = 100f, rawY = 400f)
    assertEquals(
      ChatWebViewMoveAction.ForwardVerticalToParent(deltaY = -30, cancelWebView = true),
      router.onMove(rawX = 102f, rawY = 430f) { dir -> dir > 0 },
    )
    assertEquals(ChatWebViewTouchAxis.VerticalParent, router.axis)
  }

  @Test
  fun subPixelRemainderAccumulatesAndPointerRebasePreservesAxisLock() {
    val router = ChatWebViewTouchRouter(
      touchSlopPx = 16f,
      allowInternalVerticalScroll = false,
    )
    router.onDown(rawX = 100f, rawY = 500f)
    assertEquals(
      ChatWebViewMoveAction.ForwardVerticalToParent(deltaY = 20, cancelWebView = true),
      router.onMove(rawX = 100f, rawY = 480f) { false },
    )

    // Slow 0.4px per-frame drags accumulate instead of rounding to 0 forever.
    assertEquals(
      ChatWebViewMoveAction.ForwardVerticalToParent(deltaY = 0, cancelWebView = false),
      router.onMove(rawX = 100f, rawY = 479.6f) { false },
    )
    assertEquals(
      ChatWebViewMoveAction.ForwardVerticalToParent(deltaY = 1, cancelWebView = false),
      router.onMove(rawX = 100f, rawY = 479.2f) { false },
    )

    // Active pointer handoff rebases coordinates without dropping the VerticalParent lock.
    router.rebasePointer(rawX = 120f, rawY = 600f)
    assertEquals(ChatWebViewTouchAxis.VerticalParent, router.axis)
    assertEquals(
      ChatWebViewMoveAction.ForwardVerticalToParent(deltaY = 12, cancelWebView = false),
      router.onMove(rawX = 120f, rawY = 588f) { false },
    )
  }
}
