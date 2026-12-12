package ai.xopc.mobile.ui.main

import android.graphics.Bitmap
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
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

@Composable
internal fun AssistantAvatar(
  avatar: Bitmap?,
  appearance: String,
  extent: Dp,
  active: Boolean,
  modifier: Modifier = Modifier,
  working: Boolean = false,
) {
  if (avatar != null && appearance == "custom") {
    Image(
      avatar.asImageBitmap(),
      contentDescription = null,
      contentScale = ContentScale.Crop,
      modifier = modifier.size(extent).clip(CircleShape).workingAvatarPulse(active && working),
    )
  } else {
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
) {
  val builtInAvatar = builtInAgentAvatar(agentId)
  if (avatar != null) {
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
