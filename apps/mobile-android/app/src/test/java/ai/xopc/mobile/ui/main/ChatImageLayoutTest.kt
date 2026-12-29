package ai.xopc.mobile.ui.main

import androidx.compose.animation.core.Spring
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatImageLayoutTest {
  @Test fun portraitScreenshotFillsCaptionedWidthWithoutHorizontalVoid() {
    val size = computeSingleChatImageSize(availableWidth = 268f, naturalRatio = 9f / 20f, fillWidth = true)
    assertEquals(268f, size.width, 0.01f)
    assertEquals(CHAT_CAPTIONED_SINGLE_PHOTO_MAX_HEIGHT_DP, size.height, 0.01f)
    assertTrue(prefersTopCropForChatPhoto(9f / 20f))
    assertTrue(!prefersTopCropForChatPhoto(3f / 4f))
    assertTrue(!prefersTopCropForChatPhoto(16f / 9f))
    assertTrue(!prefersTopCropForChatPhoto(null))
  }

  @Test fun standalonePortraitScreenshotUsesSleekPortraitWidth() {
    val size = computeSingleChatImageSize(availableWidth = 310f, naturalRatio = 9f / 20f, fillWidth = false)
    assertTrue("Standalone portrait width should be sleek (~174dp), got ${size.width}", size.width in 168f..182f)
    assertEquals(CHAT_SINGLE_PHOTO_MAX_HEIGHT_DP, size.height, 0.01f)
  }

  @Test fun landscapePhotoPreservesNaturalRatioWithinBounds() {
    val captioned = computeSingleChatImageSize(availableWidth = 268f, naturalRatio = 16f / 9f, fillWidth = true)
    assertEquals(268f, captioned.width, 0.01f)
    assertEquals(268f / (16f / 9f), captioned.height, 0.5f)

    val ultrawide = computeSingleChatImageSize(availableWidth = 268f, naturalRatio = 4f, fillWidth = true)
    assertEquals(268f, ultrawide.width, 0.01f)
    assertTrue("Ultrawide height should stay comfortably tappable", ultrawide.height >= CHAT_SINGLE_PHOTO_MIN_HEIGHT_DP)
  }

  @Test fun collagePartitionsEveryCountWithoutEmptySlotsAndCapsAtNine() {
    val three = computeChatCollagePlan(3, 274f) as ChatCollagePlan.AsymmetricThree
    assertTrue(three.leftWidth > three.rightWidth)
    assertEquals(274f - CHAT_IMAGE_COLLAGE_GAP_DP, three.leftWidth + three.rightWidth, 0.01f)
    assertEquals(three.totalHeight, three.rightTileHeight * 2f + CHAT_IMAGE_COLLAGE_GAP_DP, 0.01f)

    val expectedRows = mapOf(
      2 to listOf(2),
      4 to listOf(2, 2),
      5 to listOf(2, 3),
      6 to listOf(3, 3),
      7 to listOf(2, 3, 2),
      8 to listOf(2, 3, 3),
      9 to listOf(3, 3, 3),
      12 to listOf(3, 3, 3),
    )
    for ((count, shape) in expectedRows) {
      val plan = computeChatCollagePlan(count, 274f) as ChatCollagePlan.Rows
      assertEquals("Unexpected row layout for $count images", shape, plan.rows.map { it.count })
      assertEquals(minOf(count, CHAT_IMAGE_MAX_VISIBLE), plan.rows.sumOf { it.count })
    }
    assertEquals(0, chatCollageOverflowCount(9))
    assertEquals(3, chatCollageOverflowCount(12))
  }

  @Test fun captionedUserPhotoBubbleStaysBalancedBetweenMinAndMax() {
    assertEquals(216f, computeUserPhotoBubbleWidth(320f, textWidth = 90f, imageCount = 1, imageOnly = false), 0.01f)
    assertEquals(250f, computeUserPhotoBubbleWidth(320f, textWidth = 250f, imageCount = 1, imageOnly = false), 0.01f)
    assertEquals(268f, computeUserPhotoBubbleWidth(320f, textWidth = 360f, imageCount = 1, imageOnly = false), 0.01f)
    assertEquals(264f, computeUserPhotoBubbleWidth(320f, textWidth = 90f, imageCount = 3, imageOnly = false), 0.01f)
    assertEquals(268f, computeUserPhotoBubbleWidth(320f, textWidth = 0f, imageCount = 3, imageOnly = true), 0.01f)
  }

  @Test fun imageStackWrapsCircularlyAndCapsVisibleLayersAtThree() {
    assertEquals(3, wrapChatImageStackIndex(-1, 4))
    assertEquals(0, wrapChatImageStackIndex(4, 4))
    assertEquals(listOf(0, 1), visibleChatImageStackIndices(0, 2))
    assertEquals(listOf(3, 0, 1), visibleChatImageStackIndices(3, 4))
    assertEquals(3, visibleChatImageStackIndices(0, 10).size)

    val top = chatImageStackLayer(0, compact = false)
    val second = chatImageStackLayer(1, compact = false)
    val third = chatImageStackLayer(2, compact = false)
    assertEquals(0f, top.rotationDegrees, 0.001f)
    assertTrue(top.zIndex > second.zIndex && second.zIndex > third.zIndex)
    assertTrue(second.rotationDegrees > 0f && third.rotationDegrees > second.rotationDegrees)

    val standard = computeChatImageStackCardSize(320f, compact = false)
    val compact = computeChatImageStackCardSize(264f, compact = true)
    assertTrue(standard.width > compact.width)
    assertEquals(CHAT_IMAGE_STACK_ASPECT_RATIO, standard.width / standard.height, 0.02f)
  }

  @Test fun galleryPagerSnapSpecIsCriticallyDampedWithoutBounce() {
    val spec = galleryPagerSnapSpec()
    assertTrue("Gallery pager snap must not bounce", spec.dampingRatio >= Spring.DampingRatioNoBouncy)
    assertTrue("Gallery pager snap stiffness should settle briskly", spec.stiffness >= 500f)
  }

  @Test fun galleryThumbnailVisibilityCheckAvoidsRedundantScroll() {
    // Viewport width 400, 16px padding on each side -> content area 0..368.
    assertTrue(
      isGalleryThumbnailFullyVisible(
        itemOffset = 0,
        itemSize = 48,
        viewportStartOffset = -16,
        viewportEndOffset = 384,
        beforeContentPadding = 16,
        afterContentPadding = 16,
      ),
    )
    assertTrue(
      isGalleryThumbnailFullyVisible(
        itemOffset = 168,
        itemSize = 48,
        viewportStartOffset = -16,
        viewportEndOffset = 384,
        beforeContentPadding = 16,
        afterContentPadding = 16,
      ),
    )
    assertFalse(
      isGalleryThumbnailFullyVisible(
        itemOffset = -12,
        itemSize = 48,
        viewportStartOffset = -16,
        viewportEndOffset = 384,
        beforeContentPadding = 16,
        afterContentPadding = 16,
      ),
    )
    assertFalse(
      isGalleryThumbnailFullyVisible(
        itemOffset = 340,
        itemSize = 48,
        viewportStartOffset = -16,
        viewportEndOffset = 384,
        beforeContentPadding = 16,
        afterContentPadding = 16,
      ),
    )
  }
}
