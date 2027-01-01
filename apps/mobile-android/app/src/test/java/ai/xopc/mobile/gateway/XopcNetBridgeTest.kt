package ai.xopc.mobile.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class XopcNetBridgeTest {
  @Before
  fun setUp() {
    XopcNetBridge.resetForTests()
  }

  @Test
  fun downgradesImmediatelyOnWeakNetworkAndUsesHysteresisToUpgrade() {
    assertEquals(NetworkQuality.GOOD, XopcNetBridge.updateOsState(NetworkEnvironment.CELLULAR, false, true, 1_000L))
    assertFalse(XopcNetBridge.shouldDeferBackgroundWork())

    assertEquals(NetworkQuality.POOR, XopcNetBridge.recordSample(routeId = "https", rttMs = 950L, failed = false, nowMs = 1_500L))
    assertTrue(XopcNetBridge.shouldDeferBackgroundWork())
    val poorPolicy = XopcNetBridge.currentPolicy()
    assertEquals(1280, poorPolicy.imageTarget.maxDimension)
    assertEquals(400 * 1024, poorPolicy.imageTarget.targetBytes)
    assertEquals(128 * 1024, poorPolicy.uploadChunkBytes)

    // Fast RTTs within 10s hysteresis window stay POOR
    for (step in 1..6) {
      XopcNetBridge.recordSample(routeId = "https", rttMs = 50L, failed = false, nowMs = 1_500L + step * 500L)
    }
    assertEquals(NetworkQuality.POOR, XopcNetBridge.currentQuality())

    // After 10s stability window upgrades to GOOD
    assertEquals(NetworkQuality.GOOD, XopcNetBridge.recordSample(routeId = "https", rttMs = 45L, failed = false, nowMs = 12_000L))
    assertFalse(XopcNetBridge.shouldDeferBackgroundWork())
  }

  @Test
  fun tracksP2pCircuitBreakerDynamicStaggerPromotionBackoffAndTelemetry() {
    XopcNetBridge.updateOsState(NetworkEnvironment.CELLULAR, false, true, 1_000L)
    assertEquals(900L, XopcNetBridge.realtimeStaggerMs("p2p", p2pWarm = false, recovering = false, nowMs = 1_000L))
    assertEquals(1_200L, XopcNetBridge.realtimeStaggerMs("p2p", p2pWarm = true, recovering = false, nowMs = 1_000L))
    assertEquals(2_000L, XopcNetBridge.p2pObservationWindowMs(NetworkEnvironment.CELLULAR))
    assertEquals(0L, XopcNetBridge.p2pObservationWindowMs(NetworkEnvironment.WIFI))

    // Two consecutive P2P failures open the circuit -> 0ms stagger (instant HTTPS fallback)
    XopcNetBridge.recordRouteOutcome("p2p", failed = true, nowMs = 1_100L)
    assertFalse(XopcNetBridge.isRouteCircuitOpen("p2p", nowMs = 1_150L))
    XopcNetBridge.recordRouteOutcome("p2p", failed = true, nowMs = 1_200L)
    assertTrue(XopcNetBridge.isRouteCircuitOpen("p2p", nowMs = 1_250L))
    assertEquals(0L, XopcNetBridge.realtimeStaggerMs("p2p", p2pWarm = false, recovering = true, nowMs = 1_250L))

    // Switching network clears the circuit
    XopcNetBridge.updateOsState(NetworkEnvironment.WIFI, false, true, 1_300L)
    assertFalse(XopcNetBridge.isRouteCircuitOpen("p2p", nowMs = 1_300L))
    assertEquals(1_200L, XopcNetBridge.realtimeStaggerMs("p2p", p2pWarm = false, recovering = false, nowMs = 1_300L))

    // Periodic P2P promotion backoff & guards
    assertEquals(30_000L, XopcNetBridge.nextP2pPromotionDelayMs(0))
    assertEquals(60_000L, XopcNetBridge.nextP2pPromotionDelayMs(1))
    assertEquals(180_000L, XopcNetBridge.nextP2pPromotionDelayMs(2))
    assertEquals(300_000L, XopcNetBridge.nextP2pPromotionDelayMs(5))
    assertTrue(XopcNetBridge.shouldAttemptP2pPromotion(foreground = true, busy = false))
    assertFalse(XopcNetBridge.shouldAttemptP2pPromotion(foreground = false, busy = false))
    assertFalse(XopcNetBridge.shouldAttemptP2pPromotion(foreground = true, busy = true))

    // Traffic telemetry distinguishes p2p_direct vs public relay (frp + p2p_relay)
    XopcNetBridge.recordTraffic("p2p", XopcLinkPathKind.DIRECT_LAN, 4_096L)
    XopcNetBridge.recordTraffic("xopc-secure-link", null, 1_024L)
    val snap = XopcNetBridge.telemetrySnapshot()
    assertEquals(2L, snap.totalRequests)
    assertEquals(5_120L, snap.totalBytes)
    assertEquals(0.5, snap.p2pDirectRequestRatio, 0.001)
    assertEquals(0.5, snap.publicRelayRequestRatio, 0.001)
  }

  @Test
  fun upgradeGateEnforcesStabilityQualityAndAntiFlapping() {
    XopcNetBridge.updateOsState(NetworkEnvironment.CELLULAR, false, true, 1_000L)
    XopcNetBridge.recordRouteOutcome("frp", rttMs = 80L, failed = false, nowMs = 1_100L)

    // Single probe rejected
    val single = XopcNetBridge.evaluateP2pUpgradeGate(
      env = NetworkEnvironment.CELLULAR,
      p2pRouteId = "p2p",
      p2pPath = XopcLinkPathKind.DIRECT_IPV6,
      probeRttsMs = listOf(45L),
      activeHttpsRouteId = "frp",
      nowMs = 1_200L,
    )
    assertFalse(single.allowed)
    assertEquals("insufficient_probes", single.reason)

    // Cold-start improvement [340 -> 28] accepted
    val warm = XopcNetBridge.evaluateP2pUpgradeGate(
      env = NetworkEnvironment.CELLULAR,
      p2pRouteId = "p2p",
      p2pPath = XopcLinkPathKind.DIRECT_IPV6,
      probeRttsMs = listOf(340L, 28L),
      activeHttpsRouteId = "frp",
      nowMs = 1_300L,
    )
    assertTrue(warm.allowed)
    assertEquals(28L, warm.steadyP2pRttMs)

    // Sharp regression spike [40 -> 320] rejected
    val jitter = XopcNetBridge.evaluateP2pUpgradeGate(
      env = NetworkEnvironment.CELLULAR,
      p2pRouteId = "p2p",
      p2pPath = XopcLinkPathKind.DIRECT_IPV6,
      probeRttsMs = listOf(40L, 320L),
      activeHttpsRouteId = "frp",
      nowMs = 1_400L,
    )
    assertFalse(jitter.allowed)
    assertEquals("unstable_jitter", jitter.reason)

    // Slower than healthy 80ms HTTPS rejected
    val slow = XopcNetBridge.evaluateP2pUpgradeGate(
      env = NetworkEnvironment.CELLULAR,
      p2pRouteId = "p2p",
      p2pPath = XopcLinkPathKind.DIRECT_IPV6,
      probeRttsMs = listOf(190L, 185L),
      activeHttpsRouteId = "frp",
      nowMs = 1_500L,
    )
    assertFalse(slow.allowed)
    assertEquals("slower_than_https", slow.reason)

    // Anti-flapping: premature fallback within 60s enforces 120s cooldown
    XopcNetBridge.recordP2pPromoted(10_000L)
    assertEquals(120_000L, XopcNetBridge.recordP2pFallback(30_000L))
    val cooled = XopcNetBridge.evaluateP2pUpgradeGate(
      env = NetworkEnvironment.CELLULAR,
      p2pRouteId = "p2p",
      p2pPath = XopcLinkPathKind.DIRECT_IPV6,
      probeRttsMs = listOf(25L, 22L),
      activeHttpsRouteId = "frp",
      nowMs = 40_000L,
    )
    assertFalse(cooled.allowed)
    assertEquals("anti_flap_cooldown", cooled.reason)
    assertFalse(XopcNetBridge.shouldAttemptP2pPromotion(foreground = true, busy = false, nowMs = 40_000L))
    assertEquals(110_000L, XopcNetBridge.nextP2pPromotionDelayMs(0, nowMs = 40_000L))

    // Network switch to Wi-Fi clears anti-flapping cooldown immediately
    XopcNetBridge.updateOsState(NetworkEnvironment.WIFI, false, true, 45_000L)
    val afterWifi = XopcNetBridge.evaluateP2pUpgradeGate(
      env = NetworkEnvironment.WIFI,
      p2pRouteId = "p2p",
      p2pPath = XopcLinkPathKind.DIRECT_LAN,
      probeRttsMs = listOf(20L, 18L),
      activeHttpsRouteId = "frp",
      nowMs = 45_100L,
    )
    assertTrue(afterWifi.allowed)
  }
}
