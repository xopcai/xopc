package ai.xopc.mobile.ui.main

import androidx.compose.animation.core.Spring
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatKeyboardScrollPolicyTest {
  @Test
  fun scrollDismissGuardTriggersOncePerGestureInEitherVerticalDirection() {
    val guard = ChatScrollKeyboardDismissGuard(dismissThresholdPx = 24f)

    assertFalse(guard.onVerticalUserDrag(deltaY = 100f, keyboardActive = false))
    assertFalse(guard.onVerticalUserDrag(deltaY = 10f, keyboardActive = true))
    assertFalse(guard.onVerticalUserDrag(deltaY = 10f, keyboardActive = true))
    assertTrue(guard.onVerticalUserDrag(deltaY = 6f, keyboardActive = true))
    // Subsequent frames in the same gesture must not spam hide() IPC.
    assertFalse(guard.onVerticalUserDrag(deltaY = 40f, keyboardActive = true))
    assertFalse(guard.onVerticalUserDrag(deltaY = -40f, keyboardActive = true))

    guard.resetGesture()
    assertTrue(guard.onVerticalUserDrag(deltaY = -30f, keyboardActive = true))
    assertFalse(guard.onVerticalUserDrag(deltaY = -30f, keyboardActive = true))
  }

  @Test
  fun scrollDismissGuardResetsWhenKeyboardClosesMidGesture() {
    val guard = ChatScrollKeyboardDismissGuard(dismissThresholdPx = 24f)

    assertFalse(guard.onVerticalUserDrag(deltaY = 16f, keyboardActive = true))
    assertFalse(guard.onVerticalUserDrag(deltaY = 16f, keyboardActive = false))
    // Accumulated drag from the earlier inactive period must not leak into a fresh open keyboard.
    assertFalse(guard.onVerticalUserDrag(deltaY = 12f, keyboardActive = true))
    assertTrue(guard.onVerticalUserDrag(deltaY = 12f, keyboardActive = true))
  }

  @Test
  fun imeRemainsOccupyingWhileHideAnimationInsetIsNonZero() {
    assertFalse(shouldTreatImeAsOccupying(imeVisible = false, imeBottomPx = 0))
    assertTrue(shouldTreatImeAsOccupying(imeVisible = true, imeBottomPx = 0))
    assertTrue(shouldTreatImeAsOccupying(imeVisible = true, imeBottomPx = 720))
    // Android API 30+: isImeVisible flips false at t=0 of close animation while imeBottomPx > 0.
    assertTrue(shouldTreatImeAsOccupying(imeVisible = false, imeBottomPx = 720))
    assertTrue(shouldTreatImeAsOccupying(imeVisible = false, imeBottomPx = 1))
  }

  @Test
  fun rootDockImeSpacerIsMonotonicDuringOpenAndCloseWithoutJump() {
    val navBarPx = 60
    val tabDockPx = 228
    val spacingPx = 18

    // Opening trajectory: 0 -> 900px while IME animates in.
    val openTotals = listOf(0, 12, 48, 120, 210, 228, 400, 700, 900).map { ime ->
      val spacer = computeRootDockImeSpacerHeightPx(
        imeBottomPx = ime,
        navBarBottomPx = navBarPx,
        tabDockHeightPx = tabDockPx,
        keyboardSpacingPx = spacingPx,
        imeAnimating = ime < 900,
        bridgeTabDock = true,
      )
      ime + spacer
    }
    assertEquals(tabDockPx, openTotals.first())
    assertEquals(900 + spacingPx, openTotals.last())
    for (i in 1 until openTotals.size) {
      assertTrue(
        "Composer bottom dropped on open frame $i: ${openTotals[i - 1]} -> ${openTotals[i]}",
        openTotals[i] >= openTotals[i - 1],
      )
    }

    // Closing trajectory: 900 -> 0px while IME animates out.
    val closeTotals = listOf(900, 860, 600, 240, 210, 120, 40, 0).map { ime ->
      val spacer = computeRootDockImeSpacerHeightPx(
        imeBottomPx = ime,
        navBarBottomPx = navBarPx,
        tabDockHeightPx = tabDockPx,
        keyboardSpacingPx = spacingPx,
        imeAnimating = true,
        bridgeTabDock = true,
      )
      ime + spacer
    }
    assertEquals(900 + spacingPx, closeTotals.first())
    assertEquals(tabDockPx, closeTotals.last())
    for (i in 1 until closeTotals.size) {
      assertTrue(
        "Composer bottom spiked upward on close frame $i: ${closeTotals[i - 1]} -> ${closeTotals[i]}",
        closeTotals[i] <= closeTotals[i - 1],
      )
    }
  }

  @Test
  fun rootDockImeSpacerFallsBackCleanlyForHardwareKeyboardAndNonRootRoutes() {
    // Hardware / floating keyboard: imeBottomPx == 0 and not animating -> no empty tab-bar gap.
    assertEquals(
      78,
      computeRootDockImeSpacerHeightPx(
        imeBottomPx = 0,
        navBarBottomPx = 60,
        tabDockHeightPx = 228,
        keyboardSpacingPx = 18,
        imeAnimating = false,
        bridgeTabDock = true,
      ),
    )

    // Pushed route without tab bar: only unconsumed navigation bar height remains.
    assertEquals(
      60,
      computeRootDockImeSpacerHeightPx(
        imeBottomPx = 0,
        navBarBottomPx = 60,
        tabDockHeightPx = 228,
        keyboardSpacingPx = 0,
        imeAnimating = false,
        bridgeTabDock = false,
      ),
    )
    assertEquals(
      0,
      computeRootDockImeSpacerHeightPx(
        imeBottomPx = 700,
        navBarBottomPx = 60,
        tabDockHeightPx = 228,
        keyboardSpacingPx = 0,
        imeAnimating = false,
        bridgeTabDock = false,
      ),
    )
  }

  @Test
  fun composerSizeSpringIsCriticallyDampedWithoutBounce() {
    val spec = XopcMotionTokens.composerIntSizeSpring()
    assertTrue(
      "Expected critically damped composer spring, got dampingRatio=${spec.dampingRatio}",
      spec.dampingRatio >= Spring.DampingRatioNoBouncy,
    )
  }

  @Test
  fun deferredBottomOverlayPaddingReadsLiveComposerInsetsAtMeasureTime() {
    var dynamicBottom = 64.dp
    val liveInsets = object : PaddingValues {
      override fun calculateLeftPadding(layoutDirection: LayoutDirection): Dp = 0.dp
      override fun calculateTopPadding(): Dp = 0.dp
      override fun calculateRightPadding(layoutDirection: LayoutDirection): Dp = 0.dp
      override fun calculateBottomPadding(): Dp = dynamicBottom
    }
    val overlay = ChatBottomOverlayPadding(liveInsets, horizontal = 16.dp, extraBottom = 8.dp)
    assertEquals(16.dp, overlay.calculateLeftPadding(LayoutDirection.Ltr))
    assertEquals(16.dp, overlay.calculateRightPadding(LayoutDirection.Ltr))
    assertEquals(72.dp, overlay.calculateBottomPadding())

    dynamicBottom = 112.dp
    assertEquals(120.dp, overlay.calculateBottomPadding())
  }
}
