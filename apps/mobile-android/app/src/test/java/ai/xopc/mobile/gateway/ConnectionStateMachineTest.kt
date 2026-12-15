package ai.xopc.mobile.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectionStateMachineTest {
  @Test
  fun firstLossOfEstablishedSessionUses125To250MsRange() {
    assertEquals(125L, BackoffPolicy.computeDelayMs(established = true, failureCount = 0, randomUnit = 0.0))
    assertEquals(188L, BackoffPolicy.computeDelayMs(established = true, failureCount = 0, randomUnit = 0.5))
    assertEquals(250L, BackoffPolicy.computeDelayMs(established = true, failureCount = 0, randomUnit = 1.0))
  }

  @Test
  fun exponentialBackoffUses50To100PercentJitterAndCapsAt300Seconds() {
    assertEquals(1_000L, BackoffPolicy.computeDelayMs(established = false, failureCount = 0, randomUnit = 0.0))
    assertEquals(2_000L, BackoffPolicy.computeDelayMs(established = false, failureCount = 0, randomUnit = 1.0))

    assertEquals(2_000L, BackoffPolicy.computeDelayMs(established = true, failureCount = 1, randomUnit = 0.0))
    assertEquals(4_000L, BackoffPolicy.computeDelayMs(established = true, failureCount = 1, randomUnit = 1.0))

    assertEquals(4_000L, BackoffPolicy.computeDelayMs(established = false, failureCount = 2, randomUnit = 0.0))
    assertEquals(8_000L, BackoffPolicy.computeDelayMs(established = false, failureCount = 2, randomUnit = 1.0))

    assertEquals(128_000L, BackoffPolicy.computeDelayMs(established = false, failureCount = 7, randomUnit = 0.0))
    assertEquals(256_000L, BackoffPolicy.computeDelayMs(established = false, failureCount = 7, randomUnit = 1.0))

    assertEquals(150_000L, BackoffPolicy.computeDelayMs(established = false, failureCount = 8, randomUnit = 0.0))
    assertEquals(300_000L, BackoffPolicy.computeDelayMs(established = false, failureCount = 8, randomUnit = 1.0))

    assertEquals(150_000L, BackoffPolicy.computeDelayMs(established = false, failureCount = 50, randomUnit = 0.0))
    assertEquals(300_000L, BackoffPolicy.computeDelayMs(established = false, failureCount = 50, randomUnit = 1.0))
    assertEquals(7_500L, BackoffPolicy.computeDelayMs(false, 50, 0.0, foreground = true))
    assertEquals(15_000L, BackoffPolicy.computeDelayMs(false, 50, 1.0, foreground = true))
  }

  @Test
  fun stabilityResetRequires30SecondsContinuousUptime() {
    assertFalse(BackoffPolicy.shouldResetOnConnectedDuration(0L))
    assertFalse(BackoffPolicy.shouldResetOnConnectedDuration(29_999L))
    assertTrue(BackoffPolicy.shouldResetOnConnectedDuration(30_000L))
    assertTrue(BackoffPolicy.shouldResetOnConnectedDuration(45_000L))
  }

  @Test
  fun loopbackOriginMapsOfflineToUnknownAndClassifiesRouteKinds() {
    for (origin in listOf(
      "https://127.0.0.1:8443",
      "https://localhost:8443",
      "https://[::1]:8443",
      "https://dev.localhost:8443",
    )) {
      assertTrue("Expected loopback for $origin", ConnectionStateMachine.isLoopbackOrigin(origin))
      assertEquals(RouteKind.LOOPBACK, ConnectionStateMachine.classifyRouteKind(origin))
      assertEquals(
        NetworkStatus.UNKNOWN,
        ConnectionStateMachine.resolveNetworkStatus(NetworkStatus.OFFLINE, origin),
      )
    }

    for (lanOrigin in listOf("https://192.168.1.25:8443", "https://10.0.0.4:8443", "https://172.16.4.2", "https://mac.local")) {
      assertFalse(ConnectionStateMachine.isLoopbackOrigin(lanOrigin))
      assertEquals(RouteKind.LAN, ConnectionStateMachine.classifyRouteKind(lanOrigin))
      assertEquals(
        NetworkStatus.OFFLINE,
        ConnectionStateMachine.resolveNetworkStatus(NetworkStatus.OFFLINE, lanOrigin),
      )
    }

    assertEquals(RouteKind.REMOTE, ConnectionStateMachine.classifyRouteKind("https://gw.xopc.ai"))
    assertEquals(
      NetworkStatus.OFFLINE,
      ConnectionStateMachine.resolveNetworkStatus(NetworkStatus.OFFLINE, "https://gw.xopc.ai"),
    )
  }

  @Test
  fun p2pLoopbackAndSchemeOriginsClassifyAsRemoteNotLoopback() {
    val p2pScheme = "xopc-p2p://" + "a".repeat(64)
    assertFalse(ConnectionStateMachine.isLoopbackOrigin(p2pScheme))
    assertEquals(RouteKind.REMOTE, ConnectionStateMachine.classifyRouteKind(p2pScheme))
    assertEquals(
      NetworkStatus.OFFLINE,
      ConnectionStateMachine.resolveNetworkStatus(NetworkStatus.OFFLINE, p2pScheme),
    )

    val loopbackOrigin = "http://127.0.0.1:45678"
    val guardToken = "0123456789abcdef".repeat(4)
    XopcLinkLoopback.register(loopbackOrigin, guardToken)
    try {
      assertFalse(ConnectionStateMachine.isLoopbackOrigin(loopbackOrigin))
      assertEquals(RouteKind.REMOTE, ConnectionStateMachine.classifyRouteKind(loopbackOrigin))
      assertEquals(
        NetworkStatus.OFFLINE,
        ConnectionStateMachine.resolveNetworkStatus(NetworkStatus.OFFLINE, loopbackOrigin),
      )
      assertEquals(
        RouteKind.REMOTE,
        ConnectionStateMachine.classifyRouteKind("$loopbackOrigin/api/realtime/v1/ws"),
      )
    } finally {
      XopcLinkLoopback.unregister(loopbackOrigin, guardToken)
    }
  }

  @Test
  fun probePlanMatchesUnifiedTimeoutsAndSilentCheckPolicy() {
    val active = ProbePlan.specFor(WakeupReason.APPLICATION_ACTIVE, RouteKind.REMOTE)!!
    assertEquals(15_000L, active.timeoutMs)
    assertTrue(active.toleratesMiss)
    assertFalse(active.runSilentSocketCheck)

    val longResume = ProbePlan.specFor(WakeupReason.APPLICATION_ACTIVE_LONG, RouteKind.REMOTE)!!
    assertEquals(3_000L, longResume.timeoutMs)
    assertEquals(1_500L, ProbePlan.specFor(WakeupReason.APPLICATION_ACTIVE_LONG, RouteKind.LAN)?.timeoutMs)
    assertFalse(longResume.toleratesMiss)
    assertTrue(longResume.runSilentSocketCheck)
    assertEquals(2_500L, longResume.silentFloorMs)

    val retryRemote = ProbePlan.specFor(WakeupReason.RETRY_REQUESTED, RouteKind.REMOTE)!!
    assertEquals(3_000L, retryRemote.timeoutMs)
    assertFalse(retryRemote.toleratesMiss)
    assertTrue(retryRemote.runSilentSocketCheck)
    assertEquals(2_500L, retryRemote.silentFloorMs)

    val lanProbe = ProbePlan.specFor(WakeupReason.APPLICATION_ACTIVE_PROBE, RouteKind.LAN)!!
    assertEquals(3_000L, lanProbe.timeoutMs)
    assertFalse(lanProbe.toleratesMiss)
    assertTrue(lanProbe.runSilentSocketCheck)
    assertEquals(0L, lanProbe.silentFloorMs)

    val remoteNetwork = ProbePlan.specFor(WakeupReason.NETWORK_CHANGED, RouteKind.REMOTE, NetworkStatus.ONLINE)!!
    assertEquals(15_000L, remoteNetwork.timeoutMs)
    assertEquals(2_500L, remoteNetwork.silentFloorMs)
    val p2pNetwork = ProbePlan.specFor(WakeupReason.NETWORK_CHANGED, RouteKind.REMOTE, NetworkStatus.ONLINE, isP2pLink = true)!!
    assertEquals(3_000L, p2pNetwork.timeoutMs)
    assertEquals(2_500L, p2pNetwork.silentFloorMs)

    val offlineNetwork = ProbePlan.specFor(WakeupReason.NETWORK_CHANGED, RouteKind.REMOTE, NetworkStatus.OFFLINE)!!
    assertEquals(3_000L, offlineNetwork.timeoutMs)
    assertEquals(2_500L, offlineNetwork.silentFloorMs)

    assertNull(ProbePlan.specFor(WakeupReason.CREDENTIALS_CHANGED, RouteKind.REMOTE))
  }

  @Test
  fun classifiesAuthUnsupportedAndConfigurationBlockedErrors() {
    assertEquals(BlockedReason.AUTHENTICATION, ConnectionStateMachine.classifyBlockedReason(GatewayHttpException(401)))
    assertEquals(BlockedReason.AUTHENTICATION, ConnectionStateMachine.classifyBlockedReason(GatewayHttpException(403)))
    assertEquals(BlockedReason.UNSUPPORTED, ConnectionStateMachine.classifyBlockedReason(GatewayHttpException(426)))
    assertEquals(
      BlockedReason.AUTHENTICATION,
      ConnectionStateMachine.classifyBlockedReason(IllegalStateException("DEVICE_AUTH_DENIED", GatewayHttpException(401))),
    )
    assertEquals(
      BlockedReason.AUTHENTICATION,
      ConnectionStateMachine.classifyBlockedReason(IllegalArgumentException("INVALID_REALTIME_TICKET")),
    )
    assertEquals(
      BlockedReason.UNSUPPORTED,
      ConnectionStateMachine.classifyBlockedReason(IllegalArgumentException("GATEWAY_UPDATE_REQUIRED")),
    )
    assertEquals(BlockedReason.AUTHENTICATION, ConnectionStateMachine.classifyBlockedReason(null, closeCode = 4401))
    assertEquals(BlockedReason.AUTHENTICATION, ConnectionStateMachine.classifyBlockedReason(null, closeCode = 4403))
    assertEquals(BlockedReason.UNSUPPORTED, ConnectionStateMachine.classifyBlockedReason(null, closeCode = 4409))
    assertEquals(BlockedReason.CONFIGURATION, ConnectionStateMachine.classifyBlockedReason(null, closeCode = 4400))
    assertNull(ConnectionStateMachine.classifyBlockedReason(GatewayHttpException(503), closeCode = 1006))
  }

  @Test
  fun atomicTopicCursorRegistryEnforcesOwnerGenerationAndMonotonicCursor() {
    val registry = AtomicTopicCursorRegistry()
    val gen1 = registry.subscribe("run:r1", afterSeq = 0L)
    assertEquals(SubscriptionSyncState.SYNCHRONIZING, registry.snapshot("run:r1")?.syncState)

    assertTrue(registry.markSubscribed("run:r1", cursor = 5L, ownerGeneration = gen1))
    assertEquals(SubscriptionSyncState.LIVE, registry.snapshot("run:r1")?.syncState)
    assertEquals(5L, registry.snapshot("run:r1")?.cursor)

    // Non-advancing seq rejected.
    assertFalse(registry.commit("run:r1", seq = 5L, ownerGeneration = gen1))
    assertFalse(registry.commit("run:r1", seq = 4L, ownerGeneration = gen1))
    assertTrue(registry.commit("run:r1", seq = 6L, ownerGeneration = gen1))
    assertEquals(6L, registry.snapshot("run:r1")?.cursor)

    // Superseding owner blocks stale commit.
    val gen2 = registry.subscribe("run:r1", afterSeq = 0L)
    assertFalse(registry.commit("run:r1", seq = 7L, ownerGeneration = gen1))
    assertTrue(registry.commit("run:r1", seq = 1L, ownerGeneration = gen2))
    assertEquals(1L, registry.snapshot("run:r1")?.cursor)

    // Error & gap transition without losing topic record.
    assertTrue(registry.markError("run:r1", "FORBIDDEN_TOPIC", hasCachedData = true, ownerGeneration = gen2))
    assertEquals(SubscriptionSyncState.CACHED, registry.snapshot("run:r1")?.syncState)
    assertEquals("FORBIDDEN_TOPIC", registry.snapshot("run:r1")?.lastError)

    registry.unsubscribe("run:r1")
    assertFalse(registry.commit("run:r1", seq = 2L, ownerGeneration = gen2))
    assertFalse(registry.markSubscribed("run:r1", cursor = 50L))
    assertNull(registry.snapshot("run:r1"))
  }

  @Test
  fun markSubscribedRejectsUnsubscribedUnknownAndStaleOwnerTopics() {
    val registry = AtomicTopicCursorRegistry()

    assertFalse(registry.markSubscribed("run:never-subscribed", cursor = 10L))
    assertNull(registry.snapshot("run:never-subscribed"))

    val gen1 = registry.subscribe("run:r1", afterSeq = 0L)
    registry.unsubscribe("run:r1")
    assertFalse(registry.markSubscribed("run:r1", cursor = 50L))
    assertFalse(registry.markSubscribed("run:r1", cursor = 50L, ownerGeneration = gen1))
    assertNull(registry.snapshot("run:r1"))

    val gen2 = registry.subscribe("run:r1", afterSeq = 5L)
    val gen3 = registry.subscribe("run:r1", afterSeq = 0L)
    assertFalse(registry.markSubscribed("run:r1", cursor = 99L, ownerGeneration = gen2))
    assertEquals(SubscriptionSyncState.SYNCHRONIZING, registry.snapshot("run:r1")?.syncState)
    assertEquals(0L, registry.snapshot("run:r1")?.cursor)
    assertTrue(registry.markSubscribed("run:r1", cursor = 12L, ownerGeneration = gen3))
    assertEquals(SubscriptionSyncState.LIVE, registry.snapshot("run:r1")?.syncState)
    assertEquals(12L, registry.snapshot("run:r1")?.cursor)
  }
}
