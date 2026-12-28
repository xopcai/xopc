package ai.xopc.mobile.ui.main

import android.animation.ValueAnimator
import android.database.ContentObserver
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.SpringSpec
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.IntSize
import androidx.compose.material3.MaterialTheme
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner

/** Unified Calm-Intelligence motion timing tokens (milliseconds), aligned with HarmonyOS motionTokens. */
internal object XopcMotionTokens {
  const val MicroMs: Int = 140
  const val ExitMs: Int = 180
  const val StandardMs: Int = 220
  const val PagerMs: Int = 230
  const val EmphasisMs: Int = 280
  const val SkeletonMs: Int = 1200

  val StandardEasing: CubicBezierEasing = CubicBezierEasing(0.32f, 0.72f, 0f, 1f)

  /** Critically-damped spring matching iOS/Today chrome transitions (zero overshoot). */
  fun <T> standardSpring(): SpringSpec<T> = spring(
    dampingRatio = Spring.DampingRatioNoBouncy,
    stiffness = 246.7f,
  )

  /** Critically-damped spring for composer expand/collapse (zero overshoot/rebound against IME). */
  fun composerIntSizeSpring(): SpringSpec<IntSize> = spring(
    dampingRatio = Spring.DampingRatioNoBouncy,
    stiffness = 438.65f,
  )

  fun <T> composerSpring(): SpringSpec<T> = spring(
    dampingRatio = 0.82f,
    stiffness = 438.65f,
  )

  /** Velocity-friendly spring for floating PiP corner snapping. */
  fun <T> pipSnapSpring(): SpringSpec<T> = spring(
    dampingRatio = 0.86f,
    stiffness = 380f,
  )
}

/** Centralized haptic dispatcher using platform-safe HapticFeedbackConstants across API 26+. */
internal object XopcHaptics {
  fun click(view: View) {
    view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
  }

  fun selection(view: View) {
    val constant = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      HapticFeedbackConstants.TEXT_HANDLE_MOVE
    } else {
      HapticFeedbackConstants.CLOCK_TICK
    }
    view.performHapticFeedback(constant)
  }

  fun heavy(view: View) {
    view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
  }

  fun confirm(view: View) {
    val constant = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      HapticFeedbackConstants.CONFIRM
    } else {
      HapticFeedbackConstants.KEYBOARD_TAP
    }
    view.performHapticFeedback(constant)
  }

  fun reject(view: View) {
    val constant = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      HapticFeedbackConstants.REJECT
    } else {
      HapticFeedbackConstants.LONG_PRESS
    }
    view.performHapticFeedback(constant)
  }
}

/** Lifecycle-aware directional shimmer sweep honoring Reduce Motion with offscreen SrcAtop masking. */
internal fun Modifier.xopcShimmer(active: Boolean = true): Modifier = composed {
  val motionAllowed = rememberMotionAllowed()
  if (!active) return@composed this
  if (!motionAllowed) return@composed this.alpha(0.72f)
  val isDark = MaterialTheme.colorScheme.background.luminance() < 0.5f
  val highlight = if (isDark) Color.White.copy(alpha = 0.14f) else Color.White.copy(alpha = 0.44f)
  val transition = rememberInfiniteTransition(label = "xopc-shimmer")
  val phase by transition.animateFloat(
    initialValue = -0.6f,
    targetValue = 1.6f,
    animationSpec = infiniteRepeatable(
      animation = tween(durationMillis = (XopcMotionTokens.SkeletonMs * 1.15f).toInt(), easing = LinearEasing),
      repeatMode = RepeatMode.Restart,
    ),
    label = "xopc-shimmer-phase",
  )
  this
    .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
    .drawWithContent {
      drawContent()
      val bandWidth = (size.width * 0.48f).coerceAtLeast(80f)
      val startX = phase * (size.width + bandWidth) - bandWidth
      drawRect(
        brush = Brush.linearGradient(
          colors = listOf(Color.Transparent, highlight, Color.Transparent),
          start = Offset(startX, 0f),
          end = Offset(startX + bandWidth, size.height * 0.35f),
        ),
        blendMode = BlendMode.SrcAtop,
      )
    }
}

internal enum class XopcSheetPreset {
  Compact,
  Medium,
  Large,
  Immersive,
}

internal fun xopcMotionDuration(durationMs: Int, motionAllowed: Boolean): Int =
  if (!motionAllowed || durationMs <= 0) 0 else durationMs

internal fun xopcPagerAnimated(motionAllowed: Boolean, distance: Int = 1): Boolean =
  motionAllowed && kotlin.math.abs(distance) == 1

internal fun xopcSheetHeightFraction(preset: XopcSheetPreset): Float = when (preset) {
  XopcSheetPreset.Compact -> 0.50f
  XopcSheetPreset.Medium -> 0.72f
  XopcSheetPreset.Large -> 0.90f
  XopcSheetPreset.Immersive -> 0.94f
}

internal fun xopcSheetSkipPartiallyExpanded(preset: XopcSheetPreset): Boolean = when (preset) {
  XopcSheetPreset.Compact -> true
  XopcSheetPreset.Medium -> true
  XopcSheetPreset.Large -> true
  XopcSheetPreset.Immersive -> true
}

internal val LocalMotionAllowed = compositionLocalOf<Boolean?> { null }

/** Observes system animator duration scale and foreground lifecycle once at root. */
@Composable
internal fun observeMotionAllowed(): Boolean {
  val context = LocalContext.current
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  var resumed by remember(lifecycle) {
    mutableStateOf(lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))
  }
  DisposableEffect(lifecycle) {
    val observer = LifecycleEventObserver { _, _ ->
      resumed = lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
    }
    lifecycle.addObserver(observer)
    onDispose { lifecycle.removeObserver(observer) }
  }
  var allowed by remember(context) { mutableStateOf(ValueAnimator.areAnimatorsEnabled()) }
  DisposableEffect(context) {
    val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
      override fun onChange(selfChange: Boolean) {
        allowed = ValueAnimator.areAnimatorsEnabled()
      }
    }
    context.contentResolver.registerContentObserver(
      Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, observer)
    onDispose { context.contentResolver.unregisterContentObserver(observer) }
  }
  return allowed && resumed
}

/** Reads the root-provided motion allowance, falling back to local observation in isolated previews/tests. */
@Composable
internal fun rememberMotionAllowed(): Boolean = LocalMotionAllowed.current ?: observeMotionAllowed()

internal fun xopcScreenTransition(motionAllowed: Boolean): ContentTransform {
  val enterMs = xopcMotionDuration(XopcMotionTokens.ExitMs, motionAllowed)
  val exitMs = xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed)
  return fadeIn(tween(enterMs, easing = XopcMotionTokens.StandardEasing)) togetherWith
    fadeOut(tween(exitMs, easing = XopcMotionTokens.StandardEasing))
}

internal fun xopcTabSwitchTransition(): ContentTransform =
  EnterTransition.None togetherWith ExitTransition.None

internal fun xopcPushTransition(motionAllowed: Boolean): ContentTransform {
  val enterMs = xopcMotionDuration(XopcMotionTokens.StandardMs, motionAllowed)
  val exitMs = xopcMotionDuration(XopcMotionTokens.ExitMs, motionAllowed)
  return (slideInHorizontally(tween(enterMs, easing = XopcMotionTokens.StandardEasing)) { it / 5 } +
    fadeIn(tween(enterMs, easing = XopcMotionTokens.StandardEasing))) togetherWith
    (slideOutHorizontally(tween(exitMs, easing = XopcMotionTokens.StandardEasing)) { -it / 12 } +
      fadeOut(tween(exitMs, easing = XopcMotionTokens.StandardEasing)))
}

internal fun xopcPopTransition(motionAllowed: Boolean): ContentTransform {
  val enterMs = xopcMotionDuration(XopcMotionTokens.StandardMs, motionAllowed)
  val exitMs = xopcMotionDuration(XopcMotionTokens.ExitMs, motionAllowed)
  return (slideInHorizontally(tween(enterMs, easing = XopcMotionTokens.StandardEasing)) { -it / 12 } +
    fadeIn(tween(enterMs, easing = XopcMotionTokens.StandardEasing))) togetherWith
    (slideOutHorizontally(tween(exitMs, easing = XopcMotionTokens.StandardEasing)) { it / 5 } +
      fadeOut(tween(exitMs, easing = XopcMotionTokens.StandardEasing)))
}

internal fun xopcExpandPanelEnter(motionAllowed: Boolean, expandFrom: Alignment.Vertical = Alignment.Bottom): EnterTransition {
  val ms = xopcMotionDuration(XopcMotionTokens.StandardMs, motionAllowed)
  return expandVertically(animationSpec = tween(ms, easing = XopcMotionTokens.StandardEasing), expandFrom = expandFrom) +
    fadeIn(animationSpec = tween(ms))
}

internal fun xopcExpandPanelExit(motionAllowed: Boolean, shrinkTowards: Alignment.Vertical = Alignment.Bottom): ExitTransition {
  val ms = xopcMotionDuration(XopcMotionTokens.ExitMs, motionAllowed)
  return shrinkVertically(animationSpec = tween(ms, easing = XopcMotionTokens.StandardEasing), shrinkTowards = shrinkTowards) +
    fadeOut(animationSpec = tween(ms))
}
