package ai.xopc.mobile.gateway

import java.io.IOException
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RealtimeClientStateMachineTest {
  private class FakeWebSocket(
    private val request: Request,
    private val listener: WebSocketListener,
  ) : WebSocket {
    val sentFrames = CopyOnWriteArrayList<JSONObject>()
    @Volatile var closed = false
    @Volatile var closeCode: Int? = null
    @Volatile var closeReason: String? = null
    private var peerClose: Pair<Int, String>? = null

    override fun request(): Request = request
    override fun queueSize(): Long = 0L
    override fun send(text: String): Boolean {
      if (closed) return false
      sentFrames.add(JSONObject(text))
      return true
    }
    override fun send(bytes: ByteString): Boolean = !closed
    override fun close(code: Int, reason: String?): Boolean {
      if (closed) return false
      closed = true
      closeCode = code
      closeReason = reason
      val (peerCode, peerReason) = peerClose ?: (code to reason.orEmpty())
      listener.onClosed(this, peerCode, peerReason)
      return true
    }
    override fun cancel() {
      closed = true
    }

    fun emitOpen() {
      listener.onOpen(this, mockResponse(request))
    }

    fun emitServerFrame(kind: String, payload: JSONObject) {
      val frame = JSONObject()
        .put("protocolVersion", 2)
        .put("messageId", UUID.randomUUID().toString())
        .put("kind", kind)
        .put("sentAt", 1000L)
        .put("payload", payload)
      listener.onMessage(this, frame.toString())
    }

    fun emitReady(
      endpointId: String = "android:dev-1",
      foregroundTimeoutMs: Long = 45_000L,
      backgroundTimeoutMs: Long = 120_000L,
    ) {
      emitServerFrame(
        "realtime.ready",
        JSONObject()
          .put("connectionId", UUID.randomUUID().toString())
          .put("heartbeatIntervalMs", 15_000)
          .put("heartbeatTimeoutMs", foregroundTimeoutMs)
          .put("backgroundHeartbeatTimeoutMs", backgroundTimeoutMs)
          .put("negotiatedCapabilities", JSONArray().put("endpoint.tools.v3"))
          .put(
            "endpoint",
            JSONObject()
              .put("endpointId", endpointId)
              .put("turnToken", "t".repeat(32)),
          ),
      )
    }

    fun emitPong() {
      emitServerFrame("realtime.pong", JSONObject())
    }

    fun emitSubscribed(topic: String, cursor: Long) {
      emitServerFrame("realtime.subscribed", JSONObject().put("topic", topic).put("cursor", cursor))
    }

    fun emitError(code: String, message: String, topic: String? = null) {
      val payload = JSONObject().put("code", code).put("message", message)
      if (topic != null) payload.put("topic", topic)
      emitServerFrame("realtime.error", payload)
    }

    fun emitGap(topic: String, requestedSeq: Long, earliestSeq: Long, recoverable: Boolean) {
      emitServerFrame(
        "realtime.gap",
        JSONObject()
          .put("topic", topic)
          .put("requestedSeq", requestedSeq)
          .put("earliestSeq", earliestSeq)
          .put("recoverable", recoverable),
      )
    }

    fun emitRunDelta(
      runId: String,
      conversationId: String,
      seq: Long,
      delta: String,
      offset: Int = 0,
      messageId: String = "msg-1",
    ) {
      emitServerFrame(
        "realtime.event",
        JSONObject()
          .put("topic", "run:$runId")
          .put("seq", seq)
          .put("event", "assistant_delta")
          .put(
            "data",
            JSONObject()
              .put("runId", runId)
              .put("conversationId", conversationId)
              .put(
                "payload",
                JSONObject()
                  .put("messageId", messageId)
                  .put("delta", delta)
                  .put("offset", offset),
              ),
          ),
      )
    }

    fun emitSessionInvalidation(seq: Long) {
      emitServerFrame(
        "realtime.event",
        JSONObject()
          .put("topic", "sessions")
          .put("seq", seq)
          .put("event", "session.updated")
          .put("data", JSONObject()),
      )
    }

    fun simulateDrop(code: Int = 1006, reason: String = "drop") {
      closed = true
      listener.onClosed(this, code, reason)
    }

    fun emitClosing(code: Int, reason: String) {
      peerClose = code to reason
      listener.onClosing(this, code, reason)
    }

    fun simulateFailure(t: Throwable = IOException("reset")) {
      closed = true
      listener.onFailure(this, t, null)
    }

    fun countSent(kind: String): Int = sentFrames.count { it.optString("kind") == kind }

    companion object {
      private fun mockResponse(request: Request): Response = Response.Builder()
        .request(request)
        .protocol(okhttp3.Protocol.HTTP_1_1)
        .code(101)
        .message("Switching Protocols")
        .build()
    }
  }

  private class FakeGatewayAdapter(
    var origin: String = "https://gw.xopc.ai",
  ) : RealtimeGatewayAdapter {
    var profile: GatewayProfile? = GatewayProfile(
      gatewayId = "11111111-1111-1111-1111-111111111111",
      name = "Test GW",
      gatewayPublicKey = "pub",
      deviceId = "dev-1",
      routes = listOf(GatewayRoute("r1", "custom-https", origin)),
      activeRouteId = "r1",
    )
    var healthError: Throwable? = null
    var healthCallCount = 0
    var selectBestRouteCalls = 0
    var ticketError: Throwable? = null
    var ticketPayloadOverride: JSONObject? = null
    var compatError: Throwable? = null

    override fun currentProfile(): GatewayProfile? = profile
    override fun selectBestRoute(forceFailover: Boolean): Boolean {
      selectBestRouteCalls++
      return false
    }
    var ticketOrigin: String? = null
    override fun requestWithOrigin(path: String, method: String, body: String, expectedGatewayId: String): RoutedGatewayResponse {
      val route = if (path == "/api/realtime/tickets") ticketOrigin ?: origin else origin
      return RoutedGatewayResponse(route, request(path, method, body, expectedGatewayId))
    }
    override fun connectionProof(origin: String, path: String, ticket: String): String = "proof"
    override fun request(path: String, method: String, body: String, expectedGatewayId: String?): String {
      return when {
        path.startsWith("/api/user-context/environment/") -> error("Unexpected HTTP environment request")
        path == "/api/health" -> {
          healthCallCount++
          healthError?.let { throw it }
          JSONObject().put("ok", true).put("clarificationVersions", JSONArray().put(2)).toString()
        }
        path == "/api/endpoint-tools/compatibility" -> {
          compatError?.let { throw it }
          JSONObject().put("ok", true).put("payload", JSONObject()).toString()
        }
        path == "/api/endpoint-tools/principals" -> {
          JSONObject().put("ok", true).toString()
        }
        path == "/api/realtime/tickets" -> {
          ticketError?.let { throw it }
          val payload = ticketPayloadOverride ?: JSONObject()
            .put("ticket", "t".repeat(40))
            .put(
              "realtime",
              JSONObject()
                .put("minVersion", 2)
                .put("maxVersion", 2)
                .put("capabilities", JSONArray().put("endpoint.tools.v3")),
            )
          JSONObject().put("ok", true).put("payload", payload).toString()
        }
        else -> JSONObject().put("ok", true).toString()
      }
    }
  }

  private class TestHarness(
    scope: TestScope,
    origin: String = "https://gw.xopc.ai",
    var randomValue: Double = 0.0,
  ) {
    val dispatcher = StandardTestDispatcher(scope.testScheduler)
    val gateway = FakeGatewayAdapter(origin)
    val sockets = CopyOnWriteArrayList<FakeWebSocket>()
    val statusLog = CopyOnWriteArrayList<String>()
    val transportLog = CopyOnWriteArrayList<TransportStateSnapshot>()
    val subscriptionLog = CopyOnWriteArrayList<Map<String, TopicSubscriptionState>>()
    var verifiedCount = 0

    val client = RealtimeClient(
      hostGateway = gateway,
      webSocketFactory = WebSocket.Factory { request, listener ->
        FakeWebSocket(request, listener).also { sockets.add(it) }
      },
      deviceTools = null,
      identityPublicKeyDer = { "der" },
      signPayload = { "sig" },
      ioDispatcher = dispatcher,
      clockMs = { scope.testScheduler.currentTime },
      randomUnit = { randomValue },
      isAppForeground = { true },
      cancelDeviceInvocations = {},
      helloTimeoutMs = 5_000L,
    )

    fun start(
      scope: TestScope,
      onRunEvent: (RunStreamEvent) -> Boolean = { true },
      onTopicEventApplied: (String, String, JSONObject?) -> Boolean = { _, _, _ -> true },
      hasCachedData: (String) -> Boolean = { false },
    ) = scope.launch(dispatcher) {
      client.run(
        onState = { statusLog.add(it) },
        onInvalidation = {},
        onRunEvent = onRunEvent,
        onTransportState = { transportLog.add(it) },
        onSubscriptionState = { subscriptionLog.add(it) },
        onConnectionVerified = { verifiedCount++ },
        onTopicEventApplied = onTopicEventApplied,
        hasCachedData = hasCachedData,
      )
    }

    fun latestSocket(): FakeWebSocket = sockets.last()
  }

  @Test
  fun handoffDuringHandshakeKeepsTheSocketIfReadyArrivesWithinGrace() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()
    val socket = h.latestSocket()
    socket.emitOpen()
    h.client.onNetworkChanged(NetworkStatus.ONLINE)
    advanceTimeBy(1_200L)
    socket.emitReady()
    runCurrent()
    advanceTimeBy(2_000L)
    runCurrent()
    assertEquals(TransportPhase.CONNECTED, h.client.transportState().phase)
    assertEquals(1, h.sockets.size)
    assertFalse(socket.closed)
    job.cancel()
  }

  @Test
  fun handoffReplacesStalledHandshakeOnceWithoutWaitingForHelloTimeout() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()
    val stale = h.latestSocket()
    h.client.onNetworkChanged(NetworkStatus.ONLINE)
    advanceTimeBy(1_000L)
    h.client.onNetworkChanged(NetworkStatus.ONLINE)
    advanceTimeBy(500L)
    runCurrent()
    assertTrue(stale.closed)
    assertEquals(2, h.sockets.size)
    stale.emitReady()
    runCurrent()
    assertFalse(h.client.isSocketOpen())
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()
    assertTrue(h.client.isSocketOpen())
    job.cancel()
  }

  @Test
  fun opensWebSocketOnTheTicketRouteWhenBootstrapUsedAnotherRoute() = runTest {
    val h = TestHarness(this)
    h.gateway.ticketOrigin = "https://fallback.example"
    val job = h.start(this)
    runCurrent()
    assertEquals("fallback.example", h.latestSocket().request().url.host)
    job.cancel()
  }

  @Test
  fun replayBurstDrainsInOrderWithoutClosingTheSocket() = runTest {
    val h = TestHarness(this)
    var applied = 0
    val job = h.start(this, onTopicEventApplied = { _, _, _ -> applied++; true })
    runCurrent()
    val socket = h.latestSocket()
    socket.emitOpen()
    socket.emitReady()
    runCurrent()
    // Model the separate OkHttp reader thread while the consumer is temporarily busy.
    val batches = List(4) { CountDownLatch(1) }
    val reader = launch(Dispatchers.IO) {
      for (seq in 1L..256L) {
        socket.emitSessionInvalidation(seq)
        if (seq % 64 == 0L) batches[(seq / 64).toInt() - 1].countDown()
      }
    }
    try {
      for (batch in batches) {
        assertTrue(batch.await(2, TimeUnit.SECONDS))
        runCurrent()
      }
      reader.join()
      assertFalse(socket.closed)
      assertEquals(256, applied)
      assertEquals(256L, h.client.topicState("sessions")?.cursor)
    } finally {
      job.cancel()
      runCurrent()
    }
  }

  @Test
  fun congestionAndHelloTimeoutRecoverWithoutUserIntervention() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()
    val first = h.latestSocket()
    first.emitOpen()
    first.emitReady()
    runCurrent()
    assertEquals(1, h.gateway.healthCallCount)
    first.simulateDrop(4413)
    runCurrent()
    assertEquals(TransportPhase.BACKOFF, h.client.transportState().phase)
    advanceTimeBy(125)
    runCurrent()
    h.latestSocket().emitClosing(4408, "Realtime hello timeout")
    runCurrent()
    advanceTimeBy(2_000)
    runCurrent()
    assertEquals(3, h.sockets.size)
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()
    assertEquals("connected", h.statusLog.last())
    job.cancel()
  }

  @Test
  fun unchangedEnvironmentIsNotReportedAgainOnPong() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()
    val socket = h.latestSocket()
    socket.emitOpen()
    socket.emitReady()
    runCurrent()
    val first = socket.sentFrames.last { it.getString("kind") == "realtime.ping" }
    val settings = first.getJSONObject("payload").getJSONObject("environment")
    assertEquals(1, settings.getInt("sequence"))
    assertTrue(settings.getString("timezone").isNotBlank())
    socket.emitServerFrame("realtime.pong", JSONObject().put("environmentSequence", 1))
    runCurrent()
    repeat(24) {
      advanceTimeBy(15_000)
      runCurrent()
      assertFalse("Disconnected before pong $it: ${socket.closeReason}", socket.closed)
      socket.emitPong()
      runCurrent()
    }
    val pings = socket.sentFrames.filter { it.optString("kind") == "realtime.ping" }
    assertTrue(pings.size > 1)
    assertEquals(1, pings.count { it.getJSONObject("payload").has("environment") })
    assertFalse(socket.closed)
    job.cancel()
  }

  @Test
  fun busySocketStillSendsPresenceAndBackgroundChangesImmediately() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()
    val socket = h.latestSocket()
    socket.emitOpen()
    socket.emitReady()
    runCurrent()
    repeat(15) {
      advanceTimeBy(1_000)
      socket.emitSessionInvalidation(it + 1L)
      runCurrent()
    }
    val pings = socket.sentFrames.filter { it.optString("kind") == "realtime.ping" }
    assertEquals(2, pings.size)
    val ping = pings.last()
    assertEquals(1, ping.getJSONObject("payload").getJSONObject("environment").getInt("sequence"))
    assertEquals("foreground", ping.getJSONObject("payload").getString("availability"))
    h.client.notifyBackground()
    val background = socket.sentFrames.last()
    assertEquals("realtime.ping", background.getString("kind"))
    assertEquals("background", background.getJSONObject("payload").getString("availability"))
    assertFalse(background.getJSONObject("payload").has("environment"))
    job.cancel()
  }

  @Test
  fun backgroundCancelsProbeAndRemoteResumeAcceptsDelayedPong() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()
    val socket = h.latestSocket()
    socket.emitOpen()
    socket.emitReady()
    runCurrent()
    h.client.onWakeup(WakeupReason.APPLICATION_ACTIVE)
    runCurrent()
    h.client.notifyBackground()
    runCurrent()
    assertEquals(0, h.verifiedCount)
    h.client.onWakeup(WakeupReason.APPLICATION_ACTIVE_LONG)
    runCurrent()
    advanceTimeBy(2_000)
    socket.emitPong()
    runCurrent()
    advanceTimeBy(2_000)
    runCurrent()
    assertFalse(socket.closed)
    assertEquals(1, h.sockets.size)
    assertEquals(1, h.verifiedCount)
    job.cancel()
  }

  @Test
  fun acknowledgesGatewayCloseDuringHandshakeAndRecoversAfterRetry() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()

    val first = h.latestSocket()
    first.emitOpen()
    first.emitClosing(4401, "Realtime authentication failed")
    runCurrent()

    assertTrue(first.closed)
    assertEquals(BlockedReason.AUTHENTICATION, h.client.transportState().blockedReason)

    h.client.retryNow()
    runCurrent()
    val replacement = h.latestSocket()
    replacement.emitOpen()
    replacement.emitReady()
    runCurrent()

    assertEquals(2, h.sockets.size)
    assertEquals("connected", h.statusLog.last())
    job.cancel()
  }

  @Test
  fun firstEstablishedSessionLossRetriesIn125To250MsThenBacksOffWithJitter() = runTest {
    val h = TestHarness(this, randomValue = 0.0)
    val job = h.start(this)
    runCurrent()

    assertEquals(1, h.sockets.size)
    val gen1 = h.client.generation()
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()
    assertEquals(TransportPhase.CONNECTED, h.client.transportState().phase)

    // Drop quickly (< 30s): first loss uses 125..250ms (randomValue = 0.0 -> 125ms).
    h.latestSocket().simulateDrop()
    runCurrent()
    val firstBackoff = h.transportLog.last { it.phase == TransportPhase.BACKOFF }
    assertEquals(125L, firstBackoff.retryAtMs!! - testScheduler.currentTime)

    advanceTimeBy(124L)
    runCurrent()
    assertEquals(1, h.sockets.size)

    advanceTimeBy(1L)
    runCurrent()
    assertEquals(2, h.sockets.size)
    assertTrue(h.client.generation() > gen1)

    // Fail before ready (failureCount = 1, randomValue = 1.0 -> ceiling 4_000ms).
    h.randomValue = 1.0
    h.latestSocket().simulateFailure()
    runCurrent()
    val secondBackoff = h.transportLog.last { it.phase == TransportPhase.BACKOFF }
    assertEquals(4_000L, secondBackoff.retryAtMs!! - testScheduler.currentTime)

    job.cancel()
  }

  @Test
  fun backoffResetsOnlyAfter30SecondsContinuousConnectedUptime() = runTest {
    val h = TestHarness(this, randomValue = 0.0)
    val job = h.start(this)
    runCurrent()

    // Attempt 1 connects, drops at 10s (NOT stable -> failureCount becomes 1).
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()
    advanceTimeBy(10_000L)
    h.latestSocket().simulateDrop()
    runCurrent()
    assertEquals(125L, h.transportLog.last { it.phase == TransportPhase.BACKOFF }.retryAtMs!! - testScheduler.currentTime)

    advanceTimeBy(125L)
    runCurrent()

    // Attempt 2 connects, drops at 29s (< 30s -> failureCount is still 1, NOT reset).
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()
    advanceTimeBy(16_000L)
    h.latestSocket().emitPong()
    advanceTimeBy(13_000L)
    h.latestSocket().simulateDrop()
    runCurrent()
    val backoffAt29s = h.transportLog.last { it.phase == TransportPhase.BACKOFF }
    assertEquals(2_000L, backoffAt29s.retryAtMs!! - testScheduler.currentTime)

    advanceTimeBy(2_000L)
    runCurrent()

    // Attempt 3 connects and stays connected >= 30s -> stability reset triggers!
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()
    advanceTimeBy(16_000L)
    h.latestSocket().emitPong()
    advanceTimeBy(14_000L)
    runCurrent()
    h.latestSocket().simulateDrop()
    runCurrent()
    val backoffAfter30s = h.transportLog.last { it.phase == TransportPhase.BACKOFF }
    assertEquals(125L, backoffAfter30s.retryAtMs!! - testScheduler.currentTime)

    job.cancel()
  }

  @Test
  fun parksInBlockedOnAuthAndUpdateErrorsUntilExplicitWakeup() = runTest {
    val h = TestHarness(this)
    h.gateway.compatError = GatewayHttpException(401, "UNAUTHORIZED")
    val job = h.start(this)
    runCurrent()

    assertEquals(TransportPhase.BLOCKED, h.client.transportState().phase)
    assertEquals(BlockedReason.AUTHENTICATION, h.client.transportState().blockedReason)
    assertEquals(0, h.sockets.size)

    // No retry timers fire even after a long wait or APPLICATION_ACTIVE.
    advanceTimeBy(600_000L)
    runCurrent()
    h.client.onWakeup(WakeupReason.APPLICATION_ACTIVE)
    runCurrent()
    assertEquals(TransportPhase.BLOCKED, h.client.transportState().phase)
    assertEquals(0, h.sockets.size)

    // CREDENTIALS_CHANGED wakes BLOCKED and connects.
    h.gateway.compatError = null
    h.client.onWakeup(WakeupReason.CREDENTIALS_CHANGED)
    runCurrent()
    assertEquals(1, h.sockets.size)
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()
    assertEquals(TransportPhase.CONNECTED, h.client.transportState().phase)

    // WS close 4409 parks in BLOCKED(UNSUPPORTED) until RetryNow.
    h.latestSocket().simulateDrop(code = 4409, reason = "upgrade")
    runCurrent()
    assertEquals(TransportPhase.BLOCKED, h.client.transportState().phase)
    assertEquals(BlockedReason.UNSUPPORTED, h.client.transportState().blockedReason)

    advanceTimeBy(600_000L)
    runCurrent()
    assertEquals(1, h.sockets.size)

    h.client.retryNow()
    runCurrent()
    assertEquals(2, h.sockets.size)

    job.cancel()
  }

  @Test
  fun remoteOfflineParksWhileLoopbackOfflineMapsToUnknownAndProbes() = runTest {
    // Remote offline parks without connecting.
    val remote = TestHarness(this, origin = "https://gw.xopc.ai")
    remote.client.onNetworkChanged(NetworkStatus.OFFLINE)
    val remoteJob = remote.start(this)
    runCurrent()
    assertEquals(TransportPhase.OFFLINE, remote.client.transportState().phase)
    assertEquals("network_offline", remote.statusLog.last())
    assertEquals(0, remote.sockets.size)
    remoteJob.cancel()

    // Loopback offline maps to UNKNOWN and connects.
    val loopback = TestHarness(this, origin = "https://127.0.0.1:8443")
    loopback.client.onNetworkChanged(NetworkStatus.OFFLINE)
    val loopbackJob = loopback.start(this)
    runCurrent()
    assertEquals(1, loopback.sockets.size)
    assertEquals(NetworkStatus.UNKNOWN, loopback.client.transportState().network)
    loopback.latestSocket().emitOpen()
    loopback.latestSocket().emitReady()
    runCurrent()
    assertEquals(TransportPhase.CONNECTED, loopback.client.transportState().phase)
    loopbackJob.cancel()
  }

  @Test
  fun applicationActiveProbe15sToleratesOneMissAndReplacesOnSecondMiss() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()

    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()
    val gen1 = h.client.generation()

    // Send APPLICATION_ACTIVE -> sends ping #1, waits 15s, tolerates 1 miss and sends ping #2.
    h.client.onWakeup(WakeupReason.APPLICATION_ACTIVE)
    runCurrent()
    assertEquals(2, h.latestSocket().countSent("realtime.ping"))

    advanceTimeBy(15_000L)
    runCurrent()
    // Still same socket & generation; retry ping sent (alongside optional periodic heartbeat)!
    assertEquals(gen1, h.client.generation())
    assertTrue(h.client.isSocketOpen())
    assertTrue(h.latestSocket().countSent("realtime.ping") >= 3)

    // Pong arrives on retry -> stays connected on same socket!
    h.latestSocket().emitPong()
    runCurrent()
    assertEquals(gen1, h.client.generation())
    assertEquals(1, h.verifiedCount)
    assertEquals(1, h.sockets.size)

    // Now probe again and miss BOTH pings -> replaces socket after 2 * 15s = 30s.
    h.client.onWakeup(WakeupReason.APPLICATION_ACTIVE)
    runCurrent()
    advanceTimeBy(15_000L)
    runCurrent()
    assertEquals(1, h.sockets.size)
    advanceTimeBy(15_000L)
    runCurrent()
    assertEquals(2, h.sockets.size)
    assertTrue(h.client.generation() > gen1)

    job.cancel()
  }

  @Test
  fun replacementNetworkGetsAFreshPingAndDeadline() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()
    val socket = h.latestSocket()
    socket.emitOpen()
    socket.emitReady()
    runCurrent()
    h.client.onNetworkChanged(NetworkStatus.OFFLINE)
    advanceTimeBy(2_400)
    h.client.onNetworkChanged(NetworkStatus.ONLINE)
    advanceTimeBy(1_800)
    assertEquals(3, socket.countSent("realtime.ping"))
    socket.emitPong()
    advanceTimeBy(2_000)
    assertEquals(1, h.verifiedCount)
    assertFalse(socket.closed)
    assertEquals(1, h.sockets.size)
    job.cancel()
  }

  @Test
  fun confirmsMissedForegroundPingAndAcceptsLateTrafficBeforeReplacingSilentSocket() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()
    val socket = h.latestSocket()
    socket.emitOpen()
    socket.emitReady()
    advanceTimeBy(21_000)
    assertEquals(3, socket.countSent("realtime.ping"))
    socket.emitSessionInvalidation(1)
    advanceTimeBy(3_000)
    assertFalse(socket.closed)
    assertEquals(1, h.sockets.size)
    advanceTimeBy(25_000)
    assertTrue(socket.closed)
    assertEquals(2, h.sockets.size)
    job.cancel()
  }

  @Test
  fun remoteLongResumeReplacesUnresponsiveSocketAfterThreeSeconds() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()
    val gen1 = h.client.generation()

    // Host health fails during the probe so silent-socket check doesn't short-circuit before 3000ms.
    h.gateway.healthError = IOException("timeout")
    h.client.onWakeup(WakeupReason.APPLICATION_ACTIVE_LONG)
    runCurrent()
    advanceTimeBy(2_999L)
    runCurrent()
    assertEquals(1, h.sockets.size)
    assertEquals(gen1, h.client.generation())

    // Allow the replacement connection's /api/health to succeed right at the 3000ms timeout.
    h.gateway.healthError = null
    advanceTimeBy(1L)
    runCurrent()
    assertEquals(2, h.sockets.size)
    assertTrue(h.client.generation() > gen1)

    job.cancel()
  }

  @Test
  fun silentSocketCheckReplacesDeadSocketAt500msOnLanAndEnforces2500msFloorOnRemote() = runTest {
    // LAN: replaces at 500ms when /api/health answers and WS has 0 inbound frames.
    val lan = TestHarness(this, origin = "https://192.168.1.10:8443")
    val lanJob = lan.start(this)
    runCurrent()
    lan.latestSocket().emitOpen()
    lan.latestSocket().emitReady()
    runCurrent()

    lan.client.retryNow()
    runCurrent()
    advanceTimeBy(499L)
    runCurrent()
    assertEquals(1, lan.sockets.size)
    advanceTimeBy(1L)
    runCurrent()
    assertEquals(2, lan.sockets.size)
    lanJob.cancel()

    // Remote: enforces 2500ms silence floor even when /api/health answers at 500ms.
    val remote = TestHarness(this, origin = "https://gw.xopc.ai")
    val remoteJob = remote.start(this)
    runCurrent()
    remote.latestSocket().emitOpen()
    remote.latestSocket().emitReady()
    runCurrent()

    remote.client.retryNow()
    runCurrent()
    advanceTimeBy(500L)
    runCurrent()
    assertEquals(1, remote.sockets.size)
    advanceTimeBy(1_999L)
    runCurrent()
    assertEquals(1, remote.sockets.size)
    advanceTimeBy(1L)
    runCurrent()
    assertEquals(2, remote.sockets.size)
    remoteJob.cancel()
  }

  @Test
  fun networkOfflineProbesLiveSocketAndFailedHealthCheckNeverTearsDownHealthySocket() = runTest {
    val h = TestHarness(this, origin = "https://192.168.1.10:8443")
    val job = h.start(this)
    runCurrent()
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()
    val gen1 = h.client.generation()

    // /api/health fails while probing on NetworkChanged(OFFLINE).
    h.gateway.healthError = IOException("health failed")
    h.client.onNetworkChanged(NetworkStatus.OFFLINE)
    runCurrent()
    advanceTimeBy(1_000L)
    runCurrent()
    // Healthy socket is STILL open despite /api/health failure!
    assertEquals(gen1, h.client.generation())
    assertTrue(h.client.isSocketOpen())

    // Pong arrives -> probe succeeds -> healthy socket remains open!
    h.latestSocket().emitPong()
    runCurrent()
    assertEquals(gen1, h.client.generation())
    assertEquals(1, h.sockets.size)
    assertEquals(TransportPhase.CONNECTED, h.client.transportState().phase)

    // HTTP credentials-changed wakeup also leaves healthy WS open.
    h.client.onWakeup(WakeupReason.CREDENTIALS_CHANGED)
    runCurrent()
    assertEquals(gen1, h.client.generation())
    assertEquals(1, h.sockets.size)

    job.cancel()
  }

  @Test
  fun transportConnectedSeparatesFromSubscriptionSyncStateOnSubscribedErrorAndGap() = runTest {
    val h = TestHarness(this)
    val job = h.start(this, hasCachedData = { it == "sessions" })
    runCurrent()
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()

    assertEquals(TransportPhase.CONNECTED, h.client.transportState().phase)
    assertEquals(SubscriptionSyncState.SYNCHRONIZING, h.client.topicState("sessions")?.syncState)

    h.latestSocket().emitSubscribed("sessions", cursor = 12L)
    runCurrent()
    assertEquals(SubscriptionSyncState.LIVE, h.client.topicState("sessions")?.syncState)
    assertEquals(12L, h.client.topicState("sessions")?.cursor)

    // Topic error transitions topic to CACHED without tearing down healthy transport!
    h.latestSocket().emitError("FORBIDDEN_TOPIC", "Topic is not available: sessions", topic = "sessions")
    runCurrent()
    assertEquals(TransportPhase.CONNECTED, h.client.transportState().phase)
    assertEquals("connected", h.statusLog.last())
    assertTrue(h.client.isSocketOpen())
    assertEquals(SubscriptionSyncState.CACHED, h.client.topicState("sessions")?.syncState)
    assertEquals("FORBIDDEN_TOPIC", h.client.topicState("sessions")?.lastError)

    // Unrecoverable gap on run topic without cache transitions to EMPTY while transport stays CONNECTED.
    h.client.watchRun("run-1")
    h.latestSocket().emitSubscribed("run:run-1", cursor = 4L)
    runCurrent()
    assertEquals(SubscriptionSyncState.LIVE, h.client.topicState("run:run-1")?.syncState)

    h.latestSocket().emitGap("run:run-1", requestedSeq = 4L, earliestSeq = 10L, recoverable = false)
    runCurrent()
    assertEquals(TransportPhase.CONNECTED, h.client.transportState().phase)
    assertEquals(SubscriptionSyncState.EMPTY, h.client.topicState("run:run-1")?.syncState)
    assertEquals("REALTIME_GAP", h.client.topicState("run:run-1")?.lastError)

    job.cancel()
  }

  @Test
  fun atomicCursorCommitAdvancesOnlyWhenApplyReturnsTrueForActiveOwner() = runTest {
    var acceptRunEvent = false
    var throwOnRunEvent = false
    var acceptTopicEvent = false
    lateinit var clientRef: RealtimeClient

    val h = TestHarness(this)
    clientRef = h.client
    val job = h.start(
      this,
      onRunEvent = { event ->
        if (throwOnRunEvent) throw IllegalStateException("apply failed")
        if (event.delta == "supersede") {
          clientRef.watchRun("run-other")
        }
        acceptRunEvent
      },
      onTopicEventApplied = { _, _, _ -> acceptTopicEvent },
    )
    runCurrent()
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    h.latestSocket().emitSubscribed("sessions", cursor = 1L)
    h.client.watchRun("run-1")
    h.latestSocket().emitSubscribed("run:run-1", cursor = 1L)
    runCurrent()

    // 1. Parse failure -> does NOT advance cursor.
    h.latestSocket().emitServerFrame(
      "realtime.event",
      JSONObject()
        .put("topic", "run:run-1")
        .put("seq", 2L)
        .put("event", "assistant_delta")
        .put("data", JSONObject().put("runId", "wrong-run").put("conversationId", "c1").put("payload", JSONObject())),
    )
    runCurrent()
    assertEquals(1L, h.client.watchedRunSequence())
    assertEquals(1L, h.client.topicState("run:run-1")?.cursor)

    // 2. onRunEvent returns false -> does NOT advance cursor.
    acceptRunEvent = false
    h.latestSocket().emitRunDelta("run-1", "c1", seq = 2L, delta = "hello")
    runCurrent()
    assertEquals(1L, h.client.watchedRunSequence())
    assertEquals(1L, h.client.topicState("run:run-1")?.cursor)

    // 3. onRunEvent throws -> does NOT advance cursor and keeps socket open.
    throwOnRunEvent = true
    h.latestSocket().emitRunDelta("run-1", "c1", seq = 3L, delta = "boom")
    runCurrent()
    assertEquals(1L, h.client.watchedRunSequence())
    assertEquals(1L, h.client.topicState("run:run-1")?.cursor)
    assertTrue(h.client.isSocketOpen())

    // 4. Superseded subscription generation during onRunEvent -> does NOT advance old or new cursor!
    throwOnRunEvent = false
    acceptRunEvent = true
    h.latestSocket().emitRunDelta("run-1", "c1", seq = 4L, delta = "supersede")
    runCurrent()
    assertEquals(0L, h.client.watchedRunSequence())
    assertEquals(0L, h.client.topicState("run:run-other")?.cursor)

    // 5. Accepted event for active owner commits atomically.
    h.client.watchRun("run-2")
    h.latestSocket().emitSubscribed("run:run-2", cursor = 1L)
    runCurrent()
    h.latestSocket().emitRunDelta("run-2", "c1", seq = 5L, delta = "ok")
    runCurrent()
    assertEquals(5L, h.client.watchedRunSequence())
    assertEquals(5L, h.client.topicState("run:run-2")?.cursor)

    // 6. Sessions topic cursor also respects atomic commit.
    acceptTopicEvent = false
    h.latestSocket().emitSessionInvalidation(seq = 10L)
    runCurrent()
    assertEquals(1L, h.client.topicState("sessions")?.cursor)

    acceptTopicEvent = true
    h.latestSocket().emitSessionInvalidation(seq = 10L)
    runCurrent()
    assertEquals(10L, h.client.topicState("sessions")?.cursor)

    job.cancel()
  }

  @Test
  fun blockedAuthenticationStaysParkedAcrossNetworkChangedOnlineUntilCredentialsChanged() = runTest {
    val h = TestHarness(this)
    h.gateway.compatError = GatewayHttpException(401, "UNAUTHORIZED")
    val job = h.start(this)
    runCurrent()

    assertEquals(TransportPhase.BLOCKED, h.client.transportState().phase)
    assertEquals(BlockedReason.AUTHENTICATION, h.client.transportState().blockedReason)
    assertEquals(0, h.sockets.size)

    // Passive NetworkChanged(ONLINE) updates reported network but keeps BLOCKED(AUTHENTICATION) parked.
    h.gateway.compatError = null
    h.client.onNetworkChanged(NetworkStatus.ONLINE)
    runCurrent()
    advanceTimeBy(60_000L)
    runCurrent()
    assertEquals(TransportPhase.BLOCKED, h.client.transportState().phase)
    assertEquals(BlockedReason.AUTHENTICATION, h.client.transportState().blockedReason)
    assertEquals(NetworkStatus.ONLINE, h.client.transportState().network)
    assertEquals(0, h.sockets.size)

    // CREDENTIALS_CHANGED wakes BLOCKED(AUTHENTICATION) and connects.
    h.client.onWakeup(WakeupReason.CREDENTIALS_CHANGED)
    runCurrent()
    assertEquals(1, h.sockets.size)
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()
    assertEquals(TransportPhase.CONNECTED, h.client.transportState().phase)

    job.cancel()
  }

  @Test
  fun blockedUnsupportedAndConfigurationStayParkedOnCredentialsChanged() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()

    // WS close 4409 -> BLOCKED(UNSUPPORTED).
    h.latestSocket().simulateDrop(code = 4409, reason = "upgrade")
    runCurrent()
    assertEquals(TransportPhase.BLOCKED, h.client.transportState().phase)
    assertEquals(BlockedReason.UNSUPPORTED, h.client.transportState().blockedReason)

    h.client.onWakeup(WakeupReason.CREDENTIALS_CHANGED)
    h.client.onNetworkChanged(NetworkStatus.ONLINE)
    runCurrent()
    assertEquals(TransportPhase.BLOCKED, h.client.transportState().phase)
    assertEquals(BlockedReason.UNSUPPORTED, h.client.transportState().blockedReason)
    assertEquals(1, h.sockets.size)

    // RetryNow clears UNSUPPORTED and connects socket 2.
    h.client.retryNow()
    runCurrent()
    assertEquals(2, h.sockets.size)
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()

    // WS close 4400 -> BLOCKED(CONFIGURATION).
    h.latestSocket().simulateDrop(code = 4400, reason = "bad config")
    runCurrent()
    assertEquals(TransportPhase.BLOCKED, h.client.transportState().phase)
    assertEquals(BlockedReason.CONFIGURATION, h.client.transportState().blockedReason)

    h.client.onWakeup(WakeupReason.CREDENTIALS_CHANGED)
    runCurrent()
    assertEquals(TransportPhase.BLOCKED, h.client.transportState().phase)
    assertEquals(BlockedReason.CONFIGURATION, h.client.transportState().blockedReason)
    assertEquals(2, h.sockets.size)

    job.cancel()
  }

  @Test
  fun applicationActiveEscalatedByNetworkOfflineAndSilentHealth200ReplacesSocket() = runTest {
    val h = TestHarness(this, origin = "https://gw.xopc.ai")
    val job = h.start(this)
    runCurrent()
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()
    val gen1 = h.client.generation()

    // Start APPLICATION_ACTIVE probe, then escalate with NetworkChanged(OFFLINE).
    h.client.onWakeup(WakeupReason.APPLICATION_ACTIVE)
    runCurrent()
    h.client.onNetworkChanged(NetworkStatus.OFFLINE)
    runCurrent()

    // Advance past SILENT_SOCKET_CHECK_AFTER_MS (500ms) + REMOTE_SILENT_SOCKET_AFTER_MS (2500ms).
    advanceTimeBy(2_499L)
    runCurrent()
    assertEquals(1, h.sockets.size)

    advanceTimeBy(1L)
    runCurrent()
    // /api/health returned 200 with 0 WS frames -> SILENT -> replaces socket immediately (not OFFLINE).
    assertEquals(2, h.sockets.size)
    assertTrue(h.client.generation() > gen1)

    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()
    assertEquals(TransportPhase.CONNECTED, h.client.transportState().phase)

    job.cancel()
  }

  @Test
  fun staleSubscribedAfterUnsubscribeDoesNotResurrectZombieTopic() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()
    h.latestSocket().emitOpen()
    h.latestSocket().emitReady()
    runCurrent()

    h.client.watchRun("run-zombie")
    h.client.watchRun(null)
    h.latestSocket().emitSubscribed("run:run-zombie", cursor = 50L)
    runCurrent()

    assertNull(h.client.topicState("run:run-zombie"))

    job.cancel()
  }

  @Test
  fun negotiatesBrowserManagedCapabilityAndEmitsBrowserLiveUpdatedEvents() = runTest {
    val h = TestHarness(this)
    val liveEvents = CopyOnWriteArrayList<JSONObject>()
    val collector = launch(h.dispatcher) {
      h.client.browserLiveUpdates.collect { liveEvents.add(it) }
    }
    val job = h.start(this)
    runCurrent()

    val socket = h.latestSocket()
    socket.emitOpen()
    runCurrent()

    val hello = socket.sentFrames.first { it.optString("kind") == "realtime.hello" }
    val caps = hello.getJSONObject("payload").getJSONArray("capabilities")
    val capSet = (0 until caps.length()).map { caps.getString(it) }.toSet()
    assertTrue("realtime.hello must include browser.preview.v1", "browser.preview.v1" in capSet)
    assertTrue("realtime.hello must include browser.managed.v1", "browser.managed.v1" in capSet)

    socket.emitServerFrame(
      "realtime.ready",
      JSONObject()
        .put("connectionId", UUID.randomUUID().toString())
        .put("heartbeatIntervalMs", 15_000)
        .put("heartbeatTimeoutMs", 45_000L)
        .put("backgroundHeartbeatTimeoutMs", 120_000L)
        .put("negotiatedCapabilities", JSONArray().put("endpoint.tools.v3").put("browser.managed.v1"))
        .put(
          "endpoint",
          JSONObject()
            .put("endpointId", "android:dev-1")
            .put("turnToken", "t".repeat(32)),
        ),
    )
    socket.emitSubscribed("sessions", cursor = 1L)
    runCurrent()

    assertTrue(h.client.isBrowserManagedSupported())
    assertTrue(h.client.isBrowserPreviewSupported())

    socket.emitServerFrame(
      "realtime.event",
      JSONObject()
        .put("topic", "sessions")
        .put("seq", 2L)
        .put("event", "browser.live.updated")
        .put(
          "data",
          JSONObject()
            .put("conversationId", "conv-42")
            .put("available", true)
            .put("mode", "managed")
            .put("status", "needs_user")
            .put("webrtcAvailable", true),
        ),
    )
    runCurrent()

    assertEquals(1, liveEvents.size)
    assertEquals("conv-42", liveEvents[0].getString("conversationId"))
    assertEquals("needs_user", liveEvents[0].getString("status"))
    assertTrue(liveEvents[0].getBoolean("webrtcAvailable"))
    assertEquals(2L, h.client.topicState("sessions")?.cursor)

    collector.cancel()
    job.cancel()
  }

  @Test
  fun foregroundResumeAfterBackgroundLongerThanForegroundTimeoutKeepsHealthySocket() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()

    val socket = h.latestSocket()
    socket.emitOpen()
    socket.emitReady(foregroundTimeoutMs = 45_000L, backgroundTimeoutMs = 120_000L)
    runCurrent()
    assertEquals(TransportPhase.CONNECTED, h.client.transportState().phase)

    h.client.notifyBackground()
    // Stay in background longer than foregroundTimeoutMs (45s), still within backgroundTimeoutMs (120s).
    advanceTimeBy(60_000L)
    runCurrent()
    assertEquals(TransportPhase.CONNECTED, h.client.transportState().phase)
    assertFalse(socket.closed)

    // Returning to foreground must probe instead of immediately killing the socket with REALTIME_HEARTBEAT_TIMEOUT.
    h.client.onWakeup(WakeupReason.APPLICATION_ACTIVE_LONG)
    runCurrent()
    assertFalse("Healthy socket must not be closed before wakeup probe completes", socket.closed)
    assertEquals(1, h.sockets.size)

    socket.emitPong()
    runCurrent()
    assertEquals(TransportPhase.CONNECTED, h.client.transportState().phase)
    assertEquals(1, h.verifiedCount)
    assertEquals(1, h.sockets.size)
    assertFalse(socket.closed)

    job.cancel()
  }

  @Test
  fun establishedSessionFailurePreservesLastErrorUntilReconnected() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()

    val first = h.latestSocket()
    first.emitOpen()
    first.emitReady()
    runCurrent()
    assertNull(h.client.transportState().lastError)

    first.simulateFailure(IOException("peer reset"))
    runCurrent()
    assertEquals(TransportPhase.BACKOFF, h.client.transportState().phase)
    assertEquals("peer reset", h.client.transportState().lastError)

    advanceTimeBy(250L)
    runCurrent()
    val second = h.latestSocket()
    second.emitOpen()
    second.emitReady()
    runCurrent()
    assertEquals(TransportPhase.CONNECTED, h.client.transportState().phase)
    assertNull(h.client.transportState().lastError)

    job.cancel()
  }

  @Test
  fun firstRecoveryDoesNotForceRouteFailoverUntilAnAttemptFails() = runTest {
    val h = TestHarness(this)
    val job = h.start(this)
    runCurrent()

    val first = h.latestSocket()
    first.emitOpen()
    first.emitReady()
    runCurrent()
    assertEquals(0, h.gateway.selectBestRouteCalls)

    // First drop after established session: should try active route /api/health directly without forced failover.
    first.simulateDrop(1006, "transient")
    runCurrent()
    advanceTimeBy(250L)
    runCurrent()
    assertEquals(0, h.gateway.selectBestRouteCalls)

    // Subsequent failure during recovery (failureCount > 0): should trigger forced route failover.
    h.gateway.healthError = IOException("route down")
    h.latestSocket().simulateFailure(IOException("handshake fail"))
    runCurrent()
    advanceTimeBy(4_000L)
    runCurrent()
    assertTrue("Expected forced failover after recovery attempt failed", h.gateway.selectBestRouteCalls >= 1)

    job.cancel()
  }

  @Test
  fun replayBurstYieldsToSiblingCoroutinesOnSameDispatcher() = runTest {
    val h = TestHarness(this)
    var appliedCount = 0
    val job = h.start(this, onTopicEventApplied = { _, _, _ ->
      appliedCount++
      true
    })
    runCurrent()

    val socket = h.latestSocket()
    socket.emitOpen()
    socket.emitReady()
    runCurrent()

    // Queue a burst of replay frames (simulating long-background catch-up).
    repeat(20) { index ->
      socket.emitSessionInvalidation(index + 1L)
    }

    var siblingRanAtCount = -1
    val sibling = launch(h.dispatcher) {
      siblingRanAtCount = appliedCount
    }

    runCurrent()
    assertEquals(20, appliedCount)
    assertTrue(
      "Sibling coroutine on the main dispatcher should run before the entire replay burst drains (ran at $siblingRanAtCount)",
      siblingRanAtCount in 0 until 20,
    )
    sibling.cancel()
    job.cancel()
  }

  @Test
  fun notifyBackgroundDoesNotHoldClientMonitorWhileSendingPing() = runTest {
    var heldLockDuringSend = false
    lateinit var clientRef: RealtimeClient
    val sockets = CopyOnWriteArrayList<FakeWebSocket>()
    val dispatcher = StandardTestDispatcher(testScheduler)
    val customClient = RealtimeClient(
      hostGateway = FakeGatewayAdapter(),
      webSocketFactory = WebSocket.Factory { request, listener ->
        val delegate = FakeWebSocket(request, listener).also { sockets.add(it) }
        object : WebSocket by delegate {
          override fun send(text: String): Boolean {
            if (text.contains("\"background\"") && Thread.holdsLock(clientRef)) {
              heldLockDuringSend = true
            }
            return delegate.send(text)
          }
        }
      },
      identityPublicKeyDer = { "test-pub" },
      signPayload = { "test-sig" },
      ioDispatcher = dispatcher,
      clockMs = { testScheduler.currentTime },
      randomUnit = { 0.5 },
      isAppForeground = { true },
      cancelDeviceInvocations = {},
    )
    clientRef = customClient
    val job = launch(dispatcher) {
      customClient.run(
        onState = {},
        onInvalidation = {},
        onRunEvent = { true },
      )
    }
    runCurrent()

    val socket = sockets.last()
    socket.emitOpen()
    socket.emitReady()
    runCurrent()

    customClient.notifyBackground()
    assertFalse("notifyBackground must not hold RealtimeClient monitor during socket.send", heldLockDuringSend)

    job.cancel()
  }
}
