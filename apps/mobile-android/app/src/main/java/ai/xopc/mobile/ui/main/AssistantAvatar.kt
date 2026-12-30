package ai.xopc.mobile.ui.main

import android.graphics.Bitmap
import android.util.LruCache
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.res.imageResource
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp

@Composable
private fun Modifier.workingAvatarPulse(active: Boolean): Modifier {
  val motionAllowed = rememberMotionAllowed()
  if (!active || !motionAllowed) return this
  val transition = rememberInfiniteTransition(label = "avatar-working-pulse")
  val phase by transition.animateFloat(
    initialValue = 0f,
    targetValue = 1f,
    animationSpec = infiniteRepeatable(
      animation = tween(durationMillis = 1100, easing = FastOutSlowInEasing),
      repeatMode = RepeatMode.Reverse,
    ),
    label = "avatar-working-phase",
  )
  return this.graphicsLayer {
    val scale = 0.96f + phase * 0.10f
    scaleX = scale
    scaleY = scale
    alpha = 0.86f + phase * 0.14f
  }
}

private val assistantAvatarCache = LruCache<String, Bitmap>(32)

private fun assistantAvatarCacheKey(gatewayId: String, agentId: String): String = "$gatewayId:$agentId"

internal fun cachedAssistantAvatar(gatewayId: String, agentId: String): Bitmap? {
  if (gatewayId.isBlank() || agentId.isBlank()) return null
  return assistantAvatarCache.get(assistantAvatarCacheKey(gatewayId, agentId))
}

internal fun storeAssistantAvatar(gatewayId: String, agentId: String, bitmap: Bitmap) {
  if (gatewayId.isBlank() || agentId.isBlank()) return
  assistantAvatarCache.put(assistantAvatarCacheKey(gatewayId, agentId), bitmap)
}

internal fun clearAssistantAvatarCache() {
  assistantAvatarCache.evictAll()
}

internal fun hasAssistantAvatarCacheEntries(): Boolean = assistantAvatarCache.size() > 0

internal enum class AssistantAvatarVisualState { CustomImage, LoadingPlaceholder, BuiltInLoopi }

internal fun resolveAssistantAvatarVisualState(
  hasAvatar: Boolean,
  appearance: String,
  loading: Boolean,
): AssistantAvatarVisualState = when {
  hasAvatar && appearance == "custom" -> AssistantAvatarVisualState.CustomImage
  appearance == "custom" && loading -> AssistantAvatarVisualState.LoadingPlaceholder
  else -> AssistantAvatarVisualState.BuiltInLoopi
}

@Composable
internal fun AssistantAvatar(
  avatar: Bitmap?,
  appearance: String,
  extent: Dp,
  active: Boolean,
  modifier: Modifier = Modifier,
  working: Boolean = false,
  loading: Boolean = false,
) {
  when (resolveAssistantAvatarVisualState(avatar != null, appearance, loading)) {
    AssistantAvatarVisualState.CustomImage -> Image(
      requireNotNull(avatar).asImageBitmap(),
      contentDescription = null,
      contentScale = ContentScale.Crop,
      modifier = modifier.size(extent).clip(CircleShape).workingAvatarPulse(active && working),
    )
    AssistantAvatarVisualState.LoadingPlaceholder -> Box(
      modifier.size(extent).clip(CircleShape).background(MaterialTheme.colorScheme.surfaceContainerHigh),
    )
    AssistantAvatarVisualState.BuiltInLoopi -> {
      val background = when (appearance) {
        "loopi-care" -> MaterialTheme.colorScheme.tertiaryContainer
        "loopi-curious" -> MaterialTheme.colorScheme.secondaryContainer
        else -> MaterialTheme.colorScheme.surface
      }
      Box(
        modifier.size(extent).clip(CircleShape).background(background),
        contentAlignment = Alignment.Center,
      ) {
        LoopiIcon(extent = extent, compact = extent.value < 32f, active = active, working = working)
      }
    }
  }
}

internal enum class StarterAvatarActivity { Idle, Working, Waiting, Delivered }

@Composable
private fun StarterMotionAvatar(atlas: Int, extent: Dp, activity: StarterAvatarActivity, active: Boolean, modifier: Modifier) {
  val image = ImageBitmap.imageResource(atlas)
  val enabled = active && rememberMotionAllowed()
  var frame by remember(atlas) { mutableIntStateOf(0) }
  var previous by remember(atlas) { mutableStateOf(activity) }
  LaunchedEffect(atlas, activity, enabled) {
    val completed = activity == StarterAvatarActivity.Delivered && previous == StarterAvatarActivity.Working
    previous = activity
    frame = when (activity) {
      StarterAvatarActivity.Waiting -> 3
      StarterAvatarActivity.Working -> 4
      else -> 0
    }
    if (!enabled || activity == StarterAvatarActivity.Waiting) return@LaunchedEffect
    if (activity == StarterAvatarActivity.Working) {
      while (true) {
        for (step in 4..11) { frame = step; delay(170) }
      }
    }
    if (completed) {
      for (step in 12..15) { frame = step; delay(145) }
    }
    while (true) {
      frame = 0; delay(3600)
      for (step in listOf(1, 2, 1)) { frame = step; delay(75) }
    }
  }
  Canvas(modifier.size(extent)) {
    val tile = image.width / 4
    drawImage(image, srcOffset = IntOffset(frame % 4 * tile, frame / 4 * tile),
      srcSize = IntSize(tile, tile), dstSize = IntSize(size.width.roundToInt(), size.height.roundToInt()))
  }
}

@Composable
internal fun AgentAvatar(
  avatar: Bitmap?,
  reference: String,
  agentId: String,
  extent: Dp,
  active: Boolean,
  modifier: Modifier = Modifier,
  fallbackName: String = agentId,
  working: Boolean = false,
  waiting: Boolean = false,
  delivered: Boolean = false,
) {
  val runtime = runtimeAvatar(reference)
  val builtInAvatar = runtime?.still ?: builtInAgentAvatar(agentId)
  val atlas = if (reference.isBlank()) starterMotionAtlas(agentId) else runtime?.atlas
  if (atlas != null && active) {
    val activity = when {
      waiting -> StarterAvatarActivity.Waiting
      working -> StarterAvatarActivity.Working
      delivered -> StarterAvatarActivity.Delivered
      else -> StarterAvatarActivity.Idle
    }
    StarterMotionAvatar(atlas, extent, activity, active, modifier)
  } else if (avatar != null && atlas == null) {
    AssistantAvatar(avatar, "custom", extent, active, modifier, working = working)
  } else if (reference.startsWith("xopc:loopi:")) {
    AssistantAvatar(
      null,
      when (reference.substringAfterLast(':')) {
        "care" -> "loopi-care"
        "curious" -> "loopi-curious"
        else -> "loopi"
      },
      extent,
      active,
      modifier,
      working = working,
    )
  } else if (builtInAvatar != null) {
    Image(
      painterResource(builtInAvatar),
      contentDescription = null,
      contentScale = ContentScale.Crop,
      modifier = modifier.size(extent).clip(CircleShape).workingAvatarPulse(active && working),
    )
  } else if (agentId.isNotBlank() || fallbackName.isNotBlank()) {
    Box(
      modifier.size(extent).clip(CircleShape).background(MaterialTheme.colorScheme.secondaryContainer)
        .workingAvatarPulse(active && working),
      contentAlignment = Alignment.Center,
    ) {
      val initial = remember(fallbackName, agentId) {
        val name = fallbackName.trim().ifBlank { agentId.ifBlank { "?" } }.uppercase()
        val characters = android.icu.text.BreakIterator.getCharacterInstance().apply { setText(name) }
        name.substring(0, characters.next())
      }
      Text(
        initial,
        color = MaterialTheme.colorScheme.onSecondaryContainer,
        maxLines = 1,
        style = if (extent.value <= 24) MaterialTheme.typography.labelSmall else LocalTextStyle.current,
      )
    }
  } else {
    AssistantAvatar(null, "loopi", extent, active, modifier, working = working)
  }
}
