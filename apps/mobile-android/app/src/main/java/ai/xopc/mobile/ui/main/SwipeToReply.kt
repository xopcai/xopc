package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.MessageReplyTo
import ai.xopc.mobile.theme.LocalChatColors
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.min
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

internal enum class SwipeToReplyGestureLock {
  Pending,
  LockedLeft,
  Rejected,
}

internal data class SwipeToReplyArmStep(
  val armed: Boolean,
  val triggerHaptic: Boolean,
)

/**
 * Pure gesture physics and quote-eligibility helpers for swipe-left-to-quote.
 * Kept free of Android/Compose runtime state for fast JVM unit tests.
 */
internal object SwipeToReplyPhysics {
  const val SLOP_DP: Float = 10f
  const val DIRECTION_RATIO: Float = 1.25f
  const val EDGE_EXCLUSION_DP: Float = 24f
  const val THRESHOLD_DP: Float = 56f
  const val REENTER_DP: Float = 44f
  const val MAX_OFFSET_DP: Float = 74f
  const val PRE_THRESHOLD_DAMPING: Float = 0.85f
  const val POST_THRESHOLD_DAMPING: Float = 0.22f
  const val BADGE_MIN_SCALE: Float = 0.55f
  const val BADGE_MAX_SCALE: Float = 1.0f
  const val BADGE_POP_SCALE: Float = 1.16f
  const val REBOUND_DAMPING_RATIO: Float = 0.94f
  const val REBOUND_STIFFNESS: Float = 720f
  const val PREVIEW_MAX_CHARS: Int = 140

  val SLOP: Dp = SLOP_DP.dp
  val EDGE_EXCLUSION: Dp = EDGE_EXCLUSION_DP.dp
  val THRESHOLD: Dp = THRESHOLD_DP.dp
  val REENTER: Dp = REENTER_DP.dp
  val MAX_OFFSET: Dp = MAX_OFFSET_DP.dp

  /**
   * Computes visual horizontal bubble translation (<= 0f) for a raw leftward drag delta.
   * Pre-threshold: `offset = -absDx * 0.85f`.
   * Post-threshold rubber-band: `offset = -min(maxOffsetPx, thresholdVisual + (absDx - thresholdPx) * 0.22f)`.
   */
  fun computeVisualOffsetPx(rawDxPx: Float, thresholdPx: Float, maxOffsetPx: Float): Float {
    if (rawDxPx >= 0f || thresholdPx <= 0f || maxOffsetPx <= 0f) return 0f
    val absDx = -rawDxPx
    val thresholdVisual = thresholdPx * PRE_THRESHOLD_DAMPING
    val visualMagnitude = if (absDx <= thresholdPx) {
      absDx * PRE_THRESHOLD_DAMPING
    } else {
      min(maxOffsetPx, thresholdVisual + (absDx - thresholdPx) * POST_THRESHOLD_DAMPING)
    }
    return -min(maxOffsetPx, visualMagnitude)
  }

  /**
   * Hysteresis state transition:
   * - Cross `>= thresholdPx` enters `armed` and triggers haptic once.
   * - Only drops back to `idle` if pulled back `< reenterPx`.
   */
  fun evaluateArmedState(
    currentlyArmed: Boolean,
    absDxPx: Float,
    thresholdPx: Float,
    reenterPx: Float,
  ): SwipeToReplyArmStep {
    if (!currentlyArmed && absDxPx >= thresholdPx) {
      return SwipeToReplyArmStep(armed = true, triggerHaptic = true)
    }
    if (currentlyArmed && absDxPx < reenterPx) {
      return SwipeToReplyArmStep(armed = false, triggerHaptic = false)
    }
    return SwipeToReplyArmStep(armed = currentlyArmed, triggerHaptic = false)
  }

  /** Rejects touches starting within the right-edge Predictive Back exclusion zone. */
  fun isInRightEdgeExclusion(downWindowX: Float, windowWidthPx: Float, edgeExclusionPx: Float): Boolean =
    windowWidthPx > 0f && downWindowX >= (windowWidthPx - edgeExclusionPx)

  /** Locks horizontally only when leftward drag exceeds touch slop and dominates vertical motion. */
  fun evaluateGestureLock(
    totalDx: Float,
    totalDy: Float,
    slopPx: Float,
    directionRatio: Float = DIRECTION_RATIO,
  ): SwipeToReplyGestureLock {
    if (hypot(totalDx.toDouble(), totalDy.toDouble()) < slopPx.toDouble()) {
      return SwipeToReplyGestureLock.Pending
    }
    return if (totalDx < 0f && abs(totalDx) > abs(totalDy) * directionRatio) {
      SwipeToReplyGestureLock.LockedLeft
    } else {
      SwipeToReplyGestureLock.Rejected
    }
  }

  fun badgeProgress(absVisualOffsetPx: Float, thresholdVisualOffsetPx: Float): Float {
    if (thresholdVisualOffsetPx <= 0f) return 0f
    return (absVisualOffsetPx / thresholdVisualOffsetPx).coerceIn(0f, 1f)
  }

  fun badgeScale(progress: Float): Float {
    val clamped = progress.coerceIn(0f, 1f)
    return BADGE_MIN_SCALE + (BADGE_MAX_SCALE - BADGE_MIN_SCALE) * clamped
  }

  fun badgeAlpha(progress: Float): Float = progress.coerceIn(0f, 1f)

  /**
   * Keeps the reply badge centered on normal bubbles, and anchored near the user's finger
   * vertically on tall bubbles (e.g. long AI replies) so it stays visible in the viewport.
   */
  fun computeBadgeTranslationYPx(
    rowHeightPx: Float,
    touchYPx: Float?,
    tallRowThresholdPx: Float,
    edgePaddingPx: Float,
  ): Float {
    if (touchYPx == null || rowHeightPx <= tallRowThresholdPx || rowHeightPx <= 0f) return 0f
    val minY = min(edgePaddingPx, rowHeightPx / 2f)
    val maxY = (rowHeightPx - minY).coerceAtLeast(minY)
    val clampedY = touchYPx.coerceIn(minY, maxY)
    return clampedY - rowHeightPx / 2f
  }
}

internal fun isMessageQuotable(
  message: ConversationMessage,
  isStreaming: Boolean,
  isFailed: Boolean,
): Boolean {
  if (message.role != "user" && message.role != "assistant") return false
  if (isStreaming || isFailed) return false
  if (message.role == "assistant" && !message.answerConfirmed) return false
  val hasTranscriptId = !message.transcriptEntryId.isNullOrBlank()
  val hasUserClientId = message.role == "user" && !message.clientMessageId.isNullOrBlank()
  return hasTranscriptId || hasUserClientId
}

internal fun summarizeConversationMedia(media: List<ConversationMedia>): String? {
  if (media.isEmpty()) return null
  var images = 0
  var audios = 0
  var videos = 0
  val files = mutableListOf<String>()
  for (item in media) {
    val type = item.type.lowercase()
    val mime = item.mimeType.lowercase()
    when {
      type == "image" || mime.startsWith("image/") -> images++
      type == "audio" || type == "voice" || mime.startsWith("audio/") -> audios++
      type == "video" || mime.startsWith("video/") -> videos++
      else -> files += item.name.trim().ifEmpty { "File" }
    }
  }
  val labels = mutableListOf<String>()
  if (images > 0) labels += if (images == 1) "[Image]" else "[$images Images]"
  if (audios > 0) labels += if (audios == 1) "[Audio]" else "[$audios Audio]"
  if (videos > 0) labels += if (videos == 1) "[Video]" else "[$videos Videos]"
  if (files.size == 1) labels += "[File: ${files.first()}]"
  else if (files.size > 1) labels += "[${files.size} Files]"
  return labels.takeIf { it.isNotEmpty() }?.joinToString(" ")
}

internal fun truncateReplyPreview(text: String, maxChars: Int = SwipeToReplyPhysics.PREVIEW_MAX_CHARS): String {
  val collapsed = text.replace(Regex("\\s+"), " ").trim()
  if (collapsed.length <= maxChars) return collapsed
  return collapsed.take((maxChars - 1).coerceAtLeast(1)).trimEnd() + "…"
}

internal fun buildMessageReplyTo(
  message: ConversationMessage,
  assistantAuthorName: String? = null,
): MessageReplyTo {
  val mediaSummary = summarizeConversationMedia(message.media)
  val plainText = plainMessageMarkdown(message.text).trim()
  val preview = truncateReplyPreview(plainText.ifEmpty { mediaSummary.orEmpty() })
  return MessageReplyTo(
    messageId = message.transcriptEntryId?.trim().orEmpty(),
    role = if (message.role == "user") "user" else "assistant",
    authorName = if (message.role == "assistant") assistantAuthorName?.trim()?.takeIf(String::isNotEmpty) else null,
    preview = preview,
    mediaSummary = mediaSummary,
    unavailable = false,
    clientMessageId = if (message.role == "user") message.clientMessageId?.trim()?.takeIf(String::isNotEmpty) else null,
  )
}

private fun triggerReplyThresholdHaptic(view: View, haptics: HapticFeedback) {
  val vibrated = runCatching {
    val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      view.context.getSystemService(VibratorManager::class.java)?.defaultVibrator
    } else {
      view.context.getSystemService(Vibrator::class.java)
    }
    if (vibrator != null && vibrator.hasVibrator()) {
      val effect = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        VibrationEffect.createPredefined(VibrationEffect.EFFECT_TICK)
      } else {
        VibrationEffect.createOneShot(12L, VibrationEffect.DEFAULT_AMPLITUDE)
      }
      vibrator.vibrate(effect)
      true
    } else {
      false
    }
  }.getOrDefault(false)
  if (vibrated) return
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
    if (!view.performHapticFeedback(HapticFeedbackConstants.CONFIRM, HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING)) {
      haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
    }
  } else {
    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
  }
}

/**
 * GPU-composited swipe-left-to-quote container for a chat message row.
 * Observes [PointerEventPass.Main] for unconsumed gestures so nested horizontal scrollers
 * and Material3 Sliders retain priority, while cleanly cancelling vertical LazyColumn scroll
 * and long-press once locked leftward.
 */
@Composable
internal fun SwipeToReplyRow(
  messageId: String,
  enabled: Boolean,
  onReply: () -> Unit,
  modifier: Modifier = Modifier,
  content: @Composable () -> Unit,
) {
  val density = LocalDensity.current
  val view = LocalView.current
  val haptics = LocalHapticFeedback.current
  val motionAllowed = rememberMotionAllowed()
  val scope = rememberCoroutineScope()

  val currentOnReply by rememberUpdatedState(onReply)
  val currentMotionAllowed by rememberUpdatedState(motionAllowed)

  val offsetX = remember(messageId) { Animatable(0f) }
  val badgePopScale = remember(messageId) { Animatable(1f) }
  var isArmed by remember(messageId) { mutableStateOf(false) }
  var rowCoordinates by remember(messageId) { mutableStateOf<LayoutCoordinates?>(null) }
  var badgeTouchY by remember(messageId) { mutableStateOf<Float?>(null) }

  val slopPx = with(density) { SwipeToReplyPhysics.SLOP.toPx() }
  val edgeExclusionPx = with(density) { SwipeToReplyPhysics.EDGE_EXCLUSION.toPx() }
  val thresholdPx = with(density) { SwipeToReplyPhysics.THRESHOLD.toPx() }
  val reenterPx = with(density) { SwipeToReplyPhysics.REENTER.toPx() }
  val maxOffsetPx = with(density) { SwipeToReplyPhysics.MAX_OFFSET.toPx() }
  val thresholdVisualPx = thresholdPx * SwipeToReplyPhysics.PRE_THRESHOLD_DAMPING
  val badgeRevealShiftPx = with(density) { 12.dp.toPx() }
  val tallRowThresholdPx = with(density) { 120.dp.toPx() }
  val badgeEdgePaddingPx = with(density) { 28.dp.toPx() }

  LaunchedEffect(enabled) {
    if (!enabled) {
      isArmed = false
      badgeTouchY = null
      offsetX.snapTo(0f)
      badgePopScale.snapTo(1f)
    }
  }

  val scheme = MaterialTheme.colorScheme
  val chatColors = LocalChatColors.current

  Box(
    modifier = modifier
      .fillMaxWidth()
      .onGloballyPositioned { rowCoordinates = it }
      .pointerInput(enabled, messageId, slopPx, edgeExclusionPx, thresholdPx, reenterPx, maxOffsetPx) {
        if (!enabled) return@pointerInput
        val effectiveSlopPx = maxOf(slopPx, viewConfiguration.touchSlop)
        awaitEachGesture {
          // Do not bail on down.isConsumed: child combinedClickable / clickable on the bubble
          // always consumes ACTION_DOWN on Main before the parent receives it.
          val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Main)
          val coords = rowCoordinates
          val windowWidth = view.width.toFloat()
          if (coords != null && coords.isAttached && windowWidth > 0f) {
            val downWindowX = coords.positionInWindow().x + down.position.x
            if (SwipeToReplyPhysics.isInRightEdgeExclusion(downWindowX, windowWidth, edgeExclusionPx)) {
              return@awaitEachGesture
            }
          }

          var lock = SwipeToReplyGestureLock.Pending
          var lockOriginDx = 0f
          var armed = false
          var cancelled = false

          try {
            while (true) {
              val event = awaitPointerEvent(PointerEventPass.Main)
              if (event.changes.size > 1) {
                cancelled = true
                break
              }
              val change = event.changes.firstOrNull { it.id == down.id }
              if (change == null) {
                cancelled = true
                break
              }
              if (!change.pressed) {
                if (lock == SwipeToReplyGestureLock.LockedLeft) {
                  change.consume()
                }
                break
              }
              if (change.isConsumed) {
                cancelled = true
                break
              }

              val totalDx = change.position.x - down.position.x
              val totalDy = change.position.y - down.position.y

              if (lock == SwipeToReplyGestureLock.Pending) {
                lock = SwipeToReplyPhysics.evaluateGestureLock(totalDx, totalDy, effectiveSlopPx)
                if (lock == SwipeToReplyGestureLock.Rejected) {
                  return@awaitEachGesture
                }
                if (lock == SwipeToReplyGestureLock.LockedLeft) {
                  lockOriginDx = totalDx.coerceIn(-effectiveSlopPx, 0f)
                  badgeTouchY = down.position.y
                }
              }

              if (lock == SwipeToReplyGestureLock.LockedLeft) {
                change.consume()
                val rawDx = (totalDx - lockOriginDx).coerceAtMost(0f)
                val absDx = -rawDx
                val visualOffset = SwipeToReplyPhysics.computeVisualOffsetPx(rawDx, thresholdPx, maxOffsetPx)
                scope.launch(start = CoroutineStart.UNDISPATCHED) {
                  offsetX.snapTo(visualOffset)
                }

                val step = SwipeToReplyPhysics.evaluateArmedState(armed, absDx, thresholdPx, reenterPx)
                if (step.armed != armed) {
                  armed = step.armed
                  isArmed = armed
                }
                if (step.triggerHaptic) {
                  triggerReplyThresholdHaptic(view, haptics)
                  scope.launch {
                    if (currentMotionAllowed) {
                      badgePopScale.snapTo(1f)
                      badgePopScale.animateTo(SwipeToReplyPhysics.BADGE_POP_SCALE, tween(70))
                      badgePopScale.animateTo(1f, spring(dampingRatio = 0.80f, stiffness = 750f))
                    } else {
                      badgePopScale.snapTo(1f)
                    }
                  }
                }
              }
            }
          } catch (error: CancellationException) {
            cancelled = true
            throw error
          } finally {
            if (lock == SwipeToReplyGestureLock.LockedLeft) {
              val shouldFire = armed && !cancelled
              isArmed = false
              scope.launch {
                if (currentMotionAllowed) {
                  offsetX.animateTo(
                    targetValue = 0f,
                    animationSpec = spring(
                      dampingRatio = SwipeToReplyPhysics.REBOUND_DAMPING_RATIO,
                      stiffness = SwipeToReplyPhysics.REBOUND_STIFFNESS,
                    ),
                  )
                } else {
                  offsetX.snapTo(0f)
                }
              }
              if (shouldFire) {
                currentOnReply()
              }
            }
          }
        }
      },
  ) {
    // Right-side floating circular reply indicator revealed on leftward drag.
    Box(
      modifier = Modifier
        .align(Alignment.CenterEnd)
        .padding(end = 6.dp)
        .graphicsLayer {
          val absVisual = (-offsetX.value).coerceAtLeast(0f)
          val progress = SwipeToReplyPhysics.badgeProgress(absVisual, thresholdVisualPx)
          alpha = SwipeToReplyPhysics.badgeAlpha(progress)
          val scale = SwipeToReplyPhysics.badgeScale(progress) * badgePopScale.value
          scaleX = scale
          scaleY = scale
          translationX = (1f - progress) * badgeRevealShiftPx
          translationY = SwipeToReplyPhysics.computeBadgeTranslationYPx(
            rowHeightPx = rowCoordinates?.size?.height?.toFloat() ?: 0f,
            touchYPx = badgeTouchY,
            tallRowThresholdPx = tallRowThresholdPx,
            edgePaddingPx = badgeEdgePaddingPx,
          )
        }
        .size(32.dp)
        .background(
          color = if (isArmed) scheme.primaryContainer else scheme.surfaceContainerHigh,
          shape = CircleShape,
        )
        .testTag("swipe-reply-badge-$messageId"),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        painter = painterResource(R.drawable.message_reply),
        contentDescription = null,
        tint = if (isArmed) chatColors.action else scheme.onSurfaceVariant,
        modifier = Modifier.size(18.dp),
      )
    }

    // Translating message bubble layer (zero recompositions during drag).
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .graphicsLayer { translationX = offsetX.value },
    ) {
      content()
    }
  }
}
