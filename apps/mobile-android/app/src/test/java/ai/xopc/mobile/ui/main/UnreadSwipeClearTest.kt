package ai.xopc.mobile.ui.main

import androidx.compose.ui.geometry.Offset
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.tan
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UnreadSwipeClearTest {

  @Test
  fun constantsMatchCrossPlatformSpec() {
    assertEquals(220L, UnreadSwipeClearGeometry.ARM_DELAY_MS)
    assertEquals(10f, UnreadSwipeClearGeometry.PRESS_CANCEL_SLOP_DP, 0.001f)
    assertEquals(4f, UnreadSwipeClearGeometry.STRETCH_DEADZONE_DP, 0.001f)
    assertEquals(64f, UnreadSwipeClearGeometry.BREAK_DISTANCE_DP, 0.001f)
    assertEquals(48f, UnreadSwipeClearGeometry.REENTER_DISTANCE_DP, 0.001f)
    assertEquals(55.0, UnreadSwipeClearGeometry.MAX_UPWARD_ANGLE_DEG, 0.001)
    assertEquals(0.32f, UnreadSwipeClearGeometry.HORIZONTAL_DAMPING, 0.001f)
    assertEquals(26f, UnreadSwipeClearGeometry.MAX_HORIZONTAL_OFFSET_DP, 0.001f)
    assertEquals(90, UnreadSwipeClearGeometry.TETHER_SNAP_MS)
    assertEquals(XopcMotionTokens.EmphasisMs, UnreadSwipeClearGeometry.BURST_DURATION_MS)
  }

  @Test
  fun onlyConversationsAndAdaSupportSwipeClear() {
    assertTrue(UnreadSwipeClearGeometry.supportsSwipeClear(MobileTab.Conversations))
    assertTrue(UnreadSwipeClearGeometry.supportsSwipeClear(MobileTab.Ada))
    assertFalse(UnreadSwipeClearGeometry.supportsSwipeClear(MobileTab.Workbench))
    assertFalse(UnreadSwipeClearGeometry.supportsSwipeClear(MobileTab.Notes))
    assertFalse(UnreadSwipeClearGeometry.supportsSwipeClear(MobileTab.Library))
    assertFalse(UnreadSwipeClearGeometry.supportsSwipeClear(MobileTab.More))
    assertFalse(UnreadSwipeClearGeometry.supportsSwipeClear(MobileTab.PinnedSpace("ext-1")))
  }

  @Test
  fun horizontalDampingScalesAndClamps() {
    assertEquals(0f, UnreadSwipeClearGeometry.horizontalDampingDp(0f), 0.001f)
    assertEquals(3.2f, UnreadSwipeClearGeometry.horizontalDampingDp(10f), 0.001f)
    assertEquals(-16f, UnreadSwipeClearGeometry.horizontalDampingDp(-50f), 0.001f)
    assertEquals(26f, UnreadSwipeClearGeometry.horizontalDampingDp(120f), 0.001f)
    assertEquals(-26f, UnreadSwipeClearGeometry.horizontalDampingDp(-200f), 0.001f)
  }

  @Test
  fun verticalDampingIsContinuousAndClamped() {
    assertEquals(0f, UnreadSwipeClearGeometry.verticalDampingDp(0f), 0.001f)
    assertEquals(0f, UnreadSwipeClearGeometry.verticalDampingDp(-15f), 0.001f)
    // u = 32: -(32 * 0.82 - 32^2 / 640) = -(26.24 - 1.6) = -24.64
    assertEquals(-24.64f, UnreadSwipeClearGeometry.verticalDampingDp(32f), 0.001f)
    // Boundary at u = 64: -(64 * 0.82 - 4096 / 640) = -46.08
    val atBreak = UnreadSwipeClearGeometry.verticalDampingDp(64f)
    val justPastBreak = UnreadSwipeClearGeometry.verticalDampingDp(64.001f)
    assertEquals(-46.08f, atBreak, 0.001f)
    assertEquals(atBreak, justPastBreak, 0.01f)
    // Post-break u = 100: -(46.08 + 36 * 0.85) = -76.68
    assertEquals(-76.68f, UnreadSwipeClearGeometry.verticalDampingDp(100f), 0.001f)
    // Clamped >= -120dp
    assertEquals(-120f, UnreadSwipeClearGeometry.verticalDampingDp(300f), 0.001f)
  }

  @Test
  fun upwardSectorEnforcesFiftyFiveDegreeCone() {
    assertFalse(UnreadSwipeClearGeometry.isWithinUpwardSector(0f, 0f))
    assertFalse(UnreadSwipeClearGeometry.isWithinUpwardSector(0f, 12f))
    assertTrue(UnreadSwipeClearGeometry.isWithinUpwardSector(0f, -64f))

    val boundaryDx = (64.0 * tan(Math.toRadians(55.0))).toFloat()
    assertTrue(UnreadSwipeClearGeometry.isWithinUpwardSector(boundaryDx - 0.5f, -64f))
    assertTrue(UnreadSwipeClearGeometry.isWithinUpwardSector(-(boundaryDx - 0.5f), -64f))
    assertFalse(UnreadSwipeClearGeometry.isWithinUpwardSector(boundaryDx + 1f, -64f))
    assertFalse(UnreadSwipeClearGeometry.isWithinUpwardSector(-(boundaryDx + 1f), -64f))
  }

  @Test
  fun dragPhaseTransitionsHonorDeadzoneSectorAndHysteresis() {
    // Armed -> Armed within 4dp deadzone
    assertEquals(
      UnreadSwipeClearPhase.Armed,
      UnreadSwipeClearGeometry.nextDragPhase(UnreadSwipeClearPhase.Armed, dxDp = 2f, dyDp = -3.9f),
    )
    // Armed -> Stretching once past 4dp
    assertEquals(
      UnreadSwipeClearPhase.Stretching,
      UnreadSwipeClearGeometry.nextDragPhase(UnreadSwipeClearPhase.Armed, dxDp = 0f, dyDp = -5f),
    )
    // Stretching stays Stretching below 64dp
    assertEquals(
      UnreadSwipeClearPhase.Stretching,
      UnreadSwipeClearGeometry.nextDragPhase(UnreadSwipeClearPhase.Stretching, dxDp = 0f, dyDp = -63.9f),
    )
    // Stretching stays Stretching past 64dp if outside ±55° sector
    assertEquals(
      UnreadSwipeClearPhase.Stretching,
      UnreadSwipeClearGeometry.nextDragPhase(UnreadSwipeClearPhase.Stretching, dxDp = 120f, dyDp = -70f),
    )
    // Stretching -> ThresholdReached at 64dp inside cone
    assertEquals(
      UnreadSwipeClearPhase.ThresholdReached,
      UnreadSwipeClearGeometry.nextDragPhase(UnreadSwipeClearPhase.Stretching, dxDp = 12f, dyDp = -64f),
    )
    // Hysteresis: stays ThresholdReached between 48dp and 64dp
    assertEquals(
      UnreadSwipeClearPhase.ThresholdReached,
      UnreadSwipeClearGeometry.nextDragPhase(UnreadSwipeClearPhase.ThresholdReached, dxDp = 5f, dyDp = -50f),
    )
    assertEquals(
      UnreadSwipeClearPhase.ThresholdReached,
      UnreadSwipeClearGeometry.nextDragPhase(UnreadSwipeClearPhase.ThresholdReached, dxDp = 5f, dyDp = -48f),
    )
    // Leaves ThresholdReached below 48dp
    assertEquals(
      UnreadSwipeClearPhase.Stretching,
      UnreadSwipeClearGeometry.nextDragPhase(UnreadSwipeClearPhase.ThresholdReached, dxDp = 5f, dyDp = -47.9f),
    )
    // Leaves ThresholdReached if dragged outside upward cone
    assertEquals(
      UnreadSwipeClearPhase.Stretching,
      UnreadSwipeClearGeometry.nextDragPhase(UnreadSwipeClearPhase.ThresholdReached, dxDp = 120f, dyDp = -55f),
    )
  }

  @Test
  fun anchorRadiusAndBezierTetherGeometryMatchSpec() {
    assertEquals(6.0f, UnreadSwipeClearGeometry.anchorRadiusDp(0f), 0.001f)
    assertEquals(2.2f, UnreadSwipeClearGeometry.anchorRadiusDp(64f), 0.001f)
    assertEquals(2.2f, UnreadSwipeClearGeometry.anchorRadiusDp(90f), 0.001f)
    assertEquals(3.0f, UnreadSwipeClearGeometry.anchorRadiusDp(0f, tetherDecay = 0.5f), 0.001f)
    assertEquals(0f, UnreadSwipeClearGeometry.anchorRadiusDp(20f, tetherDecay = 0f), 0.001f)

    // Straight vertical lift: O1=(100, 200), O2=(100, 150) => theta = -pi/2, sin = -1, cos = 0
    val geo = UnreadSwipeClearGeometry.computeTetherGeometry(
      anchor = Vec2f(100f, 200f),
      bubble = Vec2f(100f, 150f),
      anchorRadius = 4f,
      bubbleRadius = 8f,
    )
    assertNotNull(geo)
    requireNotNull(geo)
    assertEquals(96f, geo.pointA.x, 0.001f)
    assertEquals(200f, geo.pointA.y, 0.001f)
    assertEquals(104f, geo.pointB.x, 0.001f)
    assertEquals(200f, geo.pointB.y, 0.001f)
    assertEquals(108f, geo.pointC.x, 0.001f)
    assertEquals(150f, geo.pointC.y, 0.001f)
    assertEquals(92f, geo.pointD.x, 0.001f)
    assertEquals(150f, geo.pointD.y, 0.001f)
    // M = O1 + 0.45 * (O2 - O1) = (100, 200 - 22.5 = 177.5)
    assertEquals(100f, geo.controlPoint.x, 0.001f)
    assertEquals(177.5f, geo.controlPoint.y, 0.001f)

    // Degenerate zero-distance returns null
    assertNull(
      UnreadSwipeClearGeometry.computeTetherGeometry(
        anchor = Vec2f(100f, 200f),
        bubble = Vec2f(100f, 200f),
        anchorRadius = 4f,
        bubbleRadius = 8f,
      ),
    )
  }

  @Test
  fun burstParticlesAndSoftRingInterpolateDeterministically() {
    val specs = UnreadSwipeClearGeometry.burstDropletSpecs
    assertEquals(8, specs.size)
    val expectedTravel = listOf(28f, 22f, 33f, 24f, 30f, 21f, 34f, 26f)
    val expectedBase = listOf(3.0f, 2.1f, 2.7f, 2.3f, 3.2f, 1.9f, 2.8f, 2.2f)
    for (i in 0 until 8) {
      assertEquals(expectedTravel[i], specs[i].travelRadiusDp, 0.001f)
      assertEquals(expectedBase[i], specs[i].baseRadiusDp, 0.001f)
      val baseAngle = (2.0 * PI * i / 8.0).toFloat()
      assertTrue(abs(specs[i].angleRad - baseAngle) <= 0.18f)
    }

    val origin = Vec2f(200f, 400f)
    val density = 2f
    val first = specs[0]

    val start = UnreadSwipeClearGeometry.evaluateDroplet(first, origin, t = 0f, density = density)
    assertEquals(origin.x, start.center.x, 0.001f)
    assertEquals(origin.y, start.center.y, 0.001f)
    assertEquals(first.baseRadiusDp * density, start.radius, 0.001f)
    assertEquals(1f, start.alpha, 0.001f)

    val mid = UnreadSwipeClearGeometry.evaluateDroplet(first, origin, t = 0.5f, density = density)
    val expectedEase = 1f - 0.5f * 0.5f * 0.5f // 0.875
    val expectedTravelPx = first.travelRadiusDp * density * expectedEase
    assertEquals(origin.x + expectedTravelPx * cos(first.angleRad), mid.center.x, 0.01f)
    assertEquals(origin.y + expectedTravelPx * sin(first.angleRad), mid.center.y, 0.01f)
    val expectedRadius = first.baseRadiusDp * density * (1f - 0.5.pow(1.4).toFloat())
    assertEquals(expectedRadius, mid.radius, 0.01f)
    assertEquals(0.75f, mid.alpha, 0.001f)

    val end = UnreadSwipeClearGeometry.evaluateDroplet(first, origin, t = 1f, density = density)
    assertEquals(0f, end.radius, 0.001f)
    assertEquals(0f, end.alpha, 0.001f)

    // Soft ring
    val ringStart = UnreadSwipeClearGeometry.evaluateBurstRing(0f, density = density)
    assertEquals(20f, ringStart.radius, 0.001f)
    assertEquals(3.2f, ringStart.strokeWidth, 0.001f)
    assertEquals(0.36f, ringStart.alpha, 0.001f)

    val ringMid = UnreadSwipeClearGeometry.evaluateBurstRing(0.5f, density = density)
    assertEquals((10f + 20f * expectedEase) * density, ringMid.radius, 0.01f)
    assertEquals(1.6f, ringMid.strokeWidth, 0.001f)
    assertEquals(0.18f, ringMid.alpha, 0.001f)

    val ringEnd = UnreadSwipeClearGeometry.evaluateBurstRing(1f, density = density)
    assertEquals(60f, ringEnd.radius, 0.001f)
    assertEquals(0f, ringEnd.strokeWidth, 0.001f)
    assertEquals(0f, ringEnd.alpha, 0.001f)
  }

  @Test
  fun tabIconScaleAndBurstBubbleCurvesMatchExpectations() {
    assertEquals(1f, UnreadSwipeClearGeometry.tabIconScale(UnreadSwipeClearPhase.Armed, isActiveTab = false, stretchProgress = 0f), 0.001f)
    assertEquals(0.94f, UnreadSwipeClearGeometry.tabIconScale(UnreadSwipeClearPhase.Armed, isActiveTab = true, stretchProgress = 0f), 0.001f)
    assertEquals(0.96f, UnreadSwipeClearGeometry.tabIconScale(UnreadSwipeClearPhase.Stretching, isActiveTab = true, stretchProgress = 0.5f), 0.001f)
    assertEquals(0.99f, UnreadSwipeClearGeometry.tabIconScale(UnreadSwipeClearPhase.ThresholdReached, isActiveTab = true, stretchProgress = 1f), 0.001f)

    // Burst bubble swells slightly before vanishing to 0
    assertTrue(UnreadSwipeClearGeometry.burstBubbleScale(0.12f) > 1.25f)
    assertEquals(0f, UnreadSwipeClearGeometry.burstBubbleScale(0.5f), 0.001f)
    assertEquals(0f, UnreadSwipeClearGeometry.burstBubbleAlpha(0.5f), 0.001f)
  }

  @Test
  fun controllerLifecycleHandlesArmDragCommitAndCancel() = runBlocking {
    val controller = UnreadSwipeClearController(this)
    controller.updateAnchor(MobileTab.Conversations, Offset(120f, 800f))

    // Workbench cannot be armed
    assertFalse(controller.arm(MobileTab.Workbench, densityPx = 2f, badgeCount = 3, motionAllowed = false))
    assertEquals(UnreadSwipeClearPhase.Idle, controller.phase)

    // Press -> Cancel before arm returns to Idle
    controller.beginPress(MobileTab.Conversations)
    assertEquals(UnreadSwipeClearPhase.Pressing, controller.phase)
    assertFalse(controller.isBadgeDetached(MobileTab.Conversations))
    controller.cancelPressIfMatching(MobileTab.Conversations)
    assertEquals(UnreadSwipeClearPhase.Idle, controller.phase)

    // Arm -> Stretch -> Threshold -> Release commits
    controller.beginPress(MobileTab.Conversations)
    assertTrue(controller.arm(MobileTab.Conversations, densityPx = 2f, badgeCount = 5, motionAllowed = false))
    assertEquals(UnreadSwipeClearPhase.Armed, controller.phase)
    assertTrue(controller.isBadgeDetached(MobileTab.Conversations))

    controller.updateDrag(Offset(0f, -40f), densityPx = 2f, motionAllowed = false) // 20dp up
    assertEquals(UnreadSwipeClearPhase.Stretching, controller.phase)
    assertFalse(controller.tetherBroken)

    controller.updateDrag(Offset(0f, -140f), densityPx = 2f, motionAllowed = false) // 70dp up
    assertEquals(UnreadSwipeClearPhase.ThresholdReached, controller.phase)
    assertTrue(controller.tetherBroken)

    // Pull back to 52dp stays ThresholdReached (hysteresis)
    controller.updateDrag(Offset(0f, -104f), densityPx = 2f, motionAllowed = false)
    assertEquals(UnreadSwipeClearPhase.ThresholdReached, controller.phase)

    // Cancel resets cleanly to Idle
    controller.cancelAndReset()
    assertEquals(UnreadSwipeClearPhase.Idle, controller.phase)
    assertNull(controller.activeTab)
    assertFalse(controller.isBadgeDetached(MobileTab.Conversations))
  }
}
