package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import android.graphics.Bitmap
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.basicMarquee
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

private const val LIVE_STATUS_MIN_DWELL_MS = 650L
private const val LIVE_STATUS_CAROUSEL_MS = 3200L

@Composable
internal fun LiveExecutionStatusBar(
  isAssistantChat: Boolean,
  progress: AssistantRunProgress,
  connected: Boolean,
  paused: Boolean,
  assistantAvatar: Bitmap?,
  assistantAppearance: String,
  agentAvatar: Bitmap?,
  agentAvatarReference: String,
  agentId: String,
  agentDisplayName: String,
  modifier: Modifier = Modifier,
) {
  val motionAllowed = rememberMotionAllowed()
  val terminalStatus = if (paused) "suspended" else progress.terminalStatus
  val isActivelyRunning = terminalStatus == null
  val animate = connected && isActivelyRunning && motionAllowed

  val fallbackText = if (isAssistantChat) {
    progress.assistantAmbientStatus?.let { stringResource(it.labelResId) }
      ?: stringResource(R.string.agent_live_thinking)
  } else {
    stringResource(progress.agentStatusResId)
  }

  val candidateLines = when (terminalStatus) {
    "error" -> listOf(stringResource(R.string.assistant_run_error))
    "suspended" -> listOf(stringResource(R.string.assistant_stages_waiting))
    "cancelled" -> listOf(stringResource(R.string.assistant_stages_interrupted))
    else -> progress.liveDisplayLines(isAssistant = isAssistantChat, fallbackText = fallbackText)
  }
  val targetPrimary = candidateLines.firstOrNull().orEmpty().ifBlank { fallbackText.trimEnd('…', '.') }

  var displayedText by remember(progress.runId) { mutableStateOf(targetPrimary) }
  var lastSwitchMs by remember(progress.runId) { mutableLongStateOf(0L) }
  var hasShownServerStatus by remember(progress.runId) { mutableStateOf(progress.liveStatus != null) }

  LaunchedEffect(targetPrimary, terminalStatus, progress.liveStatus?.seq) {
    val trimmed = targetPrimary.trim()
    val isServerStatus = progress.liveStatus != null
    if (trimmed.isEmpty() || trimmed == displayedText) {
      if (isServerStatus) hasShownServerStatus = true
      return@LaunchedEffect
    }
    val promoteFromPlaceholder = isServerStatus && !hasShownServerStatus
    val immediate = terminalStatus != null || lastSwitchMs == 0L || promoteFromPlaceholder
    if (!immediate) {
      val elapsed = System.currentTimeMillis() - lastSwitchMs
      if (elapsed < LIVE_STATUS_MIN_DWELL_MS) {
        delay(LIVE_STATUS_MIN_DWELL_MS - elapsed)
      }
    }
    displayedText = trimmed
    if (isServerStatus) {
      hasShownServerStatus = true
      lastSwitchMs = System.currentTimeMillis()
    } else if (hasShownServerStatus) {
      lastSwitchMs = System.currentTimeMillis()
    }
  }

  LaunchedEffect(candidateLines, animate) {
    if (!animate || candidateLines.size <= 1) return@LaunchedEffect
    var index = 0
    while (true) {
      delay(LIVE_STATUS_CAROUSEL_MS)
      index = (index + 1) % candidateLines.size
      val next = candidateLines[index].trim()
      if (next.isNotEmpty() && next != displayedText) {
        displayedText = next
        lastSwitchMs = System.currentTimeMillis()
      }
    }
  }

  val baseColor = if (terminalStatus == "error") {
    MaterialTheme.colorScheme.error
  } else {
    MaterialTheme.colorScheme.onSurfaceVariant
  }
  val highlightColor = MaterialTheme.colorScheme.onSurface

  Row(
    horizontalArrangement = Arrangement.spacedBy(10.dp),
    verticalAlignment = Alignment.CenterVertically,
    modifier = modifier
      .fillMaxWidth()
      .padding(vertical = 6.dp)
      .semantics(mergeDescendants = true) { contentDescription = displayedText }
      .testTag(if (isAssistantChat) "assistant-waiting" else "assistant-stages"),
  ) {
    if (isAssistantChat) {
      AssistantAvatar(
        avatar = assistantAvatar,
        appearance = assistantAppearance,
        extent = 22.dp,
        active = connected,
        working = isActivelyRunning,
      )
    } else {
      AgentAvatar(
        avatar = agentAvatar,
        reference = agentAvatarReference,
        agentId = agentId,
        extent = 22.dp,
        active = connected && (isActivelyRunning || terminalStatus == "suspended"),
        fallbackName = agentDisplayName,
        working = isActivelyRunning,
        waiting = terminalStatus == "suspended",
      )
    }

    Box(modifier = Modifier.weight(1f).clipToBounds()) {
      AnimatedContent(
        targetState = displayedText,
        transitionSpec = {
          if (motionAllowed) {
            (slideInVertically(animationSpec = tween(220)) { it / 2 } + fadeIn(tween(220))) togetherWith
              (slideOutVertically(animationSpec = tween(180)) { -it / 2 } + fadeOut(tween(180)))
          } else {
            fadeIn(tween(120)) togetherWith fadeOut(tween(120))
          }
        },
        label = "live-execution-ticker",
      ) { line ->
        LiveStatusShimmerMarqueeText(
          text = line,
          shimmerActive = animate,
          marqueeActive = animate,
          baseColor = baseColor,
          highlightColor = highlightColor,
        )
      }
    }
  }
}

@Composable
private fun LiveStatusShimmerMarqueeText(
  text: String,
  shimmerActive: Boolean,
  marqueeActive: Boolean,
  baseColor: Color,
  highlightColor: Color,
) {
  var widthPx by remember { mutableStateOf(240f) }
  val shimmerBrush: Brush? = if (shimmerActive) {
    val transition = rememberInfiniteTransition(label = "live-status-shimmer")
    val fraction by transition.animateFloat(
      initialValue = -0.6f,
      targetValue = 1.6f,
      animationSpec = infiniteRepeatable(
        animation = tween(durationMillis = 2000, easing = LinearEasing),
        repeatMode = RepeatMode.Restart,
      ),
      label = "live-status-shimmer-x",
    )
    val span = maxOf(widthPx, 120f)
    val band = maxOf(span * 0.42f, 96f)
    val center = fraction * span
    Brush.linearGradient(
      colors = listOf(
        baseColor,
        highlightColor.copy(alpha = 0.85f),
        baseColor,
      ),
      start = Offset(center - band * 0.5f, 0f),
      end = Offset(center + band * 0.5f, band * 0.18f),
    )
  } else {
    null
  }

  val baseStyle = MaterialTheme.typography.bodyMedium
  val effectiveStyle = if (shimmerBrush != null) {
    baseStyle.copy(brush = shimmerBrush)
  } else {
    baseStyle.copy(color = baseColor)
  }

  Text(
    text = text,
    style = effectiveStyle,
    maxLines = 1,
    overflow = TextOverflow.Ellipsis,
    modifier = Modifier
      .fillMaxWidth()
      .onSizeChanged { widthPx = it.width.toFloat().coerceAtLeast(1f) }
      .then(
        if (marqueeActive) {
          Modifier.basicMarquee(iterations = Int.MAX_VALUE, initialDelayMillis = 1200)
        } else {
          Modifier
        },
      ),
  )
}

/** Reveal only newly confirmed answers; transport drafts never reach the Markdown surface. */
@Composable
internal fun rememberAnswerText(text: String, reveal: Boolean): String {
  var displayed by remember { mutableStateOf(if (reveal) "" else text) }
  LaunchedEffect(text) {
    if (!reveal || !android.animation.ValueAnimator.areAnimatorsEnabled()) { displayed = text; return@LaunchedEffect }
    var end = 0
    val step = maxOf(12, (text.length + 31) / 32)
    while (end < text.length) {
      end = minOf(text.length, end + step)
      if (end < text.length && text[end - 1].isHighSurrogate()) end++
      displayed = text.substring(0, end)
      delay(24)
    }
  }
  return displayed
}
