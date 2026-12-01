package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.StartOffset
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.key
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

@Composable
internal fun AssistantWaitingBubble(
  connected: Boolean,
  ambientStatus: PersonalAmbientStatus? = null,
) {
  val waitingLabel = ambientStatus?.let { stringResource(it.labelResId) } ?: stringResource(R.string.assistant_running)
  val animate = connected && android.animation.ValueAnimator.areAnimatorsEnabled()
  Column(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.testTag("assistant-waiting")) {
    Row(
      horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
      verticalAlignment = Alignment.CenterVertically,
      modifier = Modifier
        .defaultMinSize(minWidth = 72.dp, minHeight = 44.dp)
        .clip(CircleShape)
        .background(MaterialTheme.colorScheme.surfaceContainer, CircleShape)
        .padding(horizontal = if (ambientStatus == null) 12.dp else 14.dp, vertical = 10.dp)
        .semantics(mergeDescendants = true) { contentDescription = waitingLabel }
    ) {
      Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        repeat(3) { index ->
          WaitingReplyDot(index, animate)
        }
      }
      if (ambientStatus != null) {
        Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
          Text(ambientStatus.emoji, style = MaterialTheme.typography.bodySmall)
          Text(
            stringResource(ambientStatus.labelResId),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
    }
  }
}

@Composable
internal fun AssistantStagesView(
  progress: AssistantRunProgress,
  answerStarted: Boolean,
  connected: Boolean,
  paused: Boolean,
  onOpenExecution: (() -> Unit)? = null,
) {
  var expanded by remember(progress.runId) { mutableStateOf(false) }
  val stages = progress.visibleStages(answerStarted)
  val status = if (paused) "suspended" else progress.terminalStatus
  Column(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.testTag("assistant-stages")) {
    if (stages.size > 3) TextButton(onClick = { expanded = !expanded }, modifier = Modifier.testTag("assistant-stages-toggle")) {
      Text(if (expanded) stringResource(R.string.assistant_stages_collapse)
        else stringResource(R.string.assistant_stages_expand, stages.size - 3))
    }
    (if (expanded) stages else stages.takeLast(3)).forEach { stage -> key(stage.id) {
      Text(stage.text, style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis,
        modifier = Modifier.testTag("assistant-stage-${stage.id}"))
    } }
    if (status != null) Text(stringResource(when (status) {
      "error" -> R.string.assistant_run_error
      "suspended" -> R.string.assistant_stages_waiting
      else -> R.string.assistant_stages_interrupted
    }), style = MaterialTheme.typography.bodySmall,
      color = if (status == "error") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.testTag("assistant-stages-status"))
    else AgentLiveStatusCapsule(progress = progress, connected = connected, onOpenExecution = onOpenExecution)
  }
}

@Composable
private fun AgentLiveStatusCapsule(
  progress: AssistantRunProgress,
  connected: Boolean,
  onOpenExecution: (() -> Unit)?,
) {
  val baseLabel = stringResource(progress.agentStatusResId)
  val statusText = if (progress.completedToolCount > 0) {
    "$baseLabel · ${stringResource(R.string.agent_live_steps_done, progress.completedToolCount)}"
  } else {
    baseLabel
  }
  val animate = connected && android.animation.ValueAnimator.areAnimatorsEnabled()
  Row(
    horizontalArrangement = Arrangement.spacedBy(8.dp),
    verticalAlignment = Alignment.CenterVertically,
    modifier = Modifier
      .testTag("assistant-waiting")
      .defaultMinSize(minHeight = 44.dp)
      .clip(CircleShape)
      .background(MaterialTheme.colorScheme.surfaceContainer, CircleShape)
      .then(if (onOpenExecution != null) Modifier.clickable(role = Role.Button, onClick = onOpenExecution) else Modifier)
      .padding(horizontal = 14.dp, vertical = 10.dp)
      .semantics(mergeDescendants = true) { contentDescription = statusText },
  ) {
    Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
      repeat(3) { index ->
        WaitingReplyDot(index, animate, dotSize = 6.dp)
      }
    }
    Text(
      statusText,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
    if (onOpenExecution != null) {
      Text(
        "›",
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
      )
    }
  }
}

@Composable
private fun WaitingReplyDot(index: Int, animate: Boolean, dotSize: Dp = 7.dp) {
  val lift = if (animate) {
    val transition = rememberInfiniteTransition(label = "waiting-dot-$index")
    transition.animateFloat(initialValue = 0f, targetValue = 1f,
      animationSpec = infiniteRepeatable(tween(600, easing = FastOutSlowInEasing),
        repeatMode = RepeatMode.Reverse, initialStartOffset = StartOffset(index * 150)),
      label = "waiting-dot-lift-$index")
  } else rememberUpdatedState(0f)
  Box(Modifier.size(dotSize).graphicsLayer {
    alpha = 0.4f + lift.value * 0.45f
    translationY = -3.dp.toPx() * lift.value
    scaleX = 0.92f + lift.value * 0.16f
    scaleY = scaleX
  }.background(MaterialTheme.colorScheme.onSurfaceVariant, CircleShape))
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
