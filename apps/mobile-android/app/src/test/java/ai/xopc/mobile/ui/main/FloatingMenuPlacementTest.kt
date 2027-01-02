package ai.xopc.mobile.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FloatingMenuPlacementTest {
  @Test
  fun shortBubblePlacesBelowWhenSpacePermits() {
    val placement = computeFloatingMenuPlacement(
      anchorLeft = 16f,
      anchorTop = 180f,
      anchorRight = 236f,
      anchorBottom = 270f,
      menuWidth = 256,
      naturalHeight = 260,
      containerWidth = 393,
      containerHeight = 852,
      topInsetPx = 44,
      bottomInsetPx = 34,
      marginXPx = 14,
      gapPx = 8,
      topMarginPx = 8,
      bottomClearancePx = 12,
      alignToStart = true,
      alignToEnd = false,
      isRtl = false,
      centerOnWideAnchor = true,
      wideAnchorSlackPx = 24,
      viewportTop = 112f,
      viewportBottom = 730f,
    )
    assertEquals(16, placement.x)
    assertEquals(278, placement.y)
    assertEquals(0f, placement.pivotY, 0.001f)
  }

  @Test
  fun nearBottomUserBubbleFlipsAboveComposer() {
    val placement = computeFloatingMenuPlacement(
      anchorLeft = 150f,
      anchorTop = 650f,
      anchorRight = 377f,
      anchorBottom = 714f,
      menuWidth = 256,
      naturalHeight = 260,
      containerWidth = 393,
      containerHeight = 852,
      topInsetPx = 44,
      bottomInsetPx = 34,
      marginXPx = 14,
      gapPx = 8,
      topMarginPx = 8,
      bottomClearancePx = 12,
      alignToStart = false,
      alignToEnd = true,
      isRtl = false,
      centerOnWideAnchor = true,
      wideAnchorSlackPx = 24,
      viewportTop = 112f,
      viewportBottom = 730f,
    )
    assertEquals(121, placement.x)
    assertEquals(382, placement.y)
    assertEquals(1f, placement.pivotY, 0.001f)
  }

  @Test
  fun tallWideAssistantBubbleCentersHorizontallyAndAnchorsToTapInsideViewport() {
    val tapUpper = computeFloatingMenuPlacement(
      anchorLeft = 16f,
      anchorTop = -120f,
      anchorRight = 346f,
      anchorBottom = 900f,
      menuWidth = 256,
      naturalHeight = 330,
      containerWidth = 393,
      containerHeight = 852,
      topInsetPx = 44,
      bottomInsetPx = 34,
      marginXPx = 14,
      gapPx = 8,
      topMarginPx = 8,
      bottomClearancePx = 12,
      alignToStart = true,
      alignToEnd = false,
      isRtl = false,
      centerOnWideAnchor = true,
      wideAnchorSlackPx = 24,
      tapX = 140f,
      tapY = 260f,
      viewportTop = 112f,
      viewportBottom = 730f,
    )
    assertEquals(53, tapUpper.x)
    assertEquals(268, tapUpper.y)
    assertTrue(tapUpper.y + 330 <= 730 - 12)

    val tapLower = computeFloatingMenuPlacement(
      anchorLeft = 16f,
      anchorTop = -120f,
      anchorRight = 346f,
      anchorBottom = 900f,
      menuWidth = 256,
      naturalHeight = 330,
      containerWidth = 393,
      containerHeight = 852,
      topInsetPx = 44,
      bottomInsetPx = 34,
      marginXPx = 14,
      gapPx = 8,
      topMarginPx = 8,
      bottomClearancePx = 12,
      alignToStart = true,
      alignToEnd = false,
      isRtl = false,
      centerOnWideAnchor = true,
      wideAnchorSlackPx = 24,
      tapX = 210f,
      tapY = 640f,
      viewportTop = 112f,
      viewportBottom = 730f,
    )
    assertEquals(53, tapLower.x)
    assertEquals(302, tapLower.y)
    assertTrue(tapLower.y >= 112 + 8)
    assertTrue(tapLower.y + 330 <= 730 - 12)
  }
}
