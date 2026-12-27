package ai.xopc.mobile.gateway

import ai.xopc.mobile.R
import ai.xopc.mobile.ui.main.formatP2pPathSummary
import ai.xopc.mobile.ui.main.p2pPathKindStringRes
import android.content.Context
import java.io.IOException
import java.net.ConnectException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class XopcLinkStabilityTest {
  private val sampleEndpointId = "0123456789abcdef".repeat(4)
  private val samplePeer = P2pLinkInvitation(
    endpointId = sampleEndpointId,
    relayUrl = "https://relay.xopc.ai/",
    discoveryUrl = "https://discovery.xopc.ai/pkarr",
  )
  private val p2pRoute = GatewayRoute("p2p", "p2p", samplePeer.routeOrigin)
  private val httpsRoute = GatewayRoute("public", "xopc-secure-link", "https://gw.xopc.ai")
  private val customHttpsRoute = GatewayRoute("custom", "custom-https", "https://backup.xopc.ai")

  @Test
  fun shouldRaceOnlyWhenP2pIsPreferredAndHttpsFallbackExists() {
    assertTrue(shouldRaceP2pWithFallback(listOf(p2pRoute, httpsRoute)))
    assertFalse(shouldRaceP2pWithFallback(listOf(httpsRoute, p2pRoute)))
    assertFalse(shouldRaceP2pWithFallback(listOf(p2pRoute)))
    assertFalse(shouldRaceP2pWithFallback(listOf(httpsRoute, customHttpsRoute)))
  }

  @Test
  fun orderedCandidateRoutesBreaksStickyHttpsFallbackAndAdaptsStaggerByEnvironment() {
    val autoProfileOnHttps = GatewayProfile(
      gatewayId = "00000000-0000-4000-8000-000000000001",
      name = "Mac",
      gatewayPublicKey = "pk",
      deviceId = "dev-1",
      routes = listOf(httpsRoute, p2pRoute, customHttpsRoute),
      activeRouteId = httpsRoute.id,
      p2pLink = samplePeer,
      pinnedRoute = false,
    )
    assertEquals(
      listOf(p2pRoute, httpsRoute, customHttpsRoute),
      orderedCandidateRoutes(autoProfileOnHttps),
    )

    val pinnedProfileOnHttps = autoProfileOnHttps.copy(pinnedRoute = true)
    assertEquals(
      listOf(httpsRoute, p2pRoute, customHttpsRoute),
      orderedCandidateRoutes(pinnedProfileOnHttps),
    )

    assertTrue(NetworkEnvironment.CELLULAR.happyEyeballsStaggerMs < NetworkEnvironment.WIFI.happyEyeballsStaggerMs)
    assertEquals(1_500L, NetworkEnvironment.WIFI.happyEyeballsStaggerMs)
    assertEquals(700L, NetworkEnvironment.CELLULAR.happyEyeballsStaggerMs)
  }

  @Test
  fun defaultPathChangesIgnoreInitialSnapshotsDuplicatesAndStaleCallbacks() {
    val tracker = DefaultPathTracker<Int>()
    assertTrue(tracker.available(1))
    assertFalse(tracker.updateProperties(1, setOf("ip1", "gateway1")))
    assertFalse(tracker.updateCapabilities(1, setOf(1)))
    assertFalse(tracker.updateProperties(1, setOf("gateway1", "ip1")))
    assertTrue(tracker.updateProperties(1, setOf("ip2", "gateway1")))
    assertTrue(tracker.updateCapabilities(1, setOf(1, -1)))
    assertFalse(tracker.updateCapabilities(1, setOf(1, -1)))
    assertTrue(tracker.available(2))
    assertFalse(tracker.lost(1))
    assertFalse(tracker.updateProperties(1, setOf("ip3")))
    assertFalse(tracker.updateProperties(2, setOf("ip4")))
    assertTrue(tracker.lost(2))
    assertFalse(tracker.updateCapabilities(2, setOf(0)))
  }

  @Test
  fun recoverySupersedesSlowRouteEvaluationAndIgnoresItsLateResult() {
    val gate = RouteEvaluationGate()
    val slow = checkNotNull(gate.begin(recovering = false))
    val recovery = checkNotNull(gate.begin(recovering = true))
    assertFalse(gate.isCurrent(slow))
    gate.finish(slow)
    assertTrue(gate.isCurrent(recovery))
    assertEquals(null, gate.begin(recovering = false))
    gate.invalidate()
    assertFalse(gate.isCurrent(recovery))
    assertNotNull(gate.begin(recovering = false))
  }

  @Test
  fun recoveryShortensOnlyTheFallbackDelay() {
    assertEquals(350L, routeProbeDelayMs(NetworkEnvironment.WIFI.happyEyeballsStaggerMs, true))
    assertEquals(350L, routeProbeDelayMs(NetworkEnvironment.CELLULAR.happyEyeballsStaggerMs, true))
    assertEquals(1_500L, routeProbeDelayMs(NetworkEnvironment.WIFI.happyEyeballsStaggerMs, false))
    assertEquals(40L, routeProbeDelayMs(40L, true))
  }

  @Test
  fun happyEyeballsPrefersFastP2pWithoutTouchingHttpsFallback() {
    val httpsCalled = AtomicBoolean(false)
    val winner = raceRoutesStaggered(
      routes = listOf(p2pRoute, httpsRoute),
      staggerMs = 400L,
    ) { route ->
      if (route.kind == "p2p") {
        "p2p-ok"
      } else {
        httpsCalled.set(true)
        "https-ok"
      }
    }

    assertEquals("p2p-ok", winner)
    assertFalse("HTTPS fallback must not be probed when P2P succeeds before stagger", httpsCalled.get())
  }

  @Test
  fun happyEyeballsFallsBackQuicklyWhenP2pStalls() {
    val p2pInterrupted = CountDownLatch(1)
    val startedAt = System.nanoTime()

    val winner = raceRoutesStaggered(
      routes = listOf(p2pRoute, httpsRoute),
      staggerMs = 80L,
    ) { route ->
      if (route.kind == "p2p") {
        try {
          Thread.sleep(5_000L)
        } catch (interrupted: InterruptedException) {
          p2pInterrupted.countDown()
          throw interrupted
        }
        "p2p-late"
      } else {
        Thread.sleep(15L)
        "https-fast"
      }
    }

    val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt)
    assertEquals("https-fast", winner)
    assertTrue("Fallback should finish well under P2P stall timeout, took ${elapsedMs}ms", elapsedMs < 1_000L)
    assertTrue("Stalled P2P task should be cancelled after HTTPS wins", p2pInterrupted.await(1, TimeUnit.SECONDS))
  }

  @Test
  fun happyEyeballsFallsBackImmediatelyWhenP2pFailsFast() {
    val startedAt = System.nanoTime()
    val winner = raceRoutesStaggered(
      routes = listOf(p2pRoute, httpsRoute),
      staggerMs = 2_000L,
    ) { route ->
      if (route.kind == "p2p") throw ConnectException("Connection refused")
      "https-immediate"
    }

    val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt)
    assertEquals("https-immediate", winner)
    assertTrue("Fast P2P failure must not wait for stagger window, took ${elapsedMs}ms", elapsedMs < 500L)
  }

  @Test
  fun happyEyeballsAllowsSlowP2pToBeatSlowerHttpsAndFallsThroughToThirdRoute() {
    val winner = raceRoutesStaggered(
      routes = listOf(p2pRoute, httpsRoute),
      staggerMs = 40L,
    ) { route ->
      if (route.kind == "p2p") {
        Thread.sleep(100L)
        "p2p-won-race"
      } else {
        Thread.sleep(800L)
        "https-too-slow"
      }
    }
    assertEquals("p2p-won-race", winner)

    val thirdWinner = raceRoutesStaggered(
      routes = listOf(p2pRoute, httpsRoute, customHttpsRoute),
      staggerMs = 40L,
    ) { route ->
      when (route.id) {
        "p2p" -> {
          Thread.sleep(80L)
          throw IOException("p2p failed")
        }
        "public" -> throw IOException("public failed")
        else -> "custom-ok"
      }
    }
    assertEquals("custom-ok", thirdWinner)
  }

  @Test
  fun happyEyeballsPropagatesFatalErrorsImmediately() {
    val fallbackCalled = AtomicBoolean(false)
    val error = assertThrows(GatewayHttpException::class.java) {
      raceRoutesStaggered(
        routes = listOf(p2pRoute, httpsRoute),
        staggerMs = 200L,
        isFatal = { it is GatewayHttpException && it.status in setOf(401, 403) },
      ) { route ->
        if (route.kind == "p2p") throw GatewayHttpException(401)
        fallbackCalled.set(true)
        "unexpected"
      }
    }
    assertEquals(401, error.status)
    assertFalse(fallbackCalled.get())
  }

  @Test
  fun parsesXopcLinkPathSnapshotEnvelopesAndHandlesEdgeCases() {
    val envelope = """
      {
        "ok": true,
        "path": {
          "remote_endpoint_id": "$sampleEndpointId",
          "selected_kind": "direct_ipv6",
          "selected_remote_addr": "[2001:db8::1]:4433",
          "rtt_ms": 23,
          "paths": [
            {"kind": "direct_ipv6", "selected": true, "remote_addr": "[2001:db8::1]:4433", "rtt_ms": 23},
            {"kind": "relay", "selected": false, "remote_addr": "https://relay.xopc.ai/", "rtt_ms": 88}
          ]
        }
      }
    """.trimIndent()

    val parsed = XopcLinkPathSnapshot.parse(envelope)
    assertNotNull(parsed)
    assertEquals(sampleEndpointId, parsed!!.remoteEndpointId)
    assertEquals(XopcLinkPathKind.DIRECT_IPV6, parsed.selectedKind)
    assertEquals("[2001:db8::1]:4433", parsed.selectedRemoteAddr)
    assertEquals(23L, parsed.rttMs)
    assertEquals(2, parsed.paths.size)
    assertEquals(XopcLinkPathKind.DIRECT_IPV6, parsed.paths[0].kind)
    assertTrue(parsed.paths[0].selected)
    assertEquals(XopcLinkPathKind.RELAY, parsed.paths[1].kind)
    assertFalse(parsed.paths[1].selected)
    assertEquals(88L, parsed.paths[1].rttMs)

    val lanBare = XopcLinkPathSnapshot.parse(
      """{"remote_endpoint_id":"$sampleEndpointId","selected_kind":"direct_lan","selected_remote_addr":null,"rtt_ms":null,"paths":[]}""",
    )
    assertNotNull(lanBare)
    assertEquals(XopcLinkPathKind.DIRECT_LAN, lanBare!!.selectedKind)
    assertNull(lanBare.selectedRemoteAddr)
    assertNull(lanBare.rttMs)

    assertEquals(XopcLinkPathKind.DIRECT_IPV4, XopcLinkPathKind.fromWire("direct_ipv4"))
    assertEquals(XopcLinkPathKind.RELAY, XopcLinkPathKind.fromWire("relay"))
    assertEquals(XopcLinkPathKind.UNKNOWN, XopcLinkPathKind.fromWire("something_else"))

    assertNull(XopcLinkPathSnapshot.parse("""{"ok":true,"path":null}"""))
    assertNull(XopcLinkPathSnapshot.parse("""{"ok":false,"error":"closed"}"""))
    assertNull(XopcLinkPathSnapshot.parse("not-json"))
    assertNull(XopcLinkPathSnapshot.parse(null))

    assertEquals(R.string.gateways_p2p_path_lan, p2pPathKindStringRes(XopcLinkPathKind.DIRECT_LAN))
    assertEquals(R.string.gateways_p2p_path_ipv6, p2pPathKindStringRes(XopcLinkPathKind.DIRECT_IPV6))
    assertEquals(R.string.gateways_p2p_path_ipv4, p2pPathKindStringRes(XopcLinkPathKind.DIRECT_IPV4))
    assertEquals(R.string.gateways_p2p_path_relay, p2pPathKindStringRes(XopcLinkPathKind.RELAY))
    assertEquals(R.string.gateways_p2p_path_unknown, p2pPathKindStringRes(XopcLinkPathKind.UNKNOWN))
    assertEquals("IPv6 direct · 23 ms", formatP2pPathSummary("IPv6 direct", 23L))
    assertEquals("Encrypted relay", formatP2pPathSummary("Encrypted relay", null))
  }

  @Test
  fun invalidatePeerProxyUnregistersGuardAndRecreatesProxyOnNextOriginCall() {
    val guardToken = "abcdef0123456789".repeat(4)
    val ensureCalls = AtomicInteger(0)
    val bridge = FakeXopcLinkNativeBridge(
      clientEndpointId = "fedcba9876543210".repeat(4),
      guardToken = guardToken,
      onEnsurePeerProxy = {
        val port = 49152 + ensureCalls.incrementAndGet()
        JSONObject()
          .put("ok", true)
          .put("localBaseUrl", "http://127.0.0.1:$port")
          .toString()
      },
      onPeerPath = { endpointId ->
        JSONObject()
          .put("ok", true)
          .put(
            "path",
            JSONObject()
              .put("remote_endpoint_id", endpointId)
              .put("selected_kind", "direct_lan")
              .put("selected_remote_addr", "192.168.1.5:4433")
              .put("rtt_ms", 4L),
          )
          .toString()
      },
    )

    val transport = XopcLinkTransport(
      context = null,
      store = null,
      nativeBridge = bridge,
      secretProvider = { "11".repeat(32) },
    )
    try {
      val firstOrigin = transport.origin(samplePeer)
      assertEquals("http://127.0.0.1:49153", firstOrigin)
      assertEquals(guardToken, XopcLinkLoopback.guard(firstOrigin))
      assertEquals(1, ensureCalls.get())

      // Second call uses cache.
      assertEquals(firstOrigin, transport.origin(samplePeer))
      assertEquals(1, ensureCalls.get())

      // Live peerPath queries native bridge and parses snapshot.
      val snapshot = transport.peerPath(samplePeer)
      assertNotNull(snapshot)
      assertEquals(XopcLinkPathKind.DIRECT_LAN, snapshot!!.selectedKind)
      assertEquals(4L, snapshot.rttMs)

      // Mismatched failedOrigin must not evict an active proxy.
      assertFalse(transport.invalidatePeerProxy(samplePeer, "http://127.0.0.1:40000"))
      assertEquals(guardToken, XopcLinkLoopback.guard(firstOrigin))

      // Matching invalidation clears cache and unregisters guard.
      assertTrue(transport.invalidatePeerProxy(samplePeer, firstOrigin))
      assertNull(XopcLinkLoopback.guard(firstOrigin))

      // Next origin() transparently recreates the loopback proxy on a new port.
      val healedOrigin = transport.origin(samplePeer)
      assertEquals("http://127.0.0.1:49154", healedOrigin)
      assertEquals(guardToken, XopcLinkLoopback.guard(healedOrigin))
      assertEquals(2, ensureCalls.get())

      // 1-arg invalidatePeerProxy(peer) also clears cache and unregisters guard.
      assertTrue(transport.invalidatePeerProxy(samplePeer))
      assertNull(XopcLinkLoopback.guard(healedOrigin))
    } finally {
      transport.close()
    }
  }

  @Test
  fun networkChangedDebouncesBurstAndRunsFollowUpProbe() {
    val probeCount = AtomicInteger(0)
    val firstProbe = CountDownLatch(1)
    val followUpProbe = CountDownLatch(2)
    val bridge = FakeXopcLinkNativeBridge(
      clientEndpointId = "fedcba9876543210".repeat(4),
      guardToken = "0123456789abcdef".repeat(4),
      onNetworkChanged = {
        probeCount.incrementAndGet()
        firstProbe.countDown()
        followUpProbe.countDown()
      },
    )

    val transport = XopcLinkTransport(
      context = null,
      store = null,
      nativeBridge = bridge,
      secretProvider = { "22".repeat(32) },
      debounceMs = 60L,
      followUpDelayMs = 120L,
    )
    try {
      // Boot runtime first.
      transport.endpointId(samplePeer)

      // Fire a burst of 4 rapid network callbacks — should coalesce into 1 debounced + 1 follow-up.
      repeat(4) { transport.scheduleNetworkChanged() }
      assertEquals(0, probeCount.get())

      assertTrue("Debounced probe should fire", firstProbe.await(1, TimeUnit.SECONDS))
      assertTrue("Follow-up probe should fire", followUpProbe.await(1, TimeUnit.SECONDS))
      Thread.sleep(150L)
      assertEquals(2, probeCount.get())

      // Manual reprobeNetwork triggers an immediate synchronous probe + 1 follow-up.
      transport.reprobeNetwork()
      assertEquals(3, probeCount.get())
      val deadline = System.currentTimeMillis() + 1_000L
      while (probeCount.get() < 4 && System.currentTimeMillis() < deadline) {
        Thread.sleep(20L)
      }
      assertEquals(4, probeCount.get())
    } finally {
      transport.close()
    }
  }

  @Test
  fun openVoiceMediaBridgeBindsToActiveRuntimeHandleAndPeerPathHandlesNull() {
    val bridge = FakeXopcLinkNativeBridge(
      clientEndpointId = "fedcba9876543210".repeat(4),
      guardToken = "0123456789abcdef".repeat(4),
      onPeerPath = { null },
    )
    var openedLinkHandle = -1L
    val voiceNative = object : XopcVoiceNativeBridge {
      override fun open(linkHandle: Long, configJson: String, output: Array<String?>): Long {
        openedLinkHandle = linkHandle
        output[0] = JSONObject().put("ok", true).put("datagram", true).put("sessionTag", 77L).toString()
        return 505L
      }
      override fun pushCapture(voiceHandle: Long, streamId: Int, pcm: ShortArray, flags: Int, timestampMs: Int): Int = 0
      override fun pollPlayback(voiceHandle: Long, outPcm: ShortArray, outMeta: Array<String?>): Int = 0
      override fun bargeInFade(voiceHandle: Long, streamId: Int, fadeMs: Int): Int = 0
      override fun updateEpoch(voiceHandle: Long, epoch: Int): Int = 0
      override fun getStats(voiceHandle: Long): String? = null
      override fun close(voiceHandle: Long) {}
    }

    val transport = XopcLinkTransport(
      context = null,
      store = null,
      nativeBridge = bridge,
      secretProvider = { "33".repeat(32) },
    )
    try {
      val media = transport.openVoiceMediaBridge(
        peer = samplePeer,
        config = XopcVoiceOpenConfig(
          peerEndpointId = sampleEndpointId,
          sessionId = "sess-voice-1",
          mediaToken = "m".repeat(32),
        ),
        voiceNativeBridge = voiceNative,
      )
      assertTrue(openedLinkHandle > 0L)
      assertTrue(media.datagram)
      assertEquals(77L, media.sessionTag)
      assertNull(transport.peerPath(samplePeer))
      media.close()
    } finally {
      transport.close()
    }
  }

  private class FakeXopcLinkNativeBridge(
    private val clientEndpointId: String,
    private val guardToken: String,
    private val onEnsurePeerProxy: (String) -> String = {
      JSONObject().put("ok", true).put("localBaseUrl", "http://127.0.0.1:49152").toString()
    },
    private val onPeerPath: (String) -> String? = { """{"ok":true,"path":null}""" },
    private val onNetworkChanged: () -> Unit = {},
  ) : XopcLinkNativeBridge {
    private val nextHandle = AtomicInteger(100)

    override fun start(context: Context?, config: String, output: Array<String?>): Long {
      output[0] = JSONObject()
        .put("ok", true)
        .put("clientEndpointId", clientEndpointId)
        .put("localGuardToken", guardToken)
        .toString()
      return nextHandle.incrementAndGet().toLong()
    }

    override fun ensurePeerProxy(handle: Long, request: String): String = onEnsurePeerProxy(request)

    override fun peerPath(handle: Long, endpointId: String): String? = onPeerPath(endpointId)

    override fun networkChanged(handle: Long) = onNetworkChanged()

    override fun generateSecret(): String = "aa".repeat(32)

    override fun close(handle: Long) = Unit
  }
}
