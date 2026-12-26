package ai.xopc.mobile.ui.main

internal const val CHAT_IMAGE_MAX_VISIBLE = 9
internal const val CHAT_IMAGE_COLLAGE_GAP_DP = 2f
internal const val CHAT_USER_MEDIA_INSET_DP = 0f
internal const val CHAT_USER_MULTI_PHOTO_VERTICAL_PADDING_DP = 8f
internal const val CHAT_USER_SINGLE_PHOTO_MIN_WIDTH_DP = 216f
internal const val CHAT_USER_MULTI_PHOTO_MIN_WIDTH_DP = 264f
internal const val CHAT_USER_PHOTO_MAX_WIDTH_DP = 268f
internal const val CHAT_CAPTIONED_SINGLE_PHOTO_MAX_HEIGHT_DP = 220f
internal const val CHAT_SINGLE_PHOTO_MAX_HEIGHT_DP = 280f
internal const val CHAT_SINGLE_PHOTO_MIN_HEIGHT_DP = 112f
internal const val CHAT_STANDALONE_PHOTO_MIN_WIDTH_DP = 156f
internal const val CHAT_STANDALONE_PHOTO_MAX_WIDTH_DP = 256f
internal const val CHAT_DEFAULT_PHOTO_ASPECT_RATIO = 4f / 3f
internal const val CHAT_TALL_PORTRAIT_ASPECT_THRESHOLD = 0.65f

internal data class ChatImageSize(val width: Float, val height: Float)

internal data class ChatCollageRow(
  val startIndex: Int,
  val count: Int,
  val tileWidth: Float,
  val tileHeight: Float,
)

internal sealed interface ChatCollagePlan {
  data class AsymmetricThree(
    val totalHeight: Float,
    val leftWidth: Float,
    val rightWidth: Float,
    val rightTileHeight: Float,
  ) : ChatCollagePlan

  data class Rows(val rows: List<ChatCollageRow>) : ChatCollagePlan
}

internal fun chatCollageOverflowCount(imageCount: Int): Int =
  (imageCount - CHAT_IMAGE_MAX_VISIBLE).coerceAtLeast(0)

internal fun computeUserPhotoBubbleWidth(
  maxBubbleWidth: Float,
  textWidth: Float,
  imageCount: Int,
  imageOnly: Boolean,
): Float {
  val safeMax = maxBubbleWidth.coerceAtLeast(44f)
  if (imageOnly && imageCount <= 1) {
    return minOf(safeMax, CHAT_STANDALONE_PHOTO_MAX_WIDTH_DP)
  }
  val cappedMax = minOf(safeMax, CHAT_USER_PHOTO_MAX_WIDTH_DP)
  if (imageOnly) {
    return cappedMax
  }
  val preferredMin = if (imageCount > 1) CHAT_USER_MULTI_PHOTO_MIN_WIDTH_DP else CHAT_USER_SINGLE_PHOTO_MIN_WIDTH_DP
  val minW = minOf(cappedMax, preferredMin)
  return textWidth.coerceIn(minW, cappedMax)
}

internal fun prefersTopCropForChatPhoto(naturalRatio: Float?): Boolean =
  naturalRatio != null && naturalRatio.isFinite() && naturalRatio > 0f && naturalRatio < CHAT_TALL_PORTRAIT_ASPECT_THRESHOLD

internal fun computeSingleChatImageSize(
  availableWidth: Float,
  naturalRatio: Float?,
  fillWidth: Boolean,
): ChatImageSize {
  val safeAvailable = availableWidth.coerceAtLeast(1f)
  val validRatio = naturalRatio?.takeIf { it.isFinite() && it > 0f }
  if (fillWidth) {
    val clamped = (validRatio ?: CHAT_DEFAULT_PHOTO_ASPECT_RATIO).coerceIn(0.75f, 1.95f)
    val height = (safeAvailable / clamped).coerceIn(CHAT_SINGLE_PHOTO_MIN_HEIGHT_DP, CHAT_CAPTIONED_SINGLE_PHOTO_MAX_HEIGHT_DP)
    return ChatImageSize(width = safeAvailable, height = height)
  }
  val maxW = minOf(safeAvailable, CHAT_STANDALONE_PHOTO_MAX_WIDTH_DP)
  val minW = minOf(maxW, CHAT_STANDALONE_PHOTO_MIN_WIDTH_DP)
  if (validRatio == null) {
    val width = minOf(maxW, 232f)
    val height = (width / CHAT_DEFAULT_PHOTO_ASPECT_RATIO).coerceIn(CHAT_SINGLE_PHOTO_MIN_HEIGHT_DP, CHAT_SINGLE_PHOTO_MAX_HEIGHT_DP)
    return ChatImageSize(width = width, height = height)
  }
  val clamped = validRatio.coerceIn(0.62f, 1.85f)
  return when {
    clamped < 0.9f -> {
      val targetH = minOf(CHAT_SINGLE_PHOTO_MAX_HEIGHT_DP, maxW / clamped)
      val width = (targetH * clamped).coerceIn(minW, maxW)
      val height = (width / clamped).coerceIn(CHAT_SINGLE_PHOTO_MIN_HEIGHT_DP, CHAT_SINGLE_PHOTO_MAX_HEIGHT_DP)
      ChatImageSize(width = width, height = height)
    }
    clamped <= 1.15f -> {
      val width = minOf(maxW, 228f)
      val height = (width / clamped).coerceIn(CHAT_SINGLE_PHOTO_MIN_HEIGHT_DP, CHAT_SINGLE_PHOTO_MAX_HEIGHT_DP)
      ChatImageSize(width = width, height = height)
    }
    else -> {
      val width = maxW
      val height = (width / clamped).coerceIn(CHAT_SINGLE_PHOTO_MIN_HEIGHT_DP, CHAT_SINGLE_PHOTO_MAX_HEIGHT_DP)
      ChatImageSize(width = width, height = height)
    }
  }
}

internal fun computeChatCollagePlan(
  imageCount: Int,
  availableWidth: Float,
  gap: Float = CHAT_IMAGE_COLLAGE_GAP_DP,
): ChatCollagePlan {
  val safeWidth = availableWidth.coerceAtLeast(2f)
  val visible = imageCount.coerceIn(0, CHAT_IMAGE_MAX_VISIBLE)
  if (visible == 3) {
    val totalHeight = (safeWidth * 0.72f).coerceIn(140f, 240f)
    val usableWidth = (safeWidth - gap).coerceAtLeast(2f)
    val leftWidth = usableWidth * 0.58f
    val rightWidth = (usableWidth - leftWidth).coerceAtLeast(1f)
    val rightTileHeight = ((totalHeight - gap) / 2f).coerceAtLeast(1f)
    return ChatCollagePlan.AsymmetricThree(
      totalHeight = totalHeight,
      leftWidth = leftWidth,
      rightWidth = rightWidth,
      rightTileHeight = rightTileHeight,
    )
  }
  val counts = when (visible) {
    0 -> emptyList()
    1 -> listOf(1)
    2 -> listOf(2)
    4 -> listOf(2, 2)
    5 -> listOf(2, 3)
    6 -> listOf(3, 3)
    7 -> listOf(2, 3, 2)
    8 -> listOf(2, 3, 3)
    else -> listOf(3, 3, 3)
  }
  val rows = mutableListOf<ChatCollageRow>()
  var offset = 0
  for (count in counts) {
    val tileWidth = ((safeWidth - gap * (count - 1)) / count).coerceAtLeast(1f)
    val tileHeight = when {
      visible == 2 -> ((safeWidth - gap) * 0.56f).coerceAtLeast(100f)
      visible == 4 -> tileWidth.coerceIn(96f, 144f)
      count == 2 && visible == 5 -> ((safeWidth - gap) * 0.46f).coerceAtLeast(92f)
      count == 2 -> ((safeWidth - gap) * 0.42f).coerceAtLeast(88f)
      else -> tileWidth.coerceAtLeast(64f)
    }
    rows += ChatCollageRow(startIndex = offset, count = count, tileWidth = tileWidth, tileHeight = tileHeight)
    offset += count
  }
  return ChatCollagePlan.Rows(rows)
}

internal const val CHAT_IMAGE_STACK_MAX_VISIBLE = 3
internal const val CHAT_IMAGE_STACK_ASPECT_RATIO = 4f / 5f

internal data class ChatImageStackLayer(
  val offsetXDp: Float,
  val offsetYDp: Float,
  val rotationDegrees: Float,
  val scale: Float,
  val alpha: Float,
  val zIndex: Float,
)

internal fun wrapChatImageStackIndex(index: Int, count: Int): Int {
  if (count <= 0) return 0
  return ((index % count) + count) % count
}

internal fun visibleChatImageStackIndices(activeIndex: Int, count: Int): List<Int> {
  if (count <= 0) return emptyList()
  val visibleCount = minOf(count, CHAT_IMAGE_STACK_MAX_VISIBLE)
  val active = wrapChatImageStackIndex(activeIndex, count)
  return List(visibleCount) { offset -> wrapChatImageStackIndex(active + offset, count) }
}

internal fun chatImageStackLayer(offset: Int, compact: Boolean): ChatImageStackLayer = when (offset) {
  0 -> ChatImageStackLayer(0f, 0f, 0f, 1f, 1f, 30f)
  1 -> ChatImageStackLayer(
    offsetXDp = if (compact) 10f else 13f,
    offsetYDp = if (compact) 5f else 6f,
    rotationDegrees = if (compact) 3.0f else 3.2f,
    scale = 0.96f,
    alpha = 0.96f,
    zIndex = 20f,
  )
  else -> ChatImageStackLayer(
    offsetXDp = if (compact) 18f else 22f,
    offsetYDp = if (compact) 9f else 11f,
    rotationDegrees = if (compact) 5.2f else 5.6f,
    scale = 0.92f,
    alpha = 0.84f,
    zIndex = 10f,
  )
}

internal fun computeChatImageStackCardSize(availableWidthDp: Float, compact: Boolean): ChatImageSize {
  val horizontalReserve = if (compact) 44f else 52f
  val maxWidth = if (compact) 196f else 236f
  val minWidth = if (compact) 132f else 156f
  val cardWidth = (availableWidthDp - horizontalReserve).coerceIn(minWidth, maxWidth)
  val cardHeight = cardWidth / CHAT_IMAGE_STACK_ASPECT_RATIO
  return ChatImageSize(width = cardWidth, height = cardHeight)
}
