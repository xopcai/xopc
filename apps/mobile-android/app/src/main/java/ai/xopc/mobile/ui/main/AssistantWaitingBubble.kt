package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import android.graphics.Bitmap
import android.os.SystemClock
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.StartOffset
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.keyframes
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.basicMarquee
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first

private const val LIVE_STATUS_MIN_DWELL_MS = 950L
private const val LIVE_STATUS_CAROUSEL_MS = 3800L
private const val LIVE_STATUS_ENTER_MS = 360
private const val LIVE_STATUS_EXIT_MS = 240
private val LIVE_STATUS_SOFT_EASING = CubicBezierEasing(0.25f, 0.1f, 0.25f, 1.0f)

/**
 * Web-Ada-aligned calm breathing thought bubble shown while Ada is working
 * (no thinking text, no tool execution steps, no expandable drawer).
 */
@Composable
internal fun AdaThinkingBubble(
  connected: Boolean,
  modifier: Modifier = Modifier,
) {
  val motionAllowed = rememberMotionAllowed()
  val animate = connected && motionAllowed
  val chatColors = LocalChatColors.current
  val bubbleFill = chatColors.assistant
  val dotColor = chatColors.tertiary
  val thinkingDescription = stringResource(R.string.agent_live_thinking)

  val bodyScale: Float
  val tailLargeScale: Float
  val tailLargeAlpha: Float
  val tailSmallScale: Float
  val tailSmallAlpha: Float
  val dotPhases: List<Float>

  if (animate) {
    val transition = rememberInfiniteTransition(label = "ada-thinking-bubble")
    bodyScale = transition.animateFloat(
      initialValue = 1f,
      targetValue = 1.035f,
      animationSpec = infiniteRepeatable(
        animation = tween(durationMillis = 950, easing = FastOutSlowInEasing),
        repeatMode = RepeatMode.Reverse,
      ),
      label = "ada-body-scale",
    ).value
    val tailLgProgress = transition.animateFloat(
      initialValue = 0f,
      targetValue = 1f,
      animationSpec = infiniteRepeatable(
        animation = tween(durationMillis = 450, easing = FastOutSlowInEasing),
        repeatMode = RepeatMode.Reverse,
      ),
      label = "ada-tail-lg",
    ).value
    tailLargeScale = 0.92f + 0.16f * tailLgProgress
    tailLargeAlpha = 0.85f + 0.15f * tailLgProgress

    val tailSmProgress = transition.animateFloat(
      initialValue = 0f,
      targetValue = 1f,
      animationSpec = infiniteRepeatable(
        animation = tween(durationMillis = 350, easing = FastOutSlowInEasing),
        repeatMode = RepeatMode.Reverse,
      ),
      label = "ada-tail-sm",
    ).value
    tailSmallScale = 0.86f + 0.28f * tailSmProgress
    tailSmallAlpha = 0.72f + 0.28f * tailSmProgress

    dotPhases = List(3) { index ->
      transition.animateFloat(
        initialValue = 0f,
        targetValue = 0f,
        animationSpec = infiniteRepeatable(
          animation = keyframes {
            durationMillis = 1200
            0f at 0 using FastOutSlowInEasing
            1f at 360 using FastOutSlowInEasing
            0f at 720 using LinearEasing
            0f at 1200
          },
          repeatMode = RepeatMode.Restart,
          initialStartOffset = StartOffset(index * 150),
        ),
        label = "ada-dot-$index",
      ).value
    }
  } else {
    bodyScale = 1f
    tailLargeScale = 1f
    tailLargeAlpha = 0.95f
    tailSmallScale = 1f
    tailSmallAlpha = 0.9f
    dotPhases = listOf(0f, 0f, 0f)
  }

  Box(
    modifier = modifier
      .fillMaxWidth()
      .padding(start = 14.dp, top = 6.dp, bottom = 12.dp)
      .semantics(mergeDescendants = true) { contentDescription = thinkingDescription }
      .testTag("assistant-waiting"),
    contentAlignment = Alignment.CenterStart,
  ) {
    Box(
      modifier = Modifier.graphicsLayer {
        scaleX = bodyScale
        scaleY = bodyScale
        transformOrigin = TransformOrigin(0f, 1f)
      },
      contentAlignment = Alignment.BottomStart,
    ) {
      Box(
        modifier = Modifier
          .offset(x = (-10).dp, y = 9.dp)
          .size(7.dp)
          .graphicsLayer {
            scaleX = tailSmallScale
            scaleY = tailSmallScale
            alpha = tailSmallAlpha
          }
          .background(bubbleFill, CircleShape),
      )
      Box(
        modifier = Modifier
          .offset(x = (-3).dp, y = 4.dp)
          .size(13.dp)
          .graphicsLayer {
            scaleX = tailLargeScale
            scaleY = tailLargeScale
            alpha = tailLargeAlpha
          }
          .background(bubbleFill, CircleShape),
      )
      Box(
        modifier = Modifier
          .width(78.dp)
          .height(46.dp)
          .background(bubbleFill, RoundedCornerShape(999.dp)),
        contentAlignment = Alignment.Center,
      ) {
        Row(
          horizontalArrangement = Arrangement.spacedBy(6.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          dotPhases.forEach { phase ->
            val dotScale = if (animate) 0.96f + 0.10f * phase else 1f
            val dotAlpha = if (animate) 0.45f + 0.43f * phase else 0.65f
            val dotLiftDp = if (animate) (-2.2f * phase).dp else 0.dp
            Box(
              modifier = Modifier
                .offset(y = dotLiftDp)
                .size(9.5.dp)
                .graphicsLayer {
                  scaleX = dotScale
                  scaleY = dotScale
                  alpha = dotAlpha
                }
                .background(dotColor, CircleShape),
            )
          }
        }
      }
    }
  }
}

@Composable
internal fun LiveExecutionStatusBar(
  isAssistantChat: Boolean,
  progress: AssistantRunProgress,
  connected: Boolean,
  paused: Boolean,
  assistantAvatar: Bitmap?,
  assistantAppearance: String,
  assistantAvatarLoading: Boolean = false,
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

  val placeholderText = stringResource(R.string.agent_live_thinking)

  val candidateLines = when (terminalStatus) {
    "error" -> listOf(stringResource(R.string.assistant_run_error))
    "suspended" -> listOf(stringResource(R.string.assistant_stages_waiting))
    "cancelled" -> listOf(stringResource(R.string.assistant_stages_interrupted))
    else -> progress.liveDisplayLines(isAssistant = isAssistantChat, placeholderText = placeholderText)
  }
  val targetPrimary = candidateLines.firstOrNull().orEmpty().ifBlank { placeholderText.trimEnd('…', '.') }

  var displayedText by remember { mutableStateOf(targetPrimary) }
  var lastNonNullRunId by remember { mutableStateOf(progress.runId) }
  var lastSwitchMs by remember { mutableLongStateOf(0L) }
  var hasShownServerStatus by remember { mutableStateOf(progress.liveStatus != null) }
  var detailsExpanded by remember { mutableStateOf(false) }
  val drawerRows = remember(progress.timeline, isAssistantChat) {
    progress.executionDrawerRows(isAssistant = isAssistantChat)
  }
  val canExpandDetails = drawerRows.isNotEmpty()

  LaunchedEffect(progress.runId, canExpandDetails) {
    if (!canExpandDetails) {
      detailsExpanded = false
    }
    val nextRunId = progress.runId ?: return@LaunchedEffect
    val previousRunId = lastNonNullRunId
    if (previousRunId != null && previousRunId != nextRunId) {
      hasShownServerStatus = progress.liveStatus != null
      lastSwitchMs = 0L
      detailsExpanded = false
    }
    lastNonNullRunId = nextRunId
  }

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
      val elapsed = System.currentTimeMillis() - lastSwitchMs
      if (lastSwitchMs > 0L && elapsed < LIVE_STATUS_MIN_DWELL_MS) {
        delay(LIVE_STATUS_MIN_DWELL_MS - elapsed)
      }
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

  val shimmerFraction: Float? = if (animate) {
    val transition = rememberInfiniteTransition(label = "live-status-shimmer")
    val fraction by transition.animateFloat(
      initialValue = -0.6f,
      targetValue = 1.6f,
      animationSpec = infiniteRepeatable(
        animation = tween(durationMillis = 2400, easing = LinearEasing),
        repeatMode = RepeatMode.Restart,
      ),
      label = "live-status-shimmer-x",
    )
    fraction
  } else {
    null
  }

  val chevronRotation by animateFloatAsState(
    targetValue = if (detailsExpanded) 180f else 0f,
    animationSpec = if (motionAllowed) XopcMotionTokens.composerSpring() else snap(),
    label = "live-status-chevron",
  )
  val statusInteraction = remember { MutableInteractionSource() }
  val statusPressed by statusInteraction.collectIsPressedAsState()
  val statusHovered by statusInteraction.collectIsHoveredAsState()
  val statusHighlightColor by animateColorAsState(
    targetValue = when {
      !canExpandDetails -> Color.Transparent
      statusPressed -> MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)
      statusHovered -> MaterialTheme.colorScheme.onSurface.copy(alpha = 0.04f)
      else -> Color.Transparent
    },
    animationSpec = tween(xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed)),
    label = "live-status-highlight",
  )

  Column(
    modifier = modifier
      .fillMaxWidth()
      .padding(vertical = 4.dp)
      .testTag(if (isAssistantChat) "assistant-waiting" else "assistant-stages"),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    Row(
      horizontalArrangement = Arrangement.spacedBy(10.dp),
      verticalAlignment = Alignment.CenterVertically,
      modifier = Modifier
        .fillMaxWidth()
        .heightIn(min = 26.dp)
        .clip(CircleShape)
        .background(statusHighlightColor)
        .then(
          if (canExpandDetails) {
            Modifier.clickable(
              interactionSource = statusInteraction,
              indication = null,
            ) {
              detailsExpanded = !detailsExpanded
            }
          } else {
            Modifier
          },
        )
        .padding(start = 4.dp, end = 8.dp, top = 2.dp, bottom = 2.dp)
        .semantics(mergeDescendants = true) { contentDescription = displayedText },
    ) {
      if (isAssistantChat) {
        AssistantAvatar(
          avatar = assistantAvatar,
          appearance = assistantAppearance,
          extent = 22.dp,
          active = connected,
          working = isActivelyRunning,
          loading = assistantAvatarLoading,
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

      Box(
        contentAlignment = Alignment.CenterStart,
        modifier = Modifier.weight(1f).heightIn(min = 22.dp).clipToBounds(),
      ) {
        AnimatedContent(
          targetState = displayedText,
          contentAlignment = Alignment.CenterStart,
          transitionSpec = {
            val transform = if (motionAllowed) {
              (slideInVertically(animationSpec = tween(LIVE_STATUS_ENTER_MS, easing = LIVE_STATUS_SOFT_EASING)) { it / 4 } +
                fadeIn(tween(LIVE_STATUS_ENTER_MS - 20, delayMillis = 40, easing = LIVE_STATUS_SOFT_EASING))) togetherWith
                (slideOutVertically(animationSpec = tween(LIVE_STATUS_EXIT_MS, easing = LIVE_STATUS_SOFT_EASING)) { -it / 4 } +
                  fadeOut(tween(LIVE_STATUS_EXIT_MS - 20, easing = LIVE_STATUS_SOFT_EASING)))
            } else {
              fadeIn(tween(0)) togetherWith fadeOut(tween(0))
            }
            transform.using(SizeTransform(clip = false) { _, _ -> snap() })
          },
          label = "live-execution-ticker",
        ) { line ->
          LiveStatusShimmerMarqueeText(
            text = line,
            shimmerFraction = shimmerFraction,
            marqueeActive = animate,
            baseColor = baseColor,
            highlightColor = highlightColor,
          )
        }
      }
      if (canExpandDetails) {
        Icon(
          painter = painterResource(R.drawable.action_chevron_down),
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f),
          modifier = Modifier.size(16.dp).rotate(chevronRotation),
        )
      }
    }

    AnimatedVisibility(
      visible = detailsExpanded && canExpandDetails,
      enter = xopcExpandPanelEnter(motionAllowed, Alignment.Top),
      exit = xopcExpandPanelExit(motionAllowed, Alignment.Top),
      label = "live-execution-details",
    ) {
      val statusColors = LocalStatusColors.current
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .clip(themedCorners(12))
          .background(MaterialTheme.colorScheme.surfaceContainerLow)
          .padding(horizontal = 12.dp, vertical = 8.dp)
          .testTag("assistant-live-details"),
        verticalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        drawerRows.forEach { step ->
          val isRunning = step.status == "running"
          val isFailed = step.status == "error"
          val isMilestone = step.kind == "milestone"
          val indicatorColor = when {
            isFailed -> MaterialTheme.colorScheme.error
            isRunning -> MaterialTheme.colorScheme.primary
            isMilestone -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f)
            else -> statusColors.success
          }
          val headline = if (!step.target.isNullOrBlank()) "${step.title} · ${step.target}" else step.title
          Row(
            horizontalArrangement = Arrangement.spacedBy(7.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
          ) {
            if (isMilestone) {
              Box(Modifier.size(6.dp).border(1.4.dp, indicatorColor, CircleShape))
            } else {
              Box(Modifier.size(6.dp).background(indicatorColor, CircleShape))
            }
            Text(
              text = headline,
              style = MaterialTheme.typography.bodySmall,
              color = if (isRunning) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f),
            )
            if (step.count > 1) {
              Text(
                text = "×${step.count}",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier
                  .clip(CircleShape)
                  .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                  .padding(horizontal = 6.dp, vertical = 1.dp),
              )
            }
            if (!step.meta.isNullOrBlank()) {
              Text(
                text = step.meta,
                style = MaterialTheme.typography.labelSmall,
                color = if (isFailed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.78f),
                maxLines = 1,
              )
            }
          }
        }
      }
    }
  }
}

@Composable
private fun LiveStatusShimmerMarqueeText(
  text: String,
  shimmerFraction: Float?,
  marqueeActive: Boolean,
  baseColor: Color,
  highlightColor: Color,
) {
  var widthPx by remember { mutableStateOf(240f) }
  val shimmerBrush: Brush? = if (shimmerFraction != null) {
    val span = maxOf(widthPx, 120f)
    val band = maxOf(span * 0.42f, 96f)
    val center = shimmerFraction * span
    Brush.linearGradient(
      colors = listOf(
        baseColor,
        highlightColor.copy(alpha = 0.68f),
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
          Modifier.basicMarquee(iterations = Int.MAX_VALUE, initialDelayMillis = 1400)
        } else {
          Modifier
        },
      ),
  )
}

internal data class PacedAssistantText(val text: String, val streaming: Boolean)

/** Pace live conversation-surface deltas and confirmed answer reveals smoothly at grapheme boundaries. */
@Composable
internal fun rememberPacedAssistantText(
  messageId: String,
  text: String,
  streaming: Boolean,
  reveal: Boolean,
  conversationSurface: Boolean,
): PacedAssistantText {
  val motionAllowed = rememberMotionAllowed()
  val pacer = remember(messageId) { AdaptiveStreamPacer() }
  var displayed by remember(messageId) {
    val liveConversation = streaming && conversationSurface
    val opening = if (motionAllowed) {
      AdaptiveStreamPacer.initialDisplayLength(text, isLiveConversation = liveConversation, revealAnswer = reveal)
    } else text.length
    pacer.reset(text.length)
    mutableStateOf(if (opening >= text.length) text else text.substring(0, opening))
  }
  var engaged by remember(messageId) {
    mutableStateOf(motionAllowed && ((streaming && conversationSurface) || reveal))
  }
  val latestText by rememberUpdatedState(text)
  val latestStreaming by rememberUpdatedState(streaming)
  val latestReveal by rememberUpdatedState(reveal)
  val latestConversationSurface by rememberUpdatedState(conversationSurface)

  LaunchedEffect(messageId, motionAllowed) {
    if (!motionAllowed) {
      pacer.reset(latestText.length)
      displayed = latestText
      engaged = false
      return@LaunchedEffect
    }
    while (true) {
      val target = latestText
      val live = latestStreaming && latestConversationSurface
      if (live || latestReveal) engaged = true

      if (!engaged) {
        if (displayed != target) {
          pacer.reset(target.length)
          displayed = target
        }
      } else if (!target.startsWith(displayed)) {
        pacer.reset(target.length)
        displayed = target
      } else if (displayed.length < target.length) {
        pacer.observe(target.length, SystemClock.uptimeMillis())
        delay(AdaptiveStreamPacer.commitIntervalMs(target))
        val updated = latestText
        if (!updated.startsWith(displayed)) {
          pacer.reset(updated.length)
          displayed = updated
        } else {
          pacer.observe(updated.length, SystemClock.uptimeMillis())
          val ended = !(latestStreaming && latestConversationSurface)
          val next = pacer.nextLength(displayed.length, updated, SystemClock.uptimeMillis(), streamEnded = ended)
          if (next != displayed.length) {
            displayed = if (next >= updated.length) updated else updated.substring(0, next)
          }
        }
        continue
      } else if (!live && !latestReveal) {
        engaged = false
      }

      val snapshotLen = target.length
      val snapshotStreaming = latestStreaming
      val snapshotReveal = latestReveal
      snapshotFlow {
        Triple(latestText.length, latestStreaming, latestReveal)
      }.first { (len, nextStream, nextReveal) ->
        len != snapshotLen || nextStream != snapshotStreaming || nextReveal != snapshotReveal || !latestText.startsWith(displayed)
      }
      pacer.observe(latestText.length, SystemClock.uptimeMillis())
    }
  }

  val activeText = if (!motionAllowed || !text.startsWith(displayed)) text else displayed
  val catchingUp = motionAllowed && activeText.length < text.length
  return PacedAssistantText(
    text = activeText,
    streaming = (streaming && conversationSurface) || catchingUp || (reveal && activeText.length < text.length),
  )
}

/** Reveal only newly confirmed answers; transport drafts never reach the Markdown surface. */
@Composable
internal fun rememberAnswerText(text: String, reveal: Boolean): String =
  rememberPacedAssistantText(
    messageId = "reveal",
    text = text,
    streaming = false,
    reveal = reveal,
    conversationSurface = false,
  ).text
