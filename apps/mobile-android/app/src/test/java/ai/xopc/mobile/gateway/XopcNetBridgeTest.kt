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
}
