package ai.xopc.mobile.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatBubbleLayoutTest {
  private val allowanceDp = 14f * 2f + CHAT_BUBBLE_TEXT_SLACK_DP

  private fun realisticBodyMeasure(line: String): Float {
    var width = 0f
    for (ch in line) {
      width += if (ch.code > 255) 16.4f else 9.8f
    }
    return width
  }

  private fun realisticQuoteMeasure(line: String): Float {
    var width = 0f
    for (ch in line) {
      width += if (ch.code > 255) 12.6f else 7.6f
    }
    return width
  }

  @Test fun measuresMixedCjkAndLatinTextPerLineWithSafetyAllowance() {
    val measuredLines = mutableListOf<String>()
    val width = computeMeasuredUserTextBubbleWidth(
      text = "从p0到p1分阶段推进",
      replyPreview = null,
      horizontalAllowanceDp = allowanceDp,
      minimumWidthDp = 44f,
      maxBubbleWidthDp = 320f,
      measureBodyLineDp = { line ->
        measuredLines += line
        realisticBodyMeasure(line)
      },
      measureQuoteLineDp = ::realisticQuoteMeasure,
    )

    // 7 * 16.4 + 4 * 9.8 = 154.0dp -> ceil(154) + 36 = 190dp (inner 162dp > 154dp)
    assertEquals(190f, width, 0.01f)
    assertEquals(listOf("从p0到p1分阶段推进"), measuredLines)
  }

  @Test fun measuresWidestLineAcrossMultilineUserMessages() {
    val width = computeMeasuredUserTextBubbleWidth(
      text = "短行\n从p0到p1分阶段推进\nok",
      replyPreview = null,
      horizontalAllowanceDp = allowanceDp,
      minimumWidthDp = 44f,
      maxBubbleWidthDp = 320f,
      measureBodyLineDp = ::realisticBodyMeasure,
      measureQuoteLineDp = ::realisticQuoteMeasure,
    )

    assertEquals(190f, width, 0.01f)
  }

  @Test fun expandsToFitQuotedReplyPreviewWhenWiderThanBody() {
    val width = computeMeasuredUserTextBubbleWidth(
      text = "好",
      replyPreview = "这份修正后的方案\n在降低公网压力方面更平衡",
      horizontalAllowanceDp = allowanceDp,
      minimumWidthDp = 200f,
      maxBubbleWidthDp = 320f,
      measureBodyLineDp = ::realisticBodyMeasure,
      measureQuoteLineDp = ::realisticQuoteMeasure,
    )

    assertTrue("Reply bubble should grow beyond 200dp minimum to fit quote preview, got $width", width > 280f)
    assertTrue("Reply bubble should stay within maxBubbleWidth", width <= 320f)
  }

  @Test fun compensatesInlineCodeMonospaceWidth() {
    val width = computeMeasuredUserTextBubbleWidth(
      text = "看下 `RouteDirector`",
      replyPreview = null,
      horizontalAllowanceDp = allowanceDp,
      minimumWidthDp = 44f,
      maxBubbleWidthDp = 320f,
      measureBodyLineDp = { 140f },
      measureQuoteLineDp = ::realisticQuoteMeasure,
    )
    // 140 * 1.2 = 168 -> ceil(168) + 36 = 204
    assertEquals(204f, width, 0.01f)
  }

  @Test fun widensStructuredMarkdownBlocksWhileKeepingInlinePunctuationCompact() {
    assertTrue(hasWideUserMarkdown("# 标题"))
    assertTrue(hasWideUserMarkdown("- 列表项"))
    assertTrue(hasWideUserMarkdown("1. 第一步"))
    assertTrue(hasWideUserMarkdown("> 引用"))
    assertTrue(hasWideUserMarkdown("```kt\nval x = 1\n```"))
    assertTrue(hasWideUserMarkdown("| a | b |"))
    assertTrue(hasWideUserMarkdown("\$\$x^2\$\$"))
    assertFalse(hasWideUserMarkdown("从p0到p1分阶段推进"))
    assertFalse(hasWideUserMarkdown("p0 -> p1 用 \$100"))

    val markdownWidth = computeMeasuredUserTextBubbleWidth(
      text = "- 列表项",
      replyPreview = null,
      horizontalAllowanceDp = allowanceDp,
      minimumWidthDp = 44f,
      maxBubbleWidthDp = 320f,
      measureBodyLineDp = { 48f },
      measureQuoteLineDp = ::realisticQuoteMeasure,
    )
    assertEquals(320f, markdownWidth, 0.01f)
  }

  @Test fun respectsMinimumWidthForEmptyTextAndCapsLongLines() {
    val emptyWidth = computeMeasuredUserTextBubbleWidth(
      text = "",
      replyPreview = null,
      horizontalAllowanceDp = allowanceDp,
      minimumWidthDp = 132f,
      maxBubbleWidthDp = 320f,
      measureBodyLineDp = ::realisticBodyMeasure,
      measureQuoteLineDp = ::realisticQuoteMeasure,
    )
    assertEquals(132f, emptyWidth, 0.01f)

    val longWidth = computeMeasuredUserTextBubbleWidth(
      text = "很长的文字".repeat(25),
      replyPreview = null,
      horizontalAllowanceDp = allowanceDp,
      minimumWidthDp = 44f,
      maxBubbleWidthDp = 320f,
      measureBodyLineDp = ::realisticBodyMeasure,
      measureQuoteLineDp = ::realisticQuoteMeasure,
    )
    assertEquals(320f, longWidth, 0.01f)
  }
}
