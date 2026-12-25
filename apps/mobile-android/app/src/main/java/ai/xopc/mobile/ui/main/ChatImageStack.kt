package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun MessageImageStack(
  images: List<ConversationMedia>,
  compact: Boolean = false,
  modifier: Modifier = Modifier,
  load: (suspend (ConversationMedia) -> ByteArray)?,
  onLongClick: (() -> Unit)? = null,
  onOpen: (ConversationMedia) -> Unit,
) {
  if (images.isEmpty()) return
  val count = images.size
  var rawActiveIndex by remember(images.map { it.id.ifBlank { it.uri } }) { mutableIntStateOf(0) }
  val activeIndex = wrapChatImageStackIndex(rawActiveIndex, count)
  var dragOffsetPx by remember { mutableFloatStateOf(0f) }
  val motionAllowed = rememberMotionAllowed()
  val view = LocalView.current
  val density = LocalDensity.current
  val swipeThresholdPx = with(density) { 48.dp.toPx() }

  fun step(direction: Int) {
    if (count < 2) return
    XopcHaptics.selection(view)
    rawActiveIndex = wrapChatImageStackIndex(activeIndex + direction, count)
    dragOffsetPx = 0f
  }

  val visibleIndices = remember(activeIndex, count) {
    visibleChatImageStackIndices(activeIndex, count)
  }

  val leadingPad = if (compact) 10.dp else 12.dp
  val trailingPad = if (compact) 34.dp else 40.dp
  val cardShape = themedCorners(16)

  BoxWithConstraints(modifier = modifier.testTag("message-image-grid")) {
    val cardSize = computeChatImageStackCardSize(maxWidth.value, compact)
    val cardWidth = cardSize.width.dp
    val cardHeight = cardSize.height.dp
    val stageWidth = cardWidth + leadingPad + trailingPad

    Column(
      horizontalAlignment = Alignment.Start,
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Box(
        modifier = Modifier
          .width(stageWidth)
          .height(cardHeight + 18.dp),
      ) {
        Box(
          modifier = Modifier
            .padding(start = leadingPad, top = 4.dp)
            .width(cardWidth)
            .height(cardHeight),
        ) {
          visibleIndices.asReversed().forEach { itemIndex ->
            val offset = visibleIndices.indexOf(itemIndex)
            val item = images[itemIndex]
            val layer = chatImageStackLayer(offset, compact)
            val isActive = offset == 0
            val animSpec = if (motionAllowed) XopcMotionTokens.composerSpring<Float>() else snap()

            key(item.id.ifBlank { item.uri } + "#$itemIndex") {
              val animatedOffsetX by animateFloatAsState(
                targetValue = with(density) { layer.offsetXDp.dp.toPx() },
                animationSpec = animSpec,
                label = "stack-x",
              )
              val animatedOffsetY by animateFloatAsState(
                targetValue = with(density) { layer.offsetYDp.dp.toPx() },
                animationSpec = animSpec,
                label = "stack-y",
              )
              val animatedRotation by animateFloatAsState(
                targetValue = layer.rotationDegrees,
                animationSpec = animSpec,
                label = "stack-rot",
              )
              val animatedScale by animateFloatAsState(
                targetValue = layer.scale,
                animationSpec = animSpec,
                label = "stack-scale",
              )
              val animatedAlpha by animateFloatAsState(
                targetValue = layer.alpha,
                animationSpec = animSpec,
                label = "stack-alpha",
              )

              val liveDragX = if (isActive) dragOffsetPx else 0f
              val liveDragRot = if (isActive) (dragOffsetPx / with(density) { 26.dp.toPx() }) else 0f

              val dragModifier = if (isActive && count > 1) {
                Modifier.pointerInput(activeIndex, count) {
                  detectHorizontalDragGestures(
                    onDragEnd = {
                      when {
                        dragOffsetPx <= -swipeThresholdPx -> step(1)
                        dragOffsetPx >= swipeThresholdPx -> step(-1)
                        else -> dragOffsetPx = 0f
                      }
                    },
                    onDragCancel = { dragOffsetPx = 0f },
                    onHorizontalDrag = { change, dragAmount ->
                      change.consume()
                      dragOffsetPx += dragAmount
                    },
                  )
                }
              } else {
                Modifier
              }

              MessageImageStackCard(
                item = item,
                widthDp = cardSize.width,
                heightDp = cardSize.height,
                shape = cardShape,
                isActive = isActive,
                load = load,
                onLongClick = if (isActive) onLongClick else null,
                onClick = {
                  if (isActive) onOpen(item) else step(1)
                },
                modifier = Modifier
                  .fillMaxSize()
                  .zIndex(layer.zIndex)
                  .graphicsLayer {
                    translationX = animatedOffsetX + liveDragX
                    translationY = animatedOffsetY
                    rotationZ = animatedRotation + liveDragRot
                    scaleX = animatedScale
                    scaleY = animatedScale
                    alpha = animatedAlpha
                    transformOrigin = TransformOrigin(0.5f, 0.8f)
                  }
                  .then(dragModifier),
              )
            }
          }
        }

        if (count > 1) {
          val prevLabel = stringResource(R.string.message_previous_image)
          val nextLabel = stringResource(R.string.message_next_image)

          Surface(
            onClick = { step(-1) },
            shape = CircleShape,
            color = floatingPillSurfaceColor(MaterialTheme.colorScheme),
            modifier = Modifier
              .align(Alignment.CenterStart)
              .size(30.dp)
              .zIndex(40f)
              .graphicsLayer { alpha = if (activeIndex > 0) 1f else 0.72f }
              .semantics { contentDescription = prevLabel }
              .testTag("message-image-stack-previous"),
          ) {
            Box(contentAlignment = Alignment.Center) {
              ActionIcon(
                R.drawable.action_chevron_left,
                size = 16.dp,
                color = MaterialTheme.colorScheme.onSurface,
              )
            }
          }

          Surface(
            onClick = { step(1) },
            shape = CircleShape,
            color = floatingPillSurfaceColor(MaterialTheme.colorScheme),
            modifier = Modifier
              .align(Alignment.CenterEnd)
              .size(30.dp)
              .zIndex(40f)
              .semantics { contentDescription = nextLabel }
              .testTag("message-image-stack-next"),
          ) {
            Box(contentAlignment = Alignment.Center) {
              ActionIcon(
                R.drawable.action_chevron_right,
                size = 16.dp,
                color = MaterialTheme.colorScheme.onSurface,
              )
            }
          }
        }
      }

      Row(
        modifier = Modifier.padding(start = leadingPad),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
      ) {
        ActionIcon(
          R.drawable.material_photo_library,
          size = 14.dp,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
          text = stringResource(R.string.message_image_stack_count, count),
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (count > 1) {
          Text(
            text = "· ${activeIndex + 1}/$count",
            style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
            color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.75f),
          )
        }
      }
    }
  }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun MessageImageStackCard(
  item: ConversationMedia,
  widthDp: Float,
  heightDp: Float,
  shape: androidx.compose.ui.graphics.Shape,
  isActive: Boolean,
  load: (suspend (ConversationMedia) -> ByteArray)?,
  onLongClick: (() -> Unit)?,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val decodeTarget = (maxOf(widthDp, heightDp) * 3f).roundToInt().coerceIn(320, 1024)
  val currentLoad by rememberUpdatedState(load)
  val hasLoader = load != null
  val cacheKey = remember(item, decodeTarget) { ChatThumbnailCache.bitmapKey(item, decodeTarget) }
  val cachedBitmap = remember(cacheKey) { ChatThumbnailCache.getBitmap(item, decodeTarget) }
  val result by produceState<Result<android.graphics.Bitmap>?>(
    initialValue = cachedBitmap?.let { Result.success(it) },
    cacheKey,
    hasLoader,
  ) {
    val hit = ChatThumbnailCache.getBitmap(item, decodeTarget)
    if (hit != null) {
      value = Result.success(hit)
      return@produceState
    }
    value = runCatching {
      val bytes = currentLoad?.invoke(item) ?: error("MEDIA_UNAVAILABLE")
      withContext(Dispatchers.Default) { decodeChatThumbnail(bytes, decodeTarget) ?: error("INVALID_IMAGE") }
    }.onSuccess { decoded ->
      ChatThumbnailCache.putBitmap(item, decodeTarget, decoded)
    }.onFailure { if (it is CancellationException) throw it }
  }
  val bitmap = result?.getOrNull()
  val clickModifier = if (onLongClick != null) {
    Modifier.combinedClickable(
      onClick = onClick,
      onLongClick = onLongClick,
      hapticFeedbackEnabled = true,
      onLongClickLabel = stringResource(R.string.assistant_message_more),
    )
  } else {
    Modifier.clickable(onClick = onClick)
  }

  val innerFrameShape = themedCorners(15)
  val contentShape = themedCorners(13)

  Box(
    modifier = modifier
      .clip(shape)
      .background(MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f))
      .padding(1.dp)
      .clip(innerFrameShape)
      .background(MaterialTheme.colorScheme.surface)
      .padding(2.dp)
      .clip(contentShape)
      .background(MaterialTheme.colorScheme.surfaceContainerHigh)
      .then(clickModifier)
      .then(if (isActive) Modifier.testTag("message-image-${item.id}") else Modifier),
    contentAlignment = Alignment.Center,
  ) {
    if (bitmap != null) {
      Image(
        bitmap = bitmap.asImageBitmap(),
        contentDescription = if (isActive) item.name else null,
        modifier = Modifier
          .fillMaxSize()
          .then(if (isActive) Modifier.testTag("message-image-thumbnail-${item.id}") else Modifier),
        contentScale = ContentScale.Crop,
        alignment = Alignment.TopCenter,
      )
    } else if (result == null) {
      Box(
        modifier = Modifier
          .fillMaxSize()
          .background(MaterialTheme.colorScheme.surfaceContainerHigh)
          .xopcShimmer(true),
      )
    } else {
      ActionIcon(R.drawable.action_photo, size = 22.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
  }
}
