package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ConversationMedia
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.ui.unit.dp
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatScrollStabilityTest {

  private fun mainUiSource(fileName: String): String {
    val candidates = listOf(
      File("src/main/java/ai/xopc/mobile/ui/main/$fileName"),
      File("app/src/main/java/ai/xopc/mobile/ui/main/$fileName"),
    )
    return candidates.firstOrNull { it.isFile }?.readText()
      ?: error("Could not locate $fileName from ${File(".").absolutePath}")
  }

  private fun assistantChatScreenSource(): String = mainUiSource("AssistantChatScreen.kt")

  @Test
  fun chatMessagePaddingUsesStructuralEquality() {
    val insets = PaddingValues(bottom = 84.dp)
    val first = ChatMessagePadding(insets, 110.dp, 12.dp)
    val second = ChatMessagePadding(insets, 110.dp, 12.dp)
    val differentTop = ChatMessagePadding(insets, 120.dp, 12.dp)

    assertEquals(first, second)
    assertEquals(first.hashCode(), second.hashCode())
    assertNotEquals(first, differentTop)
  }

  @Test
  fun timelineAnimationsAreSuppressedWhileScrolledUpThroughHistory() {
    assertFalse(
      shouldAnimateTimelinePlacement(
        motionAllowed = true,
        followBottom = false,
        suppressPlacementAnim = false,
      ),
    )
    assertFalse(
      shouldAnimateTimelineFade(
        motionAllowed = true,
        followBottom = false,
        suppressPlacementAnim = false,
        isLive = true,
      ),
    )
    assertFalse(
      shouldAnimateTimelineFade(
        motionAllowed = true,
        followBottom = true,
        suppressPlacementAnim = false,
        isLive = false,
      ),
    )
    assertTrue(
      shouldAnimateTimelinePlacement(
        motionAllowed = true,
        followBottom = true,
        suppressPlacementAnim = false,
      ),
    )
    assertTrue(
      shouldAnimateTimelineFade(
        motionAllowed = true,
        followBottom = true,
        suppressPlacementAnim = false,
        isLive = true,
      ),
    )
  }

  @Test
  fun timelinePlacementAnimationsAreSuppressedDuringOptimisticSendBeforeRunIdArrives() {
    assertTrue(
      shouldSuppressTimelinePlacementAnimation(
        hasOlderAnchor = false,
        historyLoadingOlder = false,
        sending = true,
        activeRunId = null,
        hasLiveText = false,
        showStagedProgress = false,
        showAssistantWaiting = true,
      ),
    )
    assertTrue(
      shouldSuppressTimelinePlacementAnimation(
        hasOlderAnchor = false,
        historyLoadingOlder = false,
        sending = false,
        activeRunId = "run-1",
        hasLiveText = false,
        showStagedProgress = false,
        showAssistantWaiting = true,
      ),
    )
    assertFalse(
      shouldSuppressTimelinePlacementAnimation(
        hasOlderAnchor = false,
        historyLoadingOlder = false,
        sending = false,
        activeRunId = null,
        hasLiveText = false,
        showStagedProgress = false,
        showAssistantWaiting = false,
      ),
    )
  }

  @Test
  fun boundedLruCacheEvictsLeastRecentlyUsedAndRejectsOversizedEntries() {
    val cache = BoundedMemoryLruCache<String, String>(maxCost = 10, costOf = { it.length })
    cache.put("a", "1234")
    cache.put("b", "5678")
    assertEquals("1234", cache.get("a")) // touch "a" so "b" is eldest
    cache.put("c", "9012") // total would be 12 > 10 -> evicts "b"

    assertEquals("1234", cache.get("a"))
    assertNull(cache.get("b"))
    assertEquals("9012", cache.get("c"))

    cache.put("huge", "12345678901") // cost 11 > 10
    assertNull(cache.get("huge"))
    assertEquals(2, cache.size())
  }

  @Test
  fun thumbnailCacheKeysDifferByMediaIdentityAndDecodeTarget() {
    val first = ConversationMedia("img-1", "a.png", "image", "image/png", 100, "/api/files/1")
    val second = ConversationMedia("img-2", "b.png", "image", "image/png", 100, "/api/files/2")

    assertNotEquals(
      ChatThumbnailCache.bitmapKey(first, 1440),
      ChatThumbnailCache.bitmapKey(second, 1440),
    )
    assertNotEquals(
      ChatThumbnailCache.bitmapKey(first, 1440),
      ChatThumbnailCache.bitmapKey(first, 512),
    )
  }

  @Test
  fun assistantTimelineDoesNotUseImeNestedScroll() {
    val source = assistantChatScreenSource()
    assertFalse(
      "AssistantChatScreen LazyColumn must not attach imeNestedScroll(), which causes IME/tab-bar flicker on scroll",
      source.contains(".imeNestedScroll("),
    )
  }

  @Test
  fun streamingCardStateIsDecoupledFromFollowBottomToPreventMidTouchTeardown() {
    val assistantSource = mainUiSource("AssistantChatScreen.kt")
    val sideChatSource = mainUiSource("SideChatSheet.kt")
    assertFalse(
      "AssistantChatScreen must not couple ChatMessageCard.streaming to followBottom",
      assistantSource.contains("streaming = followBottom &&"),
    )
    assertFalse(
      "SideChatSheet must not couple ChatMessageCard.streaming to followBottom",
      sideChatSource.contains("streaming = followBottom &&"),
    )
  }

  @Test
  fun embeddedChatWebViewsUseNestedScrollBridge() {
    val embeddedWebViewFiles = listOf(
      "MathMarkdownView.kt",
      "ChartMarkdownView.kt",
      "ChatPreviewPanel.kt",
      "ChatMcpAppPanel.kt",
    )
    for (fileName in embeddedWebViewFiles) {
      val source = mainUiSource(fileName)
      assertTrue(
        "$fileName must construct ChatNestedScrollWebView so vertical scrolls chain to LazyColumn",
        source.contains("ChatNestedScrollWebView("),
      )
      assertFalse(
        "$fileName must not construct a raw WebView() that swallows vertical chat scrolls",
        Regex("""(?<![A-Za-z0-9_])WebView\(""").containsMatchIn(source),
      )
    }
  }

  @Test
  fun a2uiCatalogOverridesListColumnAndRowToAvoidNestedVerticalLazyColumnCrash() {
    val source = mainUiSource("ChatA2uiPanel.kt")
    assertTrue(
      "ChatA2uiPanel must pass a scroll-safe list implementation to materialA2uiBasicCatalogV1",
      source.contains("list = ChatA2uiList"),
    )
    assertTrue(
      "ChatA2uiPanel must pass a scroll-safe column implementation to materialA2uiBasicCatalogV1",
      source.contains("column = ChatA2uiColumn"),
    )
    assertTrue(
      "ChatA2uiPanel must pass a weight-guarded row implementation to materialA2uiBasicCatalogV1",
      source.contains("row = ChatA2uiRow"),
    )
    assertFalse(
      "ChatA2uiPanel must never nest a vertical LazyColumn inside chat timeline or verticalScroll sheets",
      Regex("""(?<![A-Za-z0-9_])LazyColumn\(""").containsMatchIn(source),
    )
  }

  @Test
  fun sanitizeA2uiLayoutWeightRejectsNonPositiveAndNonFiniteValues() {
    assertNull(sanitizeA2uiLayoutWeight(null))
    assertNull(sanitizeA2uiLayoutWeight(0))
    assertNull(sanitizeA2uiLayoutWeight(0.0))
    assertNull(sanitizeA2uiLayoutWeight(-1))
    assertNull(sanitizeA2uiLayoutWeight(-0.25f))
    assertNull(sanitizeA2uiLayoutWeight(Float.NaN))
    assertNull(sanitizeA2uiLayoutWeight(Double.POSITIVE_INFINITY))
    assertNull(sanitizeA2uiLayoutWeight(Double.NEGATIVE_INFINITY))
    assertEquals(1f, sanitizeA2uiLayoutWeight(1)!!, 0.0001f)
    assertEquals(0.5f, sanitizeA2uiLayoutWeight(0.5)!!, 0.0001f)
    assertEquals(2.5f, sanitizeA2uiLayoutWeight(2.5f)!!, 0.0001f)
  }
}
