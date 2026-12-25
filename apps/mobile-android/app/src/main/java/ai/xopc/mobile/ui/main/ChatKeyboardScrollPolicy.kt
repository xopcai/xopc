package ai.xopc.mobile.ui.main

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
