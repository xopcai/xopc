package ai.xopc.mobile.ui.main

import kotlin.math.ceil

internal const val CHAT_BUBBLE_TEXT_SLACK_DP = 8f
internal const val CHAT_USER_BUBBLE_MAX_WIDTH_DP = 360f

private val userWideMarkdown = Regex("""(?:^|\n)\s*(?:#{1,6}\s|[-+*]\s|\d+[.)]\s|>\s|```)|\|.*\||\$\$""")

internal fun hasWideUserMarkdown(text: String): Boolean = userWideMarkdown.containsMatchIn(text)

internal fun computeMeasuredUserTextBubbleWidth(
  text: String,
  replyPreview: String?,
  horizontalAllowanceDp: Float,
  minimumWidthDp: Float,
  maxBubbleWidthDp: Float,
  measureBodyLineDp: (String) -> Float,
  measureQuoteLineDp: (String) -> Float,
): Float {
  val cappedMax = maxBubbleWidthDp.coerceAtLeast(minimumWidthDp)
  if (text.isNotEmpty() && hasWideUserMarkdown(text)) {
    return cappedMax
  }

  var widestBodyDp = 0f
  if (text.isNotEmpty()) {
    for (line in text.lineSequence()) {
      if (line.isEmpty()) continue
      if (line.length > 80) {
        return cappedMax
      }
      val rawLineDp = measureBodyLineDp(line)
      val measuredLineDp = if ('`' in line) rawLineDp * 1.2f else rawLineDp
      if (measuredLineDp > widestBodyDp) {
        widestBodyDp = measuredLineDp
      }
      if (ceil(widestBodyDp) + horizontalAllowanceDp >= cappedMax) {
        return cappedMax
      }
    }
  }

  val quoteWidthDp = replyPreview
    ?.replace('\r', ' ')
    ?.replace('\n', ' ')
    ?.trim()
    ?.takeIf { it.isNotEmpty() }
    ?.let { preview -> measureQuoteLineDp(preview.take(32)) + 34f }
    ?: 0f

  val contentWidthDp = maxOf(widestBodyDp, quoteWidthDp)
  if (contentWidthDp <= 0f) {
    return minimumWidthDp
  }
  val totalDp = ceil(contentWidthDp) + horizontalAllowanceDp
  return totalDp.coerceIn(minimumWidthDp, cappedMax)
}
