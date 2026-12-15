package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.tan
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * Five-stage interaction state machine for long-press + swipe-up unread badge clearing.
 */
internal enum class UnreadSwipeClearPhase {
  Idle,
  Pressing,
  Armed,
  Stretching,
  ThresholdReached,
  Rebounding,
  Burst,
}

/** Pure 2D point value type (no Android/Compose runtime dependencies for fast JVM unit tests). */
internal data class Vec2f(val x: Float, val y: Float)

/** Quadratic Bezier liquid tether geometry between anchor circle O1 and bubble circle O2. */
internal data class TetherGeometry(
  val anchorCenter: Vec2f,
  val anchorRadius: Float,
  val bubbleCenter: Vec2f,
  val bubbleRadius: Float,
  val pointA: Vec2f,
  val pointB: Vec2f,
  val pointC: Vec2f,
  val pointD: Vec2f,
  val controlPoint: Vec2f,
)

/** Deterministic specification for one burst micro-droplet. */
internal data class BurstDropletSpec(
  val angleRad: Float,
  val travelRadiusDp: Float,
  val baseRadiusDp: Float,
)

/** Evaluated burst droplet frame at progress t in [0, 1]. */
internal data class BurstDropletFrame(
  val center: Vec2f,
  val radius: Float,
  val alpha: Float,
)

/** Evaluated expanding soft ring frame at progress t in [0, 1]. */
internal data class BurstRingFrame(
  val radius: Float,
  val strokeWidth: Float,
  val alpha: Float,
)

/**
 * Cross-platform aligned pure math & geometry for the long-press + swipe-up unread clear gesture.
 * All distance constants are in dp (pt/vp equivalent across iOS / Android / HarmonyOS).
 */
internal object UnreadSwipeClearGeometry {
  const val ARM_DELAY_MS: Long = 220L
  const val PRESS_CANCEL_SLOP_DP: Float = 10f
  const val STRETCH_DEADZONE_DP: Float = 4f
  const val BREAK_DISTANCE_DP: Float = 64f
  const val REENTER_DISTANCE_DP: Float = 48f
  const val MAX_UPWARD_ANGLE_DEG: Double = 55.0
  const val HORIZONTAL_DAMPING: Float = 0.32f
  const val MAX_HORIZONTAL_OFFSET_DP: Float = 26f
  const val MAX_VISUAL_UPWARD_DP: Float = 120f
  const val ARMED_LIFT_DP: Float = 6f

  const val ANCHOR_MAX_RADIUS_DP: Float = 6.0f
  const val ANCHOR_MIN_RADIUS_DP: Float = 2.2f
  const val BUBBLE_TETHER_RADIUS_DP: Float = 8.0f
  const val TETHER_CONTROL_FACTOR: Float = 0.45f

  const val TETHER_SNAP_MS: Int = 90
  const val BURST_DURATION_MS: Int = XopcMotionTokens.EmphasisMs
  const val BUBBLE_DISAPPEAR_FRACTION: Float = 110f / XopcMotionTokens.EmphasisMs.toFloat()

  private val TAN_MAX_UPWARD_ANGLE: Double = tan(Math.toRadians(MAX_UPWARD_ANGLE_DEG))

  private val DROPLET_JITTER_RAD: FloatArray = floatArrayOf(
    0.11f, -0.14f, 0.08f, -0.12f, 0.15f, -0.09f, 0.13f, -0.16f,
  )
  private val DROPLET_TRAVEL_RADII_DP: FloatArray = floatArrayOf(
    28f, 22f, 33f, 24f, 30f, 21f, 34f, 26f,
  )
  private val DROPLET_BASE_RADII_DP: FloatArray = floatArrayOf(
    3.0f, 2.1f, 2.7f, 2.3f, 3.2f, 1.9f, 2.8f, 2.2f,
  )

  /** Pre-allocated deterministic 8-droplet burst specs (zero allocation during draw frames). */
  val burstDropletSpecs: List<BurstDropletSpec> = List(8) { index ->
    val angle = (2.0 * PI * index / 8.0).toFloat() + DROPLET_JITTER_RAD[index]
    BurstDropletSpec(
      angleRad = angle,
      travelRadiusDp = DROPLET_TRAVEL_RADII_DP[index],
      baseRadiusDp = DROPLET_BASE_RADII_DP[index],
    )
  }

  /** Returns whether a given tab supports the swipe-up-to-clear-unread gesture. */
  fun supportsSwipeClear(tab: MobileTab): Boolean =
    tab == MobileTab.Conversations || tab == MobileTab.Ada

  /** Effective upward displacement u = max(0, -dy) in screen coordinates (y increases downward). */
  fun upwardDisplacementDp(dyDp: Float): Float = (-dyDp).coerceAtLeast(0f)

  /** Strong horizontal damping clamped to [-26dp, 26dp] to keep visual center stable above the tab. */
  fun horizontalDampingDp(dxDp: Float): Float =
    (dxDp * HORIZONTAL_DAMPING).coerceIn(-MAX_HORIZONTAL_OFFSET_DP, MAX_HORIZONTAL_OFFSET_DP)

  /**
   * Nonlinear vertical rubber-band damping (in dp, negative = upward):
   * - u <= 64dp: -(u * 0.82 - u^2 / 640)
   * - u > 64dp: -(46.08 + (u - 64) * 0.85), clamped >= -120dp
   */
  fun verticalDampingDp(uDp: Float): Float {
    val u = uDp.coerceAtLeast(0f)
    return if (u <= BREAK_DISTANCE_DP) {
      -(u * 0.82f - (u * u) / 640f)
    } else {
      val upward = (46.08f + (u - BREAK_DISTANCE_DP) * 0.85f).coerceAtMost(MAX_VISUAL_UPWARD_DP)
      -upward
    }
  }

  /** Maps raw drag delta (dx, dy) in dp to damped bubble visual offset (in dp) including initial lift. */
  fun visualOffsetDp(dxDp: Float, dyDp: Float): Vec2f {
    val u = upwardDisplacementDp(dyDp)
    val x = horizontalDampingDp(dxDp)
    val y = (verticalDampingDp(u) - ARMED_LIFT_DP).coerceAtLeast(-MAX_VISUAL_UPWARD_DP)
    return Vec2f(x, y)
  }

  /** Checks whether drag delta lies inside the upward ±55° cone (|dx| <= u * tan(55°)). */
  fun isWithinUpwardSector(dxDp: Float, dyDp: Float): Boolean {
    val u = upwardDisplacementDp(dyDp)
    if (u <= 0f) return false
    return abs(dxDp.toDouble()) <= u.toDouble() * TAN_MAX_UPWARD_ANGLE
  }

  /**
   * Pure state transition for continuous drag updates while in Armed / Stretching / ThresholdReached.
   * Implements 16dp hysteresis (enter >= 64dp within ±55° cone; leave < 48dp or outside cone).
   */
  fun nextDragPhase(
    current: UnreadSwipeClearPhase,
    dxDp: Float,
    dyDp: Float,
  ): UnreadSwipeClearPhase {
    val u = upwardDisplacementDp(dyDp)
    val inSector = isWithinUpwardSector(dxDp, dyDp)
    return when (current) {
      UnreadSwipeClearPhase.Armed -> when {
        u >= BREAK_DISTANCE_DP && inSector -> UnreadSwipeClearPhase.ThresholdReached
        u > STRETCH_DEADZONE_DP -> UnreadSwipeClearPhase.Stretching
        else -> UnreadSwipeClearPhase.Armed
      }
      UnreadSwipeClearPhase.Stretching -> when {
        u >= BREAK_DISTANCE_DP && inSector -> UnreadSwipeClearPhase.ThresholdReached
        else -> UnreadSwipeClearPhase.Stretching
      }
      UnreadSwipeClearPhase.ThresholdReached -> when {
        u < REENTER_DISTANCE_DP || !inSector -> UnreadSwipeClearPhase.Stretching
        else -> UnreadSwipeClearPhase.ThresholdReached
      }
      else -> current
    }
  }

  /** Normalized stretch progress p = clamp(u / 64dp, 0, 1). */
  fun stretchProgress(uDp: Float): Float =
    (uDp.coerceAtLeast(0f) / BREAK_DISTANCE_DP).coerceIn(0f, 1f)

  /**
   * Anchor circle radius r1(d) = max(2.2, 6.0 * (1 - 0.65 * clamp(d / 64, 0, 1))) scaled by tetherDecay.
   */
  fun anchorRadiusDp(distanceDp: Float, tetherDecay: Float = 1f): Float {
    val p = (distanceDp.coerceAtLeast(0f) / BREAK_DISTANCE_DP).coerceIn(0f, 1f)
    val base = max(ANCHOR_MIN_RADIUS_DP, ANCHOR_MAX_RADIUS_DP * (1f - 0.65f * p))
    return base * tetherDecay.coerceIn(0f, 1f)
  }

  /**
   * Computes the 4 tangent points (A, B on anchor O1; C, D on bubble O2) and waist control point
   * M = O1 + 0.45 * (O2 - O1). Coordinates and radii must be in the same unit (dp or px).
   */
  fun computeTetherGeometry(
    anchor: Vec2f,
    bubble: Vec2f,
    anchorRadius: Float,
    bubbleRadius: Float,
  ): TetherGeometry? {
    val dx = bubble.x - anchor.x
    val dy = bubble.y - anchor.y
    val dist = hypot(dx, dy)
    if (dist < 0.5f || anchorRadius <= 0.1f || bubbleRadius <= 0.1f) return null
    val theta = atan2(dy, dx)
    val sinT = sin(theta)
    val cosT = cos(theta)
    val pointA = Vec2f(anchor.x + anchorRadius * sinT, anchor.y - anchorRadius * cosT)
    val pointB = Vec2f(anchor.x - anchorRadius * sinT, anchor.y + anchorRadius * cosT)
    val pointC = Vec2f(bubble.x - bubbleRadius * sinT, bubble.y + bubbleRadius * cosT)
    val pointD = Vec2f(bubble.x + bubbleRadius * sinT, bubble.y - bubbleRadius * cosT)
    val controlPoint = Vec2f(
      anchor.x + TETHER_CONTROL_FACTOR * dx,
      anchor.y + TETHER_CONTROL_FACTOR * dy,
    )
    return TetherGeometry(
      anchorCenter = anchor,
      anchorRadius = anchorRadius,
      bubbleCenter = bubble,
      bubbleRadius = bubbleRadius,
      pointA = pointA,
      pointB = pointB,
      pointC = pointC,
      pointD = pointD,
      controlPoint = controlPoint,
    )
  }

  /** EaseOutCubic: 1 - (1 - t)^3. */
  fun easeOutCubic(t: Float): Float {
    val ct = t.coerceIn(0f, 1f)
    val inv = 1f - ct
    return 1f - inv * inv * inv
  }

  /** Droplet radius r0 * (1 - t^1.4). */
  fun dropletRadius(baseRadius: Float, t: Float): Float {
    val ct = t.coerceIn(0f, 1f)
    return (baseRadius * (1f - ct.toDouble().pow(1.4).toFloat())).coerceAtLeast(0f)
  }

  /** Droplet alpha 1 - t^2. */
  fun dropletAlpha(t: Float): Float {
    val ct = t.coerceIn(0f, 1f)
    return (1f - ct * ct).coerceIn(0f, 1f)
  }

  /** Evaluates one droplet at normalized progress t in [0, 1] scaled by pixel density. */
  fun evaluateDroplet(
    spec: BurstDropletSpec,
    origin: Vec2f,
    t: Float,
    density: Float = 1f,
  ): BurstDropletFrame {
    val ease = easeOutCubic(t)
    val travel = spec.travelRadiusDp * density * ease
    val cx = origin.x + travel * cos(spec.angleRad)
    val cy = origin.y + travel * sin(spec.angleRad)
    val radius = dropletRadius(spec.baseRadiusDp * density, t)
    val alpha = dropletAlpha(t)
    return BurstDropletFrame(center = Vec2f(cx, cy), radius = radius, alpha = alpha)
  }

  /** Evaluates the expanding soft ring at normalized progress t in [0, 1] scaled by pixel density. */
  fun evaluateBurstRing(t: Float, density: Float = 1f): BurstRingFrame {
    val ct = t.coerceIn(0f, 1f)
    val ease = easeOutCubic(ct)
    val radius = (10f + 20f * ease) * density
    val strokeWidth = (1.6f * (1f - ct) * density).coerceAtLeast(0f)
    val alpha = (0.36f * (1f - ct)).coerceIn(0f, 1f)
    return BurstRingFrame(radius = radius, strokeWidth = strokeWidth, alpha = alpha)
  }

  /** Evaluates the main bubble's quick swell-and-vanish scale/alpha during the first 110ms of Burst. */
  fun burstBubbleScale(t: Float): Float {
    val ct = t.coerceIn(0f, 1f)
    val p = (ct / BUBBLE_DISAPPEAR_FRACTION).coerceIn(0f, 1f)
    return if (p < 0.35f) {
      val u = p / 0.35f
      1.18f + (1.32f - 1.18f) * u
    } else {
      val u = (p - 0.35f) / 0.65f
      (1.32f * (1f - u)).coerceAtLeast(0f)
    }
  }

  fun burstBubbleAlpha(t: Float): Float {
    val ct = t.coerceIn(0f, 1f)
    val p = (ct / BUBBLE_DISAPPEAR_FRACTION).coerceIn(0f, 1f)
    return if (p < 0.35f) 1f else (1f - (p - 0.35f) / 0.65f).coerceIn(0f, 1f)
  }

  /** Tab icon subtle press scale and micro-recovery across drag phases. */
  fun tabIconScale(
    phase: UnreadSwipeClearPhase,
    isActiveTab: Boolean,
    stretchProgress: Float,
  ): Float {
    if (!isActiveTab) return 1f
    return when (phase) {
      UnreadSwipeClearPhase.Pressing -> 0.97f
      UnreadSwipeClearPhase.Armed -> 0.94f
      UnreadSwipeClearPhase.Stretching -> 0.94f + 0.04f * stretchProgress.coerceIn(0f, 1f)
      UnreadSwipeClearPhase.ThresholdReached -> 0.99f
      else -> 1f
    }
  }
}

/**
 * Compose state holder coordinating FloatingTabBar pointer input and the root UnreadSwipeClearOverlay.
 * Animations run on [scope] (hosted in MainScreen) so optimistic badge count clearing does not cancel Burst.
 */
@Stable
internal class UnreadSwipeClearController(
  private val scope: CoroutineScope,
) {
  var phase by mutableStateOf(UnreadSwipeClearPhase.Idle)
    private set

  var activeTab by mutableStateOf<MobileTab?>(null)
    private set

  var frozenBadgeCount by mutableIntStateOf(0)
    private set

  var anchorPosition by mutableStateOf(Offset.Zero)
    private set

  var visualOffsetPx by mutableStateOf(Offset.Zero)
    private set

  var stretchProgress by mutableStateOf(0f)
    private set

  var tetherBroken by mutableStateOf(false)
    private set

  var reboundStartOffsetPx by mutableStateOf(Offset.Zero)
    private set

  var burstOriginPx by mutableStateOf(Offset.Zero)
    private set

  val tetherDecay = Animatable(1f)
  val reboundProgress = Animatable(0f)
  val burstProgress = Animatable(0f)
  val bubbleScale = Animatable(1f)
  val iconBurstScale = Animatable(1f)

  private val anchorByTab = mutableMapOf<MobileTab, Offset>()
  private var animationJob: Job? = null
  private var tetherJob: Job? = null
  private var bubbleScaleJob: Job? = null

  fun updateAnchor(tab: MobileTab, centerInRoot: Offset) {
    anchorByTab[tab] = centerInRoot
    if (activeTab == tab && phase in setOf(
        UnreadSwipeClearPhase.Pressing,
        UnreadSwipeClearPhase.Armed,
        UnreadSwipeClearPhase.Stretching,
        UnreadSwipeClearPhase.ThresholdReached,
      )
    ) {
      anchorPosition = centerInRoot
    }
  }

  fun isBadgeDetached(tab: MobileTab): Boolean =
    activeTab == tab && phase in setOf(
      UnreadSwipeClearPhase.Armed,
      UnreadSwipeClearPhase.Stretching,
      UnreadSwipeClearPhase.ThresholdReached,
      UnreadSwipeClearPhase.Rebounding,
      UnreadSwipeClearPhase.Burst,
    )

  fun iconScaleFor(tab: MobileTab): Float {
    if (activeTab != tab) return 1f
    if (phase == UnreadSwipeClearPhase.Burst) return iconBurstScale.value
    return UnreadSwipeClearGeometry.tabIconScale(phase, isActiveTab = true, stretchProgress = stretchProgress)
  }

  fun beginPress(tab: MobileTab) {
    if (!UnreadSwipeClearGeometry.supportsSwipeClear(tab)) return
    // Cancel any leftover rebound/burst cleanly before starting a new press.
    animationJob?.cancel()
    tetherJob?.cancel()
    bubbleScaleJob?.cancel()
    activeTab = tab
    phase = UnreadSwipeClearPhase.Pressing
    stretchProgress = 0f
    tetherBroken = false
    anchorByTab[tab]?.let { anchorPosition = it }
  }

  fun cancelPressIfMatching(tab: MobileTab) {
    if (activeTab == tab && phase == UnreadSwipeClearPhase.Pressing) {
      phase = UnreadSwipeClearPhase.Idle
      activeTab = null
    }
  }

  fun arm(tab: MobileTab, densityPx: Float, badgeCount: Int, motionAllowed: Boolean): Boolean {
    if (!UnreadSwipeClearGeometry.supportsSwipeClear(tab) || badgeCount <= 0) {
      cancelPressIfMatching(tab)
      return false
    }
    val anchor = anchorByTab[tab] ?: return false
    animationJob?.cancel()
    tetherJob?.cancel()
    bubbleScaleJob?.cancel()
    activeTab = tab
    frozenBadgeCount = badgeCount
    anchorPosition = anchor
    stretchProgress = 0f
    tetherBroken = false
    val liftPx = UnreadSwipeClearGeometry.ARMED_LIFT_DP * densityPx
    visualOffsetPx = Offset(0f, -liftPx)
    phase = UnreadSwipeClearPhase.Armed

    tetherJob = scope.launch { tetherDecay.snapTo(1f) }
    bubbleScaleJob = scope.launch {
      bubbleScale.snapTo(1f)
      if (motionAllowed) {
        bubbleScale.animateTo(
          targetValue = 1.14f,
          animationSpec = spring(dampingRatio = 0.68f, stiffness = Spring.StiffnessMediumLow),
        )
      } else {
        bubbleScale.snapTo(1.14f)
      }
    }
    return true
  }

  fun updateDrag(deltaPx: Offset, densityPx: Float, motionAllowed: Boolean) {
    val current = phase
    if (current != UnreadSwipeClearPhase.Armed &&
      current != UnreadSwipeClearPhase.Stretching &&
      current != UnreadSwipeClearPhase.ThresholdReached
    ) return

    val safeDensity = densityPx.coerceAtLeast(0.5f)
    val dxDp = deltaPx.x / safeDensity
    val dyDp = deltaPx.y / safeDensity
    val uDp = UnreadSwipeClearGeometry.upwardDisplacementDp(dyDp)
    val visualDp = UnreadSwipeClearGeometry.visualOffsetDp(dxDp, dyDp)
    visualOffsetPx = Offset(visualDp.x * safeDensity, visualDp.y * safeDensity)
    stretchProgress = UnreadSwipeClearGeometry.stretchProgress(uDp)

    val next = UnreadSwipeClearGeometry.nextDragPhase(current, dxDp, dyDp)
    if (next != current) {
      phase = next
      if (next == UnreadSwipeClearPhase.ThresholdReached) {
        if (!tetherBroken) {
          tetherBroken = true
          tetherJob?.cancel()
          tetherJob = scope.launch {
            val snapMs = xopcMotionDuration(UnreadSwipeClearGeometry.TETHER_SNAP_MS, motionAllowed)
            if (snapMs > 0) {
              tetherDecay.animateTo(0f, tween(snapMs, easing = LinearEasing))
            } else {
              tetherDecay.snapTo(0f)
            }
          }
        }
        bubbleScaleJob?.cancel()
        bubbleScaleJob = scope.launch {
          if (motionAllowed) {
            bubbleScale.animateTo(1.24f, tween(70, easing = XopcMotionTokens.StandardEasing))
            bubbleScale.animateTo(
              1.18f,
              spring(dampingRatio = 0.65f, stiffness = Spring.StiffnessMedium),
            )
          } else {
            bubbleScale.snapTo(1.18f)
          }
        }
      } else if (current == UnreadSwipeClearPhase.ThresholdReached && next == UnreadSwipeClearPhase.Stretching) {
        bubbleScaleJob?.cancel()
        bubbleScaleJob = scope.launch {
          if (motionAllowed) {
            bubbleScale.animateTo(
              1.14f,
              spring(dampingRatio = 0.72f, stiffness = Spring.StiffnessMedium),
            )
          } else {
            bubbleScale.snapTo(1.14f)
          }
        }
      }
    }
  }

  /**
   * Finishes the drag gesture. Returns true if threshold was reached and unread clear should commit.
   */
  fun release(liveBadgeCount: Int, motionAllowed: Boolean): Boolean {
    val current = phase
    if (current == UnreadSwipeClearPhase.ThresholdReached) {
      if (liveBadgeCount > 0) frozenBadgeCount = liveBadgeCount
      burstOriginPx = anchorPosition + visualOffsetPx
      phase = UnreadSwipeClearPhase.Burst
      animationJob?.cancel()
      tetherJob?.cancel()
      bubbleScaleJob?.cancel()
      animationJob = scope.launch {
        tetherDecay.snapTo(0f)
        burstProgress.snapTo(0f)
        if (motionAllowed) {
          val iconBounceJob = launch {
            iconBurstScale.snapTo(0.96f)
            iconBurstScale.animateTo(1.04f, tween(100, easing = XopcMotionTokens.StandardEasing))
            iconBurstScale.animateTo(1f, tween(140, easing = XopcMotionTokens.StandardEasing))
          }
          burstProgress.animateTo(
            targetValue = 1f,
            animationSpec = tween(
              durationMillis = UnreadSwipeClearGeometry.BURST_DURATION_MS,
              easing = LinearEasing,
            ),
          )
          iconBounceJob.join()
        } else {
          burstProgress.animateTo(
            targetValue = 1f,
            animationSpec = tween(
              durationMillis = XopcMotionTokens.MicroMs,
              easing = LinearEasing,
            ),
          )
        }
        resetStateFields()
      }
      return true
    }

    if (current == UnreadSwipeClearPhase.Armed || current == UnreadSwipeClearPhase.Stretching) {
      reboundStartOffsetPx = visualOffsetPx
      phase = UnreadSwipeClearPhase.Rebounding
      animationJob?.cancel()
      bubbleScaleJob?.cancel()
      animationJob = scope.launch {
        reboundProgress.snapTo(1f)
        if (motionAllowed) {
          val scaleJob = launch {
            bubbleScale.animateTo(
              targetValue = 1f,
              animationSpec = spring(dampingRatio = 0.72f, stiffness = Spring.StiffnessMedium),
            )
          }
          reboundProgress.animateTo(
            targetValue = 0f,
            animationSpec = spring(dampingRatio = 0.72f, stiffness = Spring.StiffnessMedium),
          )
          scaleJob.join()
        } else {
          reboundProgress.snapTo(0f)
          bubbleScale.snapTo(1f)
        }
        resetStateFields()
      }
      return false
    }

    cancelAndReset()
    return false
  }

  /** Immediately cancels any active gesture or animation and destroys overlay state (zero ghost overlay). */
  fun cancelAndReset() {
    animationJob?.cancel()
    tetherJob?.cancel()
    tetherJob = null
    bubbleScaleJob?.cancel()
    bubbleScaleJob = null
    resetStateFields()
    animationJob = scope.launch {
      tetherDecay.snapTo(1f)
      reboundProgress.snapTo(0f)
      burstProgress.snapTo(0f)
      bubbleScale.snapTo(1f)
      iconBurstScale.snapTo(1f)
    }
  }

  private fun resetStateFields() {
    phase = UnreadSwipeClearPhase.Idle
    activeTab = null
    frozenBadgeCount = 0
    visualOffsetPx = Offset.Zero
    reboundStartOffsetPx = Offset.Zero
    stretchProgress = 0f
    tetherBroken = false
  }
}

@Composable
internal fun rememberUnreadSwipeClearController(): UnreadSwipeClearController {
  val scope = rememberCoroutineScope()
  return remember(scope) { UnreadSwipeClearController(scope) }
}

/**
 * Full-screen non-intercepting root overlay rendering the liquid Bezier tether, floating unread
 * badge capsule, status hint capsule, and 280ms micro-droplet + soft ring burst.
 * Mounted above MainScaffoldLayout so the bubble lifts freely above the 46dp FloatingTabBar.
 */
@Composable
internal fun UnreadSwipeClearOverlay(
  controller: UnreadSwipeClearController,
  conversationsUnread: Int,
  assistantUnread: Int,
  assistantName: String?,
  modifier: Modifier = Modifier,
) {
  val phase = controller.phase
  val tab = controller.activeTab
  if (phase == UnreadSwipeClearPhase.Idle || phase == UnreadSwipeClearPhase.Pressing || tab == null) {
    return
  }

  val scheme = MaterialTheme.colorScheme
  val density = LocalDensity.current
  val motionAllowed = rememberMotionAllowed()
  var overlayOriginInRoot by remember { mutableStateOf(Offset.Zero) }
  val tetherPath = remember { Path() }

  val liveCount = when (tab) {
    MobileTab.Conversations -> conversationsUnread
    MobileTab.Ada -> assistantUnread
    else -> 0
  }
  val displayCount = when {
    phase == UnreadSwipeClearPhase.Burst -> controller.frozenBadgeCount.coerceAtLeast(1)
    liveCount > 0 -> liveCount
    else -> controller.frozenBadgeCount.coerceAtLeast(1)
  }

  val anchorLocal = controller.anchorPosition - overlayOriginInRoot
  val currentOffsetPx = when (phase) {
    UnreadSwipeClearPhase.Rebounding -> controller.reboundStartOffsetPx * controller.reboundProgress.value
    else -> controller.visualOffsetPx
  }
  val bubbleLocal = anchorLocal + currentOffsetPx
  val burstOriginLocal = controller.burstOriginPx - overlayOriginInRoot

  val isDraggingOrArmed = phase == UnreadSwipeClearPhase.Armed ||
    phase == UnreadSwipeClearPhase.Stretching ||
    phase == UnreadSwipeClearPhase.ThresholdReached
  val hintAlpha by animateFloatAsState(
    targetValue = if (isDraggingOrArmed) 1f else 0f,
    animationSpec = tween(
      durationMillis = xopcMotionDuration(
        if (isDraggingOrArmed) XopcMotionTokens.MicroMs else XopcMotionTokens.ExitMs,
        motionAllowed,
      ),
      easing = XopcMotionTokens.StandardEasing,
    ),
    label = "unread-swipe-hint-alpha",
  )

  val primaryColor = scheme.primary
  val onPrimaryColor = scheme.onPrimary
  val isThreshold = phase == UnreadSwipeClearPhase.ThresholdReached
  val hintContainerColor = if (isThreshold) scheme.primaryContainer else scheme.surface
  val hintTextColor = if (isThreshold) scheme.primary else scheme.onSurfaceVariant
  val resolvedAssistantName = assistantName?.takeIf { it.isNotBlank() } ?: "Ada"
  val hintText = if (isThreshold) {
    when (tab) {
      MobileTab.Conversations -> pluralStringResource(
        R.plurals.unread_swipe_release_conversations,
        displayCount,
        displayCount,
      )
      MobileTab.Ada -> stringResource(R.string.unread_swipe_release_assistant, resolvedAssistantName)
      else -> stringResource(R.string.unread_swipe_hint_up)
    }
  } else {
    stringResource(R.string.unread_swipe_hint_up)
  }

  Box(
    modifier = modifier
      .fillMaxSize()
      .onGloballyPositioned { coords -> overlayOriginInRoot = coords.positionInRoot() }
      .testTag("unread-swipe-clear-overlay"),
  ) {
    Canvas(modifier = Modifier.fillMaxSize()) {
      val d = density.density
      if (phase == UnreadSwipeClearPhase.Burst) {
        if (motionAllowed) {
          val t = controller.burstProgress.value
          // Expanding soft ring
          val ringEase = UnreadSwipeClearGeometry.easeOutCubic(t)
          val ringAlpha = (0.36f * (1f - t)).coerceIn(0f, 1f)
          val ringStroke = (1.6f * (1f - t) * d).coerceAtLeast(0f)
          if (ringAlpha > 0.005f && ringStroke > 0.1f) {
            drawCircle(
              color = primaryColor.copy(alpha = ringAlpha),
              radius = (10f + 20f * ringEase) * d,
              center = burstOriginLocal,
              style = Stroke(width = ringStroke),
            )
          }
          // 8 deterministic droplets (zero allocations per frame)
          val specs = UnreadSwipeClearGeometry.burstDropletSpecs
          val dropletAlpha = UnreadSwipeClearGeometry.dropletAlpha(t)
          if (dropletAlpha > 0.005f) {
            val dropletColor = primaryColor.copy(alpha = dropletAlpha)
            for (i in 0 until specs.size) {
              val spec = specs[i]
              val r = UnreadSwipeClearGeometry.dropletRadius(spec.baseRadiusDp * d, t)
              if (r > 0.25f) {
                val travel = spec.travelRadiusDp * d * ringEase
                val cx = burstOriginLocal.x + travel * cos(spec.angleRad)
                val cy = burstOriginLocal.y + travel * sin(spec.angleRad)
                drawCircle(
                  color = dropletColor,
                  radius = r,
                  center = Offset(cx, cy),
                )
              }
            }
          }
        }
      } else {
        // Subtle soft halo behind the detached bubble
        val haloAlpha = when (phase) {
          UnreadSwipeClearPhase.ThresholdReached -> 0.22f
          UnreadSwipeClearPhase.Rebounding -> 0.14f * controller.reboundProgress.value
          else -> 0.14f
        }
        if (haloAlpha > 0.01f) {
          drawCircle(
            color = primaryColor.copy(alpha = haloAlpha),
            radius = 15f * d * controller.bubbleScale.value,
            center = bubbleLocal,
          )
        }

        // Quadratic Bezier liquid tether (skipped when reduce-motion is enabled)
        val decay = controller.tetherDecay.value
        val showTether = motionAllowed && decay > 0.01f &&
          (phase == UnreadSwipeClearPhase.Stretching ||
            phase == UnreadSwipeClearPhase.ThresholdReached ||
            (phase == UnreadSwipeClearPhase.Rebounding && !controller.tetherBroken))
        if (showTether) {
          val distPx = (bubbleLocal - anchorLocal).getDistance()
          val distDp = distPx / d
          val r1Px = UnreadSwipeClearGeometry.anchorRadiusDp(distDp, decay) * d
          val r2Px = UnreadSwipeClearGeometry.BUBBLE_TETHER_RADIUS_DP * d * decay.coerceIn(0f, 1f)
          if (distPx > 0.5f && r1Px > 0.1f && r2Px > 0.1f) {
            val dx = bubbleLocal.x - anchorLocal.x
            val dy = bubbleLocal.y - anchorLocal.y
            val theta = atan2(dy, dx)
            val sinT = sin(theta)
            val cosT = cos(theta)
            val ax = anchorLocal.x + r1Px * sinT
            val ay = anchorLocal.y - r1Px * cosT
            val bx = anchorLocal.x - r1Px * sinT
            val by = anchorLocal.y + r1Px * cosT
            val cx = bubbleLocal.x - r2Px * sinT
            val cy = bubbleLocal.y + r2Px * cosT
            val dxPt = bubbleLocal.x + r2Px * sinT
            val dyPt = bubbleLocal.y - r2Px * cosT
            val mx = anchorLocal.x + UnreadSwipeClearGeometry.TETHER_CONTROL_FACTOR * dx
            val my = anchorLocal.y + UnreadSwipeClearGeometry.TETHER_CONTROL_FACTOR * dy

            tetherPath.reset()
            tetherPath.moveTo(ax, ay)
            tetherPath.quadraticTo(mx, my, dxPt, dyPt)
            tetherPath.lineTo(cx, cy)
            tetherPath.quadraticTo(mx, my, bx, by)
            tetherPath.close()

            val tetherColor = primaryColor.copy(alpha = decay.coerceIn(0f, 1f))
            drawCircle(color = tetherColor, radius = r1Px, center = anchorLocal)
            drawPath(path = tetherPath, color = tetherColor)
          }
        }
      }
    }

    // Floating unread badge capsule
    val bubbleCenter = if (phase == UnreadSwipeClearPhase.Burst) burstOriginLocal else bubbleLocal
    val bubbleDrawScale = if (phase == UnreadSwipeClearPhase.Burst) {
      if (motionAllowed) UnreadSwipeClearGeometry.burstBubbleScale(controller.burstProgress.value)
      else 1f
    } else {
      controller.bubbleScale.value
    }
    val bubbleDrawAlpha = if (phase == UnreadSwipeClearPhase.Burst) {
      if (motionAllowed) UnreadSwipeClearGeometry.burstBubbleAlpha(controller.burstProgress.value)
      else (1f - controller.burstProgress.value).coerceIn(0f, 1f)
    } else {
      1f
    }

    if (bubbleDrawAlpha > 0.01f && bubbleDrawScale > 0.01f) {
      Text(
        text = if (displayCount > 99) "99+" else displayCount.toString(),
        color = onPrimaryColor,
        fontSize = 10.sp,
        lineHeight = 12.sp,
        fontWeight = FontWeight.SemiBold,
        maxLines = 1,
        modifier = Modifier
          .layout { measurable, constraints ->
            val placeable = measurable.measure(constraints.copy(minWidth = 0, minHeight = 0))
            layout(constraints.maxWidth, constraints.maxHeight) {
              val x = (bubbleCenter.x - placeable.width / 2f).roundToInt()
              val y = (bubbleCenter.y - placeable.height / 2f).roundToInt()
              placeable.place(x, y)
            }
          }
          .graphicsLayer {
            scaleX = bubbleDrawScale
            scaleY = bubbleDrawScale
            alpha = bubbleDrawAlpha
          }
          .background(primaryColor, CircleShape)
          .padding(horizontal = 4.dp, vertical = 1.dp)
          .testTag("unread-swipe-floating-badge"),
      )
    }

    // Guidance hint capsule positioned 24dp above the floating bubble, clamped within horizontal margin
    if (hintAlpha > 0.01f && phase != UnreadSwipeClearPhase.Burst) {
      val gapAboveBubblePx = with(density) { 24.dp.toPx() }
      val horizontalMarginPx = with(density) { 16.dp.toPx() }
      Text(
        text = hintText,
        color = hintTextColor,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.Medium,
        maxLines = 1,
        modifier = Modifier
          .layout { measurable, constraints ->
            val maxW = (constraints.maxWidth - (horizontalMarginPx * 2f).roundToInt()).coerceAtLeast(0)
            val placeable = measurable.measure(
              constraints.copy(minWidth = 0, minHeight = 0, maxWidth = maxW),
            )
            layout(constraints.maxWidth, constraints.maxHeight) {
              val rawX = bubbleLocal.x - placeable.width / 2f
              val minX = horizontalMarginPx
              val maxX = (constraints.maxWidth - horizontalMarginPx - placeable.width).coerceAtLeast(minX)
              val x = rawX.coerceIn(minX, maxX).roundToInt()
              val y = (bubbleLocal.y - gapAboveBubblePx - placeable.height)
                .coerceAtLeast(horizontalMarginPx)
                .roundToInt()
              placeable.place(x, y)
            }
          }
          .graphicsLayer { alpha = hintAlpha }
          .background(hintContainerColor, CircleShape)
          .padding(horizontal = 12.dp, vertical = 6.dp)
          .testTag("unread-swipe-hint-capsule"),
      )
    }
  }
}
