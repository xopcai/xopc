package ai.xopc.mobile.gateway

import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.trySendBlocking
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.yield
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject

data class SideChatRealtimeEvent(
  val topic: String,
  val event: String,
  val data: JSONObject?,
)

data class TurnClaim(
  val endpointId: String,
  val token: String,
  val supportsClarificationV2: Boolean = false,
) {
  fun json(): JSONObject = JSONObject().put("type", "endpoint").put("endpointId", endpointId).put("token", token)
}

data class LiveExecutionStatus(
  val seq: Int,
  val phase: String,
  val text: String,
  val source: String? = null,
  val ambientText: String? = null,
  val carouselHints: List<String> = emptyList(),
  val ambientHints: List<String> = emptyList(),
  val locale: String? = null,
) {
  companion object {
    fun parse(json: JSONObject?): LiveExecutionStatus? {
      if (json == null) return null
      val text = json.optString("text").trim()
      if (text.isEmpty()) return null
      fun stringList(key: String): List<String> {
        val arr = json.optJSONArray(key) ?: return emptyList()
        return buildList {
          for (i in 0 until arr.length()) {
            val item = arr.optString(i).trim()
            if (item.isNotEmpty()) add(item)
          }
        }
      }
      return LiveExecutionStatus(
        seq = json.optInt("seq", 0),
        phase = json.optString("phase", "thinking").ifBlank { "thinking" },
        text = text,
        source = json.optString("source").trim().takeIf(String::isNotEmpty),
        ambientText = json.optString("ambientText").trim().takeIf(String::isNotEmpty),
        carouselHints = stringList("carouselHints"),
        ambientHints = stringList("ambientHints"),
        locale = json.optString("locale").trim().takeIf(String::isNotEmpty),
      )
    }
  }
}

data class RunStreamUserMessage(
  val clientMessageId: String?,
  val text: String,
  val timestampMs: Long?,
  val steered: Boolean,
  val media: List<ConversationMedia> = emptyList(),
  val transcriptEntryId: String? = null,
  val replyTo: MessageReplyTo? = null,
)

data class RunStreamEvent(
  val runId: String,
  val conversationId: String,
  val type: String,
  val messageId: String?,
  val delta: String?,
  val offset: Int?,
  val presentation: String? = null,
  val status: String? = null,
  val toolCallId: String? = null,
  val toolName: String? = null,
  val toolLabel: String? = null,
  val toolAmbientLabel: String? = null,
  val toolTarget: String? = null,
  val toolDetail: String? = null,
  val toolDurationMs: Long? = null,
  val toolInternal: Boolean = false,
  val stage: String? = null,
  val liveStatus: LiveExecutionStatus? = null,
  val textSurface: String? = null,
  val a2uiSurfaces: List<ChatA2uiSurface> = emptyList(),
  val chatPreviews: List<ChatPreviewSurface> = emptyList(),
  val mcpAppSurfaces: List<ChatMcpAppSurface> = emptyList(),
  val userMessage: RunStreamUserMessage? = null,
  val transcriptEntryId: String? = null,
) {
  companion object {
    fun parseUserMessage(json: JSONObject?): RunStreamUserMessage? {
      if (json == null) return null
      val metadata = json.optJSONObject("metadata")
      val clientMessageId = metadata?.optString("clientMessageId")?.takeIf(String::isNotBlank)
      val transcriptEntryId = json.optString("transcriptEntryId").trim().takeIf(String::isNotEmpty)
      val replyTo = ConversationRepository.parseMessageReplyTo(metadata?.optJSONObject("replyTo"))
      val steered = metadata?.optBoolean("steered", false) == true
      val timestampMs = (json.opt("timestamp") as? Number)?.toLong()
      val contentObj = json.opt("content")
      val text = when (contentObj) {
        is String -> contentObj
        is org.json.JSONArray -> buildString {
          for (i in 0 until contentObj.length()) {
            val part = contentObj.optJSONObject(i) ?: continue
            if (part.optString("type") == "text") {
              val value = part.optString("text")
              if (value.isNotEmpty()) {
                if (isNotEmpty()) append('\n')
                append(value)
              }
            }
          }
        }
        else -> ""
      }
      val media = (
        ConversationRepository.parseMessageMedia(json.optJSONArray("media")) +
          ConversationRepository.parseMessageMedia(json.optJSONArray("attachments"))
        ).distinctBy { it.uri.ifBlank { it.fileId ?: it.workspaceRelativePath ?: it.id } }
      return RunStreamUserMessage(
        clientMessageId = clientMessageId,
        text = text,
        timestampMs = timestampMs,
        steered = steered,
        media = media,
        transcriptEntryId = transcriptEntryId,
        replyTo = replyTo,
      )
    }

    fun parse(topic: String, event: String, data: JSONObject): RunStreamEvent? {
      val runId = topic.removePrefix("run:")
      if (!topic.startsWith("run:") || data.optString("runId") != runId) return null
      val conversationId = data.optString("conversationId").takeIf(String::isNotBlank) ?: return null
      if (event !in setOf(
          "run_start", "tool_start", "tool_end", "progress", "user_message",
          "assistant_delta", "assistant_message_end", "clarify_request", "run_end", "error", "ui_surface"
        )) return null
      val payload = data.optJSONObject("payload") ?: if (event == "run_start") JSONObject() else return null
      val activity = payload.optJSONObject("activity")
      return RunStreamEvent(
        runId = runId,
        conversationId = conversationId,
        type = event,
        messageId = (payload.opt("messageId") as? String)?.takeIf(String::isNotBlank),
        delta = (payload.opt("delta") as? String)?.takeIf(String::isNotEmpty),
        offset = (payload.opt("offset") as? Number)?.toInt()?.takeIf { it >= 0 },
        presentation = payload.optString("presentation").takeIf(String::isNotBlank),
        status = payload.optString("status").takeIf { it in setOf("success", "error", "cancelled", "suspended") },
        toolCallId = (payload.opt("toolCallId") as? String)?.takeIf(String::isNotBlank),
        toolName = (payload.opt("toolName") as? String)?.takeIf(String::isNotBlank),
        toolLabel = activity?.optString("label")?.trim()?.takeIf(String::isNotEmpty),
        toolAmbientLabel = activity?.optString("ambientLabel")?.trim()?.takeIf(String::isNotEmpty),
        toolTarget = activity?.optString("target")?.trim()?.takeIf(String::isNotEmpty),
        toolDetail = activity?.optString("detail")?.trim()?.takeIf(String::isNotEmpty),
        toolDurationMs = (activity?.opt("durationMs") as? Number)?.toLong()?.takeIf { it >= 0L },
        toolInternal = activity?.optBoolean("internal", false) == true,
        stage = (payload.opt("stage") as? String)?.takeIf(String::isNotBlank),
        liveStatus = LiveExecutionStatus.parse(payload.optJSONObject("liveStatus")),
        textSurface = (payload.opt("textSurface") as? String)?.takeIf(String::isNotBlank),
        a2uiSurfaces = when (event) {
          "ui_surface" -> listOfNotNull(ChatA2uiSurface.stream(payload))
          "tool_end" -> ChatA2uiSurface.deliveries(payload.optJSONArray("deliveries"))
          else -> emptyList()
        },
        chatPreviews = when (event) {
          "tool_end" -> ChatPreviewSurface.deliveries(payload.optJSONArray("deliveries"))
          else -> emptyList()
        },
        mcpAppSurfaces = when (event) {
          "ui_surface" -> listOfNotNull(ChatMcpAppSurface.stream(payload))
          "tool_end" -> ChatMcpAppSurface.deliveries(payload.optJSONArray("deliveries"))
          else -> emptyList()
        },
        userMessage = if (event == "user_message") parseUserMessage(payload.optJSONObject("message")) else null,
        transcriptEntryId = (payload.opt("transcriptEntryId") as? String)?.trim()?.takeIf(String::isNotEmpty),
      )
    }
  }
}

internal interface RealtimeGatewayAdapter {
  fun currentProfile(): GatewayProfile?
  fun request(path: String, method: String = "GET", body: String = "", expectedGatewayId: String? = null): String
  fun requestWithOrigin(path: String, method: String, body: String, expectedGatewayId: String): RoutedGatewayResponse
  fun raceHealthRoute(expectedGatewayId: String, staggerMs: Long? = null): RoutedGatewayResponse =
    requestWithOrigin("/api/health", "GET", "", expectedGatewayId)
  fun requestOnOrigin(
    origin: String,
    path: String,
    method: String,
    body: String,
    expectedGatewayId: String,
  ): RoutedGatewayResponse = requestWithOrigin(path, method, body, expectedGatewayId)
  fun connectionProof(origin: String, path: String, ticket: String): String
  fun webSocketHeaders(origin: String, path: String, ticket: String): Map<String, String> =
    mapOf("X-Xopc-Proof" to connectionProof(origin, path, ticket))
  fun selectBestRoute(forceFailover: Boolean = false): Boolean = false
  fun resolvePreferredP2pOrigin(expectedGatewayId: String): String? = null
  suspend fun probeRouteHealth(origin: String, expectedGatewayId: String): Boolean {
    request("/api/health", expectedGatewayId = expectedGatewayId)
    return true
  }
}

private class SessionGatewayAdapter(private val gateway: GatewaySession, http: OkHttpClient) : RealtimeGatewayAdapter {
  private val routeHealthHttp = http.newBuilder().withLoopbackNoProxy()
    .followRedirects(false).followSslRedirects(false).build()

  override fun currentProfile(): GatewayProfile? = gateway.currentProfile()
  override fun request(path: String, method: String, body: String, expectedGatewayId: String?): String =
    gateway.request(path, method, body, expectedGatewayId = expectedGatewayId)
  override fun requestWithOrigin(path: String, method: String, body: String, expectedGatewayId: String): RoutedGatewayResponse =
    gateway.requestWithOrigin(path, method, body, expectedGatewayId = expectedGatewayId)
  override fun raceHealthRoute(expectedGatewayId: String, staggerMs: Long?): RoutedGatewayResponse =
    gateway.raceHealthRoute(expectedGatewayId = expectedGatewayId, staggerMs = staggerMs)
  override fun requestOnOrigin(
    origin: String,
    path: String,
    method: String,
    body: String,
    expectedGatewayId: String,
  ): RoutedGatewayResponse =
    gateway.requestOnOrigin(origin, path, method, body, expectedGatewayId = expectedGatewayId)
  override fun connectionProof(origin: String, path: String, ticket: String): String =
    DeviceRequestProof.connection(origin, path, ticket)
  override fun webSocketHeaders(origin: String, path: String, ticket: String): Map<String, String> =
    gateway.webSocketHeaders(origin, path, ticket)

  override fun selectBestRoute(forceFailover: Boolean): Boolean =
    gateway.evaluateBestRoute(gateway.currentNetworkEnvironment(), forceFailover)

  override fun resolvePreferredP2pOrigin(expectedGatewayId: String): String? =
    gateway.resolvePreferredP2pOrigin(expectedGatewayId)

  override suspend fun probeRouteHealth(origin: String, expectedGatewayId: String): Boolean {
    val profile = gateway.currentProfile() ?: return false
    if (profile.gatewayId != expectedGatewayId) return false
    val cloudBearer = if (profile.isCloud) {
      withContext(Dispatchers.IO) { runCatching { gateway.token() }.getOrNull() }
    } else null
    val request = Request.Builder().url("$origin/api/health").apply {
      XopcClientMetadata.apply(this)
      XopcLinkLoopback.guard(origin)?.let { header(XopcLinkLoopback.GUARD_HEADER, it) }
      if (profile.isCloud && !cloudBearer.isNullOrBlank()) {
        header("Authorization", "Bearer $cloudBearer")
      }
    }.build()
    return suspendCancellableCoroutine { continuation ->
      val call = routeHealthHttp.newCall(request)
      call.timeout().timeout(3, TimeUnit.SECONDS)
      continuation.invokeOnCancellation { call.cancel() }
      call.enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) = continuation.resume(false)
        override fun onResponse(call: Call, response: Response) {
          response.use { res ->
            // On Cloud, 503 (cell waking/quiescing) or 401 (token rotation needed) proves the edge is
            // reachable while the silent WebSocket is stale and should be replaced immediately.
            val reachable = res.isSuccessful || (profile.isCloud && res.code in setOf(401, 503))
            continuation.resume(reachable)
          }
        }
      })
    }
  }
}

internal sealed interface RealtimeSignal {
  data class Connect(val recovering: Boolean = false) : RealtimeSignal
  data object Disconnect : RealtimeSignal
  data object RetryNow : RealtimeSignal
  data object MigrateRoute : RealtimeSignal
  data class NetworkChanged(val status: NetworkStatus) : RealtimeSignal
  data class Wakeup(val reason: WakeupReason) : RealtimeSignal
}

/**
 * Single transport retry owner for the gateway realtime WebSocket.
 * Serializes Connect/Disconnect/RetryNow/NetworkChanged/Wakeup signals with a monotonic generation.
 */
internal class RealtimeClient internal constructor(
  private val hostGateway: RealtimeGatewayAdapter,
  private val webSocketFactory: WebSocket.Factory,
  private val deviceTools: DeviceTools? = null,
  private val identityPublicKeyDer: () -> String,
  private val signPayload: (String) -> String,
  private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
  private val clockMs: () -> Long = System::currentTimeMillis,
  private val randomUnit: () -> Double = { kotlin.random.Random.nextDouble() },
  private val isAppForeground: suspend () -> Boolean = {
    withContext(Dispatchers.Main.immediate) { DeviceLocation.isForeground() }
  },
  private val cancelDeviceInvocations: () -> Unit = {
    DeviceLocation.cancelAll()
    DeviceDataTools.cancelAll()
  },
  private val helloTimeoutMs: Long = 10_000L,
) {
  constructor(
    gateway: GatewaySession,
    deviceTools: DeviceTools? = null,
    identity: DeviceIdentity = DeviceIdentity("xopc.gateway.endpoint.p256.v1"),
    http: OkHttpClient = GatewayHttpClients.baseClient,
  ) : this(
    hostGateway = SessionGatewayAdapter(gateway, http),
    webSocketFactory = http,
    deviceTools = deviceTools,
    identityPublicKeyDer = { identity.publicKeyDer() },
    signPayload = { identity.sign(it) },
  )

  private data class BootstrapCache(
    val key: String,
    val supportsDeviceDataTools: Boolean,
    val supportsExtendedTools: Boolean,
    val supportsLocationTools: Boolean,
    val supportsDeviceTools: Boolean,
    val supportsClarificationV2: Boolean,
  )

  private data class StandbySessionHandoff(
    val generation: Long,
    val profile: GatewayProfile,
    val clientId: String,
    val origin: String,
    val bootstrap: BootstrapCache,
    val socket: WebSocket,
    val events: Channel<String>,
    val wsCloseCode: AtomicReference<Int?>,
    val wsFailureError: AtomicReference<Throwable?>,
    val readyPayload: JSONObject,
    val subscribedInHello: Set<String>,
  )

  private sealed interface AttemptResult {
    data object Disconnected : AttemptResult
    data class ReplaceNow(val resetRetry: Boolean, val ignoreOffline: Boolean, val reason: String = "REPLACE") : AttemptResult
    data class HandedOff(val handoff: StandbySessionHandoff) : AttemptResult
    data object NetworkOffline : AttemptResult
    data class Blocked(val reason: BlockedReason, val error: String) : AttemptResult
    data class Failed(val established: Boolean, val connectedForMs: Long, val error: String) : AttemptResult
  }

  private sealed interface HandshakeEvent {
    data class Message(val text: String?) : HandshakeEvent
    data class Signal(val signal: RealtimeSignal) : HandshakeEvent
  }

  private enum class ProbeOutcome {
    ALIVE,
    CANCELLED,
    SILENT,
    TIMED_OUT,
    FAILED,
    DISCONNECTED,
  }

  private sealed interface ProbeRaceEvent {
    data class ProbeCompleted(val probeId: Int, val outcome: ProbeOutcome) : ProbeRaceEvent
    data class SocketSilent(val probeId: Int) : ProbeRaceEvent
    data class TimedOut(val token: Int) : ProbeRaceEvent
  }

  private sealed interface ProbeLoopStep {
    data class Event(val event: ProbeRaceEvent) : ProbeLoopStep
    data class Signal(val signal: RealtimeSignal) : ProbeLoopStep
  }

  private val conversationHistoryEvents = setOf(
    "session.task-result",
    "session.agent-reaction",
    "session.agent-reaction.preference",
  )
  private val unreadAndRunStatusEvents = setOf(
    "session.unread.updated",
    "session.schedule.updated",
    "session.updated",
    "session.created",
    "session.deleted",
    "project.updated",
    "run.started",
    "run.completed",
  )
  private val signals = Channel<RealtimeSignal>(Channel.UNLIMITED)
  private val generationCounter = AtomicLong(0L)
  private val inboundFrames = AtomicLong(0L)
  private val cursorRegistry = AtomicTopicCursorRegistry()

  @Volatile private var currentGeneration: Long = 0L
  @Volatile private var claim: TurnClaim? = null
  @Volatile private var appForeground = true
  @Volatile private var foregroundResumedAtMs = 0L
  @Volatile private var reportedNetwork = NetworkStatus.UNKNOWN
  @Volatile private var activeOrigin: String? = null
  @Volatile private var pendingProbe: CompletableDeferred<ProbeOutcome>? = null
  @Volatile private var bootstrapCache: BootstrapCache? = null
  @Volatile private var transportSnapshot = TransportStateSnapshot()
  @Volatile private var subscriptionObserver: ((Map<String, TopicSubscriptionState>) -> Unit)? = null

  private var watchedRunTopic: String? = null
  private var watchedRunSeq = 0L
  private var readySocket: WebSocket? = null
  private var browserPreviewSupported = false
  private var browserManagedSupported = false
  val browserPreviewMessages = MutableSharedFlow<JSONObject>(extraBufferCapacity = 64)
  val browserLiveUpdates = MutableSharedFlow<JSONObject>(extraBufferCapacity = 64, onBufferOverflow = BufferOverflow.DROP_OLDEST)
  val browserInputFormEvents = MutableSharedFlow<JSONObject>(extraBufferCapacity = 64, onBufferOverflow = BufferOverflow.DROP_OLDEST)
  val browserTakeoverEvents = MutableSharedFlow<JSONObject>(extraBufferCapacity = 64, onBufferOverflow = BufferOverflow.DROP_OLDEST)
  val sideChatEvents = MutableSharedFlow<SideChatRealtimeEvent>(extraBufferCapacity = 128, onBufferOverflow = BufferOverflow.DROP_OLDEST)
  private val extraTopics = mutableSetOf<String>()

  fun subscribeExtraTopic(topic: String) {
    val changed = synchronized(this) {
      if (!extraTopics.add(topic)) return
      cursorRegistry.subscribe(topic, afterSeq = 0L)
      subscribe(readySocket, topic, 0L)
      true
    }
    if (changed) notifySubscriptions()
  }

  fun unsubscribeExtraTopic(topic: String) {
    val changed = synchronized(this) {
      if (!extraTopics.remove(topic)) return
      if (topic != watchedRunTopic) {
        cursorRegistry.unsubscribe(topic)
        readySocket?.send(frame("realtime.unsubscribe", JSONObject().put("topics", JSONArray().put(topic))))
      }
      true
    }
    if (changed) notifySubscriptions()
  }

  fun generation(): Long = currentGeneration
  fun transportState(): TransportStateSnapshot = transportSnapshot
  fun topicState(topic: String): TopicSubscriptionState? = cursorRegistry.snapshot(topic)
  fun subscriptionStates(): Map<String, TopicSubscriptionState> = cursorRegistry.allSnapshots()
  fun watchedRunSequence(): Long = synchronized(this) { watchedRunSeq }
  fun inboundFrameCount(): Long = inboundFrames.get()
  fun isSocketOpen(): Boolean = synchronized(this) { readySocket != null }
  fun isLiveSocketOnP2p(): Boolean = synchronized(this) {
    readySocket == null || activeOrigin?.let(ConnectionStateMachine::isP2pLinkOrigin) == true
  }

  fun clearBootstrapCache() {
    bootstrapCache = null
  }

  fun connect(recovering: Boolean = false) {
    signals.trySend(RealtimeSignal.Connect(recovering))
  }

  fun disconnect() {
    signals.trySend(RealtimeSignal.Disconnect)
  }

  fun retryNow() {
    signals.trySend(RealtimeSignal.RetryNow)
  }

  /** Requests a true Make-Before-Break handoff to the newly promoted P2P route without UI flicker. */
  fun migrateRouteSeamlessly() {
    signals.trySend(RealtimeSignal.MigrateRoute)
  }

  fun onNetworkChanged(status: NetworkStatus) {
    reportedNetwork = status
    signals.trySend(RealtimeSignal.NetworkChanged(status))
  }

  fun onWakeup(reason: WakeupReason) {
    if (reason == WakeupReason.APPLICATION_ACTIVE ||
      reason == WakeupReason.APPLICATION_ACTIVE_PROBE ||
      reason == WakeupReason.APPLICATION_ACTIVE_LONG) {
      appForeground = true
      foregroundResumedAtMs = clockMs()
    }
    logInfo("wakeup reason=$reason fg=$appForeground phase=${transportSnapshot.phase}")
    signals.trySend(RealtimeSignal.Wakeup(reason))
  }

  fun notifyBackground() {
    val (probe, socket) = synchronized(this) {
      appForeground = false
      val pending = pendingProbe
      pendingProbe = null
      pending to readySocket
    }
    probe?.complete(ProbeOutcome.CANCELLED)
    logInfo("background phase=${transportSnapshot.phase} socketOpen=${socket != null}")
    socket?.let { sendPing(it, false) }
  }

  @Synchronized
  fun sendBrowserPreview(payload: JSONObject): Boolean =
    (browserPreviewSupported || browserManagedSupported) && readySocket?.send(frame("browser.preview", payload)) == true

  @Synchronized
  fun isBrowserPreviewSupported(): Boolean = browserPreviewSupported || browserManagedSupported

  @Synchronized
  fun isBrowserManagedSupported(): Boolean = browserManagedSupported

  fun watchRun(runId: String?) {
    val topic = runId?.takeIf(String::isNotBlank)?.let { "run:$it" }
    val changed = synchronized(this) {
      if (topic == watchedRunTopic) return
      watchedRunTopic?.let { old ->
        cursorRegistry.unsubscribe(old)
        readySocket?.send(frame("realtime.unsubscribe", JSONObject().put("topics", JSONArray().put(old))))
      }
      watchedRunTopic = topic
      watchedRunSeq = 0L
      if (topic != null) {
        cursorRegistry.subscribe(topic, afterSeq = 0L)
        subscribe(readySocket, topic, 0L)
      }
      true
    }
    if (changed) notifySubscriptions()
  }

  private fun subscribe(socket: WebSocket?, topic: String, afterSeq: Long?) {
    if (socket == null) return
    val item = JSONObject().put("topic", topic)
    if (topic.startsWith("run:")) item.put("view", "compact")
    if (afterSeq != null) item.put("afterSeq", afterSeq)
    socket.send(frame("realtime.subscribe", JSONObject().put("subscriptions", JSONArray().put(item))))
  }

  fun turnClaim(): TurnClaim = claim ?: throw IllegalStateException("REALTIME_NOT_READY")

  private fun notifySubscriptions() {
    subscriptionObserver?.invoke(cursorRegistry.allSnapshots())
  }

  private fun nextGeneration(): Long {
    val gen = generationCounter.incrementAndGet()
    currentGeneration = gen
    return gen
  }

  private fun activeRouteOriginHint(): String? = activeOrigin ?: runCatching {
    val profile = hostGateway.currentProfile() ?: return@runCatching null
    profile.routes.firstOrNull { it.id == profile.activeRouteId }?.url ?: profile.routes.firstOrNull()?.url
  }.getOrNull()

  private fun resolvedNetwork(): NetworkStatus =
    ConnectionStateMachine.resolveNetworkStatus(reportedNetwork, activeRouteOriginHint())

  private fun emitTransport(
    snapshot: TransportStateSnapshot,
    onTransportState: (TransportStateSnapshot) -> Unit,
  ) {
    transportSnapshot = snapshot
    onTransportState(snapshot)
  }

  suspend fun run(
    onInvalidation: (String) -> Unit,
    onRunEvent: (RunStreamEvent) -> Boolean,
    onTaskResult: (String) -> Unit = { onInvalidation("sessions") },
    onSuggestionChanged: (String?) -> Unit = {},
    recovering: Boolean = false,
    onTransportState: (TransportStateSnapshot) -> Unit = {},
    onSubscriptionState: (Map<String, TopicSubscriptionState>) -> Unit = {},
    onConnectionVerified: () -> Unit = {},
    onTopicEventApplied: (topic: String, event: String, data: JSONObject?) -> Boolean = { _, _, _ -> true },
    hasCachedData: (String) -> Boolean = { false },
  ) {
    subscriptionObserver = onSubscriptionState
    var desired = true
    var failureCount = 0
    var ignoreOffline = false
    var recoveringNow = recovering
    var blockedReason: BlockedReason? = null
    var lastError: String? = null
    var pendingHandoff: StandbySessionHandoff? = null

    fun currentSnapshot(
      phase: TransportPhase,
      stage: ConnectingStage? = null,
      attempt: Int = failureCount,
      retryAtMs: Long? = null,
      isRecovering: Boolean = recoveringNow,
    ) = TransportStateSnapshot(
      desired = desired,
      network = resolvedNetwork(),
      phase = phase,
      stage = stage,
      attempt = attempt,
      failureCount = failureCount,
      generation = currentGeneration,
      blockedReason = blockedReason,
      lastError = lastError,
      retryAtMs = retryAtMs,
      recovering = isRecovering,
    )

    try {
      while (currentCoroutineContext().isActive) {
        if (!desired) {
          failureCount = 0
          blockedReason = null
          lastError = null
          emitTransport(currentSnapshot(TransportPhase.AVAILABLE, attempt = 0, isRecovering = false), onTransportState)
          while (currentCoroutineContext().isActive && !desired) {
            when (val signal = signals.receive()) {
              is RealtimeSignal.Connect -> {
                desired = true
                recoveringNow = signal.recovering
              }
              is RealtimeSignal.RetryNow -> {
                desired = true
                ignoreOffline = true
                recoveringNow = true
              }
              is RealtimeSignal.NetworkChanged -> reportedNetwork = signal.status
              is RealtimeSignal.Wakeup -> {
                if (signal.reason == WakeupReason.APPLICATION_ACTIVE ||
                  signal.reason == WakeupReason.APPLICATION_ACTIVE_PROBE ||
                  signal.reason == WakeupReason.APPLICATION_ACTIVE_LONG) {
                  appForeground = true
                }
              }
              is RealtimeSignal.Disconnect -> desired = false
              is RealtimeSignal.MigrateRoute -> Unit
            }
          }
          continue
        }

        if (blockedReason != null) {
          emitTransport(currentSnapshot(TransportPhase.BLOCKED, attempt = failureCount, isRecovering = false), onTransportState)
          while (currentCoroutineContext().isActive && blockedReason != null) {
            when (val signal = signals.receive()) {
              is RealtimeSignal.Disconnect -> {
                desired = false
                blockedReason = null
                lastError = null
              }
              is RealtimeSignal.RetryNow -> {
                blockedReason = null
                lastError = null
                failureCount = 0
                ignoreOffline = true
                recoveringNow = true
              }
              is RealtimeSignal.Wakeup -> {
                if (signal.reason == WakeupReason.CREDENTIALS_CHANGED &&
                  blockedReason == BlockedReason.AUTHENTICATION) {
                  blockedReason = null
                  lastError = null
                  failureCount = 0
                  recoveringNow = true
                } else if (signal.reason == WakeupReason.APPLICATION_ACTIVE ||
                  signal.reason == WakeupReason.APPLICATION_ACTIVE_PROBE ||
                  signal.reason == WakeupReason.APPLICATION_ACTIVE_LONG) {
                  appForeground = true
                }
              }
              is RealtimeSignal.NetworkChanged -> {
                reportedNetwork = signal.status
                emitTransport(currentSnapshot(TransportPhase.BLOCKED, attempt = failureCount, isRecovering = false), onTransportState)
              }
              is RealtimeSignal.Connect, is RealtimeSignal.MigrateRoute -> Unit
            }
          }
          continue
        }

        val networkNow = resolvedNetwork()
        if (networkNow == NetworkStatus.OFFLINE && !ignoreOffline) {
          emitTransport(currentSnapshot(TransportPhase.OFFLINE, attempt = failureCount + 1, isRecovering = true), onTransportState)
          while (currentCoroutineContext().isActive) {
            val signal = signals.receive()
            var wake = false
            when (signal) {
              is RealtimeSignal.Disconnect -> {
                desired = false
                wake = true
              }
              is RealtimeSignal.RetryNow -> {
                ignoreOffline = true
                failureCount = 0
                recoveringNow = true
                wake = true
              }
              is RealtimeSignal.NetworkChanged -> {
                reportedNetwork = signal.status
                if (resolvedNetwork() != NetworkStatus.OFFLINE) {
                  failureCount = 0
                  recoveringNow = true
                  wake = true
                }
              }
              is RealtimeSignal.Wakeup -> {
                if (signal.reason == WakeupReason.APPLICATION_ACTIVE ||
                  signal.reason == WakeupReason.APPLICATION_ACTIVE_PROBE ||
                  signal.reason == WakeupReason.APPLICATION_ACTIVE_LONG) {
                  appForeground = true
                }
                if (BackoffPolicy.resetsRetryBackoff(signal.reason)) {
                  failureCount = 0
                  if (ConnectionStateMachine.isLoopbackOrigin(activeRouteOriginHint())) {
                    recoveringNow = true
                    wake = true
                  }
                }
              }
              is RealtimeSignal.Connect -> {
                if (resolvedNetwork() != NetworkStatus.OFFLINE) {
                  recoveringNow = signal.recovering
                  wake = true
                }
              }
              is RealtimeSignal.MigrateRoute -> Unit
            }
            if (wake) break
          }
          continue
        }

        val handoff = pendingHandoff
        pendingHandoff = null
        val attemptGen = handoff?.generation ?: nextGeneration()
        val attemptNum = failureCount + 1
        val attemptIgnoreOffline = ignoreOffline
        ignoreOffline = false

        val result = try {
          attemptSession(
            attemptGen = attemptGen,
            attemptNum = attemptNum,
            failureCount = failureCount,
            recovering = recoveringNow,
            ignoreOffline = attemptIgnoreOffline,
            initialHandoff = handoff,
            emitPhase = { phase, stage ->
              if (phase == TransportPhase.CONNECTED) lastError = null
              emitTransport(currentSnapshot(phase, stage, attempt = attemptNum, isRecovering = recoveringNow), onTransportState)
            },
            onStabilityReached = {
              failureCount = 0
            },
            onInvalidation = onInvalidation,
            onRunEvent = onRunEvent,
            onTaskResult = onTaskResult,
            onSuggestionChanged = onSuggestionChanged,
            onConnectionVerified = onConnectionVerified,
            onTopicEventApplied = onTopicEventApplied,
            hasCachedData = hasCachedData,
          )
        } catch (error: CancellationException) {
          throw error
        } catch (error: Exception) {
          cancelDeviceInvocations()
          claim = null
          val blocked = ConnectionStateMachine.classifyBlockedReason(error)
          if (blocked != null) {
            AttemptResult.Blocked(blocked, error.message ?: blocked.name)
          } else {
            AttemptResult.Failed(established = false, connectedForMs = 0L, error = error.message ?: error.javaClass.simpleName)
          }
        }

        when (result) {
          is AttemptResult.Disconnected -> {
            nextGeneration()
            desired = false
            failureCount = 0
            recoveringNow = false
          }
          is AttemptResult.HandedOff -> {
            pendingHandoff = result.handoff
            failureCount = 0
            recoveringNow = false
          }
          is AttemptResult.ReplaceNow -> {
            nextGeneration()
            logInfo("session replace reason=${result.reason} resetRetry=${result.resetRetry} ignoreOffline=${result.ignoreOffline}")
            if (result.resetRetry) failureCount = 0
            ignoreOffline = result.ignoreOffline
            recoveringNow = true
          }
          is AttemptResult.NetworkOffline -> {
            nextGeneration()
            logInfo("session paused: network offline")
            recoveringNow = true
          }
          is AttemptResult.Blocked -> {
            nextGeneration()
            logWarn("session blocked reason=${result.reason} error=${result.error}")
            blockedReason = result.reason
            lastError = result.error
            recoveringNow = false
          }
          is AttemptResult.Failed -> {
            nextGeneration()
            lastError = result.error
            if (result.established && BackoffPolicy.shouldResetOnConnectedDuration(result.connectedForMs)) {
              failureCount = 0
            }
            // Check if resolved network became offline before scheduling backoff timer.
            if (resolvedNetwork() == NetworkStatus.OFFLINE && !attemptIgnoreOffline) {
              logInfo("session failed while network offline error=${result.error}")
              recoveringNow = true
              continue
            }
            val delayMs = BackoffPolicy.computeDelayMs(
              established = result.established,
              failureCount = failureCount,
              randomUnit = randomUnit(),
              foreground = appForeground,
            )
            logWarn("session failed established=${result.established} connectedForMs=${result.connectedForMs} error=${result.error} failureCount=$failureCount delayMs=$delayMs fg=$appForeground")
            failureCount += 1
            recoveringNow = true
            val retryAt = clockMs() + delayMs
            emitTransport(
              currentSnapshot(TransportPhase.BACKOFF, attempt = attemptNum, retryAtMs = retryAt, isRecovering = true),
              onTransportState = onTransportState,
            )
            val deadline = clockMs() + delayMs
            while (currentCoroutineContext().isActive) {
              val remaining = (deadline - clockMs()).coerceAtLeast(0L)
              if (remaining == 0L) break
              val signal = withTimeoutOrNull(remaining) { signals.receive() } ?: break
              var breakBackoff = false
              when (signal) {
                is RealtimeSignal.Disconnect -> {
                  desired = false
                  failureCount = 0
                  recoveringNow = false
                  breakBackoff = true
                }
                is RealtimeSignal.RetryNow -> {
                  failureCount = 0
                  ignoreOffline = true
                  recoveringNow = true
                  breakBackoff = true
                }
                is RealtimeSignal.NetworkChanged -> {
                  reportedNetwork = signal.status
                  if (resolvedNetwork() == NetworkStatus.OFFLINE) {
                    breakBackoff = true
                  } else if (signal.status == NetworkStatus.ONLINE) {
                    failureCount = 0
                    recoveringNow = true
                    breakBackoff = true
                  }
                }
                is RealtimeSignal.Wakeup -> {
                  if (signal.reason == WakeupReason.APPLICATION_ACTIVE ||
                    signal.reason == WakeupReason.APPLICATION_ACTIVE_PROBE ||
                    signal.reason == WakeupReason.APPLICATION_ACTIVE_LONG) {
                    appForeground = true
                  }
                  if (BackoffPolicy.resetsRetryBackoff(signal.reason)) {
                    failureCount = 0
                    recoveringNow = true
                    breakBackoff = true
                  } else if (signal.reason == WakeupReason.CREDENTIALS_CHANGED) {
                    recoveringNow = true
                    breakBackoff = true
                  }
                }
                is RealtimeSignal.Connect, is RealtimeSignal.MigrateRoute -> Unit
              }
              if (breakBackoff) break
            }
          }
        }
      }
    } finally {
      nextGeneration()
      subscriptionObserver = null
      cancelDeviceInvocations()
      claim = null
      synchronized(this) { readySocket = null }
    }
  }

  private suspend fun openStandbyP2pSession(
    profile: GatewayProfile,
    clientId: String,
    displayName: String,
    onBeforeHello: () -> Unit,
  ): StandbySessionHandoff? {
    val p2pOrigin = runInterruptible(ioDispatcher) {
      runCatching { hostGateway.resolvePreferredP2pOrigin(profile.gatewayId) }.getOrNull()
    } ?: return null
    if (!ConnectionStateMachine.isP2pLinkOrigin(p2pOrigin)) return null

    val cacheKey = "${profile.gatewayId}:${profile.deviceId}:$p2pOrigin"
    val bootstrap = bootstrapCache?.takeIf { it.key == cacheKey } ?: run {
      val registration = JSONObject()
        .put("principalId", profile.deviceId)
        .put("displayName", displayName)
        .put("kind", "mobile")
        .put("platform", "android")
        .put("publicKey", identityPublicKeyDer())
      val compatibility = runInterruptible(ioDispatcher) {
        JSONObject(hostGateway.requestOnOrigin(p2pOrigin, "/api/endpoint-tools/compatibility", "GET", "", profile.gatewayId).body)
      }
      val compatPayload = compatibility.optJSONObject("payload")
      val supportsClarificationV2 = bootstrapCache?.supportsClarificationV2 == true
      runInterruptible(ioDispatcher) {
        val registered = JSONObject(
          hostGateway.requestOnOrigin(p2pOrigin, "/api/endpoint-tools/principals", "POST", registration.toString(), profile.gatewayId).body,
        )
        require(registered.optBoolean("ok")) { "ENDPOINT_REGISTRATION_FAILED" }
      }
      BootstrapCache(
        key = cacheKey,
        supportsDeviceDataTools = compatPayload?.optBoolean("mobileDeviceDataToolsV1") == true,
        supportsExtendedTools = compatPayload?.optBoolean("mobileExtendedDeviceDataToolsV1") == true,
        supportsLocationTools = compatPayload?.optBoolean("deviceLocationTasksV1") == true,
        supportsDeviceTools = compatPayload?.optBoolean("deviceStateToolsV1") == true,
        supportsClarificationV2 = supportsClarificationV2,
      ).also { bootstrapCache = it }
    }

    val (origin, ticketBody) = runInterruptible(ioDispatcher) {
      hostGateway.requestOnOrigin(
        p2pOrigin,
        "/api/realtime/tickets",
        "POST",
        JSONObject().put("clientId", clientId).put("protocolVersion", 2).toString(),
        profile.gatewayId,
      )
    }
    val ticketResponse = JSONObject(ticketBody)
    val ticketPayload = ticketResponse.getJSONObject("payload")
    require(
      ticketResponse.optBoolean("ok") &&
        ticketPayload.getJSONObject("realtime").getInt("minVersion") <= 2 &&
        ticketPayload.getJSONObject("realtime").getInt("maxVersion") >= 2,
    ) { "INVALID_REALTIME_TICKET" }

    val endpoint = runInterruptible(ioDispatcher) {
      endpointHello(
        profile.deviceId,
        clientId,
        displayName,
        bootstrap.supportsDeviceTools,
        bootstrap.supportsLocationTools,
        bootstrap.supportsDeviceDataTools,
        bootstrap.supportsExtendedTools,
      )
    }

    val standbyGen = generationCounter.incrementAndGet()
    val standbyEvents = Channel<String>(Channel.BUFFERED)
    val standbyCloseCode = AtomicReference<Int?>(null)
    val standbyFailureError = AtomicReference<Throwable?>(null)
    val standbyOpen = java.util.concurrent.atomic.AtomicBoolean(true)
    val standbyHandingOff = java.util.concurrent.atomic.AtomicBoolean(true)
    val subscribedInHello = AtomicReference<Set<String>>(emptySet())

    val wsHeaders = runInterruptible(ioDispatcher) {
      hostGateway.webSocketHeaders(origin, "/api/realtime/v1/ws", ticketPayload.getString("ticket"))
    }
    val wsRequestBuilder = XopcLinkLoopback.socketRequest(origin, "/api/realtime/v1/ws")
    wsHeaders.forEach { (k, v) -> wsRequestBuilder.header(k, v) }

    val listener = object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        if (!standbyOpen.get()) {
          webSocket.close(1000, "Standby aborted")
          return
        }
        val subscriptions = JSONArray()
        val helloTopics = LinkedHashSet<String>()
        val gatewayCursor = cursorRegistry.snapshot("gateway")?.cursor
        val sessionsCursor = cursorRegistry.snapshot("sessions")?.cursor
        subscriptions.put(JSONObject().put("topic", "gateway").apply {
          gatewayCursor?.takeIf { it > 0L }?.let { put("afterSeq", it) }
        })
        helloTopics.add("gateway")
        subscriptions.put(JSONObject().put("topic", "sessions").apply {
          sessionsCursor?.takeIf { it > 0L }?.let { put("afterSeq", it) }
        })
        helloTopics.add("sessions")
        synchronized(this@RealtimeClient) {
          extraTopics.forEach { topic ->
            if (topic != watchedRunTopic) {
              val cursor = cursorRegistry.snapshot(topic)?.cursor
              subscriptions.put(JSONObject().put("topic", topic).apply {
                cursor?.takeIf { it > 0L }?.let { put("afterSeq", it) }
              })
              helloTopics.add(topic)
            }
          }
        }
        subscribedInHello.set(helloTopics)
        val hello = JSONObject()
          .put("ticket", ticketPayload.getString("ticket"))
          .put("clientId", clientId)
          .put("clientKind", XopcClientMetadata.KIND)
          .put(
            "capabilities",
            JSONArray()
              .put("endpoint.tools.v3")
              .put("mobile.mcp-setup-card.v1")
              .put("browser.preview.v1")
              .put("browser.managed.v1")
              .put("realtime.background-keepalive.v1")
              .put("endpoint.background-tools.v1")
              .put("realtime.direct-auth.v1")
              .put("realtime.chat-commands.v1")
              .put("realtime.catalog-hash.v1"),
          )
          .put("providerCatalogHash", DeviceRequestProof.digest(DeviceToolCatalog.appProviderJson.toByteArray(Charsets.UTF_8)))
          .put("subscriptions", subscriptions)
          .put("endpoint", endpoint)
        onBeforeHello()
        webSocket.send(frame("realtime.hello", hello))
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        if (!standbyHandingOff.get() && standbyGen != currentGeneration) return
        inboundFrames.incrementAndGet()
        synchronized(this@RealtimeClient) {
          if (standbyGen == currentGeneration && readySocket === webSocket) {
            pendingProbe?.complete(ProbeOutcome.ALIVE)
          }
        }
        if (text.length > 4 * 1024 * 1024) {
          webSocket.close(1009, "Frame too large")
          return
        }
        standbyEvents.trySendBlocking(text)
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(1000, null)
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        if (!standbyHandingOff.get() && standbyGen != currentGeneration) return
        standbyCloseCode.set(code)
        if (code == 4401 || code == 4403 || code == 4409) bootstrapCache = null
        synchronized(this@RealtimeClient) {
          if (standbyGen == currentGeneration && readySocket === webSocket) {
            pendingProbe?.complete(ProbeOutcome.FAILED)
          }
        }
        standbyEvents.close()
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        if (!standbyHandingOff.get() && standbyGen != currentGeneration) return
        standbyFailureError.set(t)
        synchronized(this@RealtimeClient) {
          if (standbyGen == currentGeneration && readySocket === webSocket) {
            pendingProbe?.complete(ProbeOutcome.FAILED)
          }
        }
        standbyEvents.close()
      }
    }

    val standbySocket = webSocketFactory.newWebSocket(wsRequestBuilder.build(), listener)
    try {
      val first = withTimeoutOrNull(minOf(helloTimeoutMs, 8_000L)) {
        standbyEvents.receiveCatching().getOrNull()
      } ?: throw IllegalStateException("STANDBY_HELLO_TIMEOUT")
      val ready = JSONObject(first)
      require(ready.getInt("protocolVersion") == 2 && ready.getString("kind") == "realtime.ready") {
        "INVALID_REALTIME_READY"
      }
      val readyPayload = ready.getJSONObject("payload")
      val endpointReady = readyPayload.getJSONObject("endpoint")
      require(endpointReady.getString("endpointId") == clientId && endpointReady.getString("turnToken").length >= 32) {
        "MISSING_ENDPOINT_CLAIM"
      }
      // Atomically advance currentGeneration so old socket callbacks (including 4001) are ignored.
      currentGeneration = standbyGen
      standbyHandingOff.set(false)
      return StandbySessionHandoff(
        generation = standbyGen,
        profile = profile,
        clientId = clientId,
        origin = origin,
        bootstrap = bootstrap,
        socket = standbySocket,
        events = standbyEvents,
        wsCloseCode = standbyCloseCode,
        wsFailureError = standbyFailureError,
        readyPayload = readyPayload,
        subscribedInHello = subscribedInHello.get(),
      )
    } catch (error: Throwable) {
      standbyOpen.set(false)
      standbyHandingOff.set(false)
      standbyEvents.cancel()
      runCatching { standbySocket.cancel() }
      if (error is CancellationException) throw error
      return null
    }
  }

  private suspend fun attemptSession(
    attemptGen: Long,
    attemptNum: Int,
    failureCount: Int,
    recovering: Boolean,
    ignoreOffline: Boolean,
    initialHandoff: StandbySessionHandoff? = null,
    emitPhase: (TransportPhase, ConnectingStage?) -> Unit,
    onStabilityReached: () -> Unit,
    onInvalidation: (String) -> Unit,
    onRunEvent: (RunStreamEvent) -> Boolean,
    onTaskResult: (String) -> Unit,
    onSuggestionChanged: (String?) -> Unit,
    onConnectionVerified: () -> Unit,
    onTopicEventApplied: (String, String, JSONObject?) -> Boolean,
    hasCachedData: (String) -> Boolean,
  ): AttemptResult {
    val profile: GatewayProfile
    val clientId: String
    val displayName = "xopc Android"
    val origin: String
    val bootstrap: BootstrapCache
    val events: Channel<String>
    val wsCloseCode: AtomicReference<Int?>
    val wsFailureError: AtomicReference<Throwable?>
    val socket: WebSocket
    val readyPayload: JSONObject

    if (initialHandoff != null) {
      profile = initialHandoff.profile
      clientId = initialHandoff.clientId
      origin = initialHandoff.origin
      activeOrigin = origin
      bootstrap = initialHandoff.bootstrap
      events = initialHandoff.events
      wsCloseCode = initialHandoff.wsCloseCode
      wsFailureError = initialHandoff.wsFailureError
      socket = initialHandoff.socket
      readyPayload = initialHandoff.readyPayload
    } else {
      emitPhase(TransportPhase.CONNECTING, ConnectingStage.PREPARING)

      profile = hostGateway.currentProfile() ?: return AttemptResult.Blocked(BlockedReason.AUTHENTICATION, "NOT_PAIRED")
      clientId = "android:${profile.deviceId}"
      val (bootstrapOrigin, health) = runInterruptible(ioDispatcher) {
        if (failureCount > 1) {
          runCatching { hostGateway.selectBestRoute(forceFailover = true) }
        }
        hostGateway.raceHealthRoute(profile.gatewayId)
      }
      activeOrigin = bootstrapOrigin
      val cacheKey = "${profile.gatewayId}:${profile.deviceId}:$bootstrapOrigin"
      bootstrap = bootstrapCache?.takeIf { it.key == cacheKey } ?: run {
        val registration = JSONObject()
          .put("principalId", profile.deviceId)
          .put("displayName", displayName)
          .put("kind", "mobile")
          .put("platform", "android")
          .put("publicKey", identityPublicKeyDer())
        val compatibility = runInterruptible(ioDispatcher) {
          JSONObject(hostGateway.requestOnOrigin(bootstrapOrigin, "/api/endpoint-tools/compatibility", "GET", "", profile.gatewayId).body)
        }
        val compatPayload = compatibility.optJSONObject("payload")
        val supportsClarificationV2 = runCatching {
          JSONObject(health).optJSONArray("clarificationVersions")?.let { versions ->
            (0 until versions.length()).any { versions.optInt(it) == 2 }
          } == true
        }.getOrDefault(false)
        runInterruptible(ioDispatcher) {
          val registered = JSONObject(
            hostGateway.requestOnOrigin(bootstrapOrigin, "/api/endpoint-tools/principals", "POST", registration.toString(), profile.gatewayId).body
          )
          require(registered.optBoolean("ok")) { "ENDPOINT_REGISTRATION_FAILED" }
        }
        BootstrapCache(
          key = cacheKey,
          supportsDeviceDataTools = compatPayload?.optBoolean("mobileDeviceDataToolsV1") == true,
          supportsExtendedTools = compatPayload?.optBoolean("mobileExtendedDeviceDataToolsV1") == true,
          supportsLocationTools = compatPayload?.optBoolean("deviceLocationTasksV1") == true,
          supportsDeviceTools = compatPayload?.optBoolean("deviceStateToolsV1") == true,
          supportsClarificationV2 = supportsClarificationV2,
        ).also { bootstrapCache = it }
      }

      // Bind ticket issuance and WebSocket upgrade to the winning Happy Eyeballs origin.
      val (ticketOrigin, ticketBody) = runInterruptible(ioDispatcher) {
        hostGateway.requestOnOrigin(
          bootstrapOrigin,
          "/api/realtime/tickets",
          "POST",
          JSONObject().put("clientId", clientId).put("protocolVersion", 2).toString(),
          profile.gatewayId,
        )
      }
      origin = ticketOrigin
      activeOrigin = origin
      val ticketResponse = JSONObject(ticketBody)
      val ticketPayload = ticketResponse.getJSONObject("payload")
      require(
        ticketResponse.optBoolean("ok") &&
          ticketPayload.getJSONObject("realtime").getInt("minVersion") <= 2 &&
          ticketPayload.getJSONObject("realtime").getInt("maxVersion") >= 2,
      ) { "INVALID_REALTIME_TICKET" }
      val ticketCapabilities = ticketPayload.getJSONObject("realtime").optJSONArray("capabilities") ?: JSONArray()
      require((0 until ticketCapabilities.length()).any { ticketCapabilities.optString(it) == "endpoint.tools.v3" }) {
        "GATEWAY_UPDATE_REQUIRED"
      }

      val endpoint = runInterruptible(ioDispatcher) {
        endpointHello(
          profile.deviceId,
          clientId,
          displayName,
          bootstrap.supportsDeviceTools,
          bootstrap.supportsLocationTools,
          bootstrap.supportsDeviceDataTools,
          bootstrap.supportsExtendedTools,
        )
      }

      // Check any urgent signals before opening WebSocket.
      while (true) {
        val pending = signals.tryReceive().getOrNull() ?: break
        when (pending) {
          is RealtimeSignal.Disconnect -> return AttemptResult.Disconnected
          is RealtimeSignal.RetryNow -> return AttemptResult.ReplaceNow(resetRetry = true, ignoreOffline = true, reason = "RETRY_BEFORE_WS")
          is RealtimeSignal.NetworkChanged -> {
            reportedNetwork = pending.status
            if (ConnectionStateMachine.resolveNetworkStatus(pending.status, origin) == NetworkStatus.OFFLINE && !ignoreOffline) {
              return AttemptResult.NetworkOffline
            }
          }
          is RealtimeSignal.Wakeup -> {
            if (pending.reason == WakeupReason.APPLICATION_ACTIVE ||
              pending.reason == WakeupReason.APPLICATION_ACTIVE_PROBE ||
              pending.reason == WakeupReason.APPLICATION_ACTIVE_LONG) {
              appForeground = true
            }
          }
          is RealtimeSignal.Connect, is RealtimeSignal.MigrateRoute -> Unit
        }
      }

      emitPhase(TransportPhase.CONNECTING, ConnectingStage.OPENING)

      events = Channel(Channel.BUFFERED)
      wsCloseCode = AtomicReference(null)
      wsFailureError = AtomicReference(null)
      val gatewayCursorBefore = cursorRegistry.snapshot("gateway")?.cursor
      val sessionsCursorBefore = cursorRegistry.snapshot("sessions")?.cursor
      cursorRegistry.subscribe("gateway", afterSeq = gatewayCursorBefore)
      cursorRegistry.subscribe("sessions", afterSeq = sessionsCursorBefore)
      notifySubscriptions()

      val listener = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
          if (attemptGen != currentGeneration) {
            webSocket.close(1000, "Stale generation")
            return
          }
          val subscriptions = JSONArray()
            .put(JSONObject().put("topic", "gateway").apply {
              gatewayCursorBefore?.takeIf { it > 0L }?.let { put("afterSeq", it) }
            })
            .put(JSONObject().put("topic", "sessions").apply {
              sessionsCursorBefore?.takeIf { it > 0L }?.let { put("afterSeq", it) }
            })
          val hello = JSONObject()
            .put("ticket", ticketPayload.getString("ticket"))
            .put("clientId", clientId)
            .put("clientKind", XopcClientMetadata.KIND)
            .put(
              "capabilities",
              JSONArray()
                .put("endpoint.tools.v3")
                .put("mobile.mcp-setup-card.v1")
                .put("browser.preview.v1")
                .put("browser.managed.v1")
                .put("realtime.background-keepalive.v1")
                .put("endpoint.background-tools.v1")
                .put("realtime.direct-auth.v1")
                .put("realtime.chat-commands.v1")
                .put("realtime.catalog-hash.v1"),
            )
            .put("providerCatalogHash", DeviceRequestProof.digest(DeviceToolCatalog.appProviderJson.toByteArray(Charsets.UTF_8)))
            .put("subscriptions", subscriptions)
            .put("endpoint", endpoint)
          webSocket.send(frame("realtime.hello", hello))
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
          if (attemptGen != currentGeneration) return
          inboundFrames.incrementAndGet()
          synchronized(this@RealtimeClient) {
            if (attemptGen == currentGeneration && readySocket === webSocket) {
              pendingProbe?.complete(ProbeOutcome.ALIVE)
            }
          }
          if (text.length > 4 * 1024 * 1024) {
            webSocket.close(1009, "Frame too large")
            return
          }
          // Backpressure the OkHttp reader during replay bursts, preserving the bounded queue and order.
          events.trySendBlocking(text)
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
          webSocket.close(1000, null)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
          if (attemptGen != currentGeneration) return
          wsCloseCode.set(code)
          if (code == 4401 || code == 4403 || code == 4409) bootstrapCache = null
          synchronized(this@RealtimeClient) {
            if (attemptGen == currentGeneration && readySocket === webSocket) {
              pendingProbe?.complete(ProbeOutcome.FAILED)
            }
          }
          events.close()
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
          if (attemptGen != currentGeneration) return
          wsFailureError.set(t)
          synchronized(this@RealtimeClient) {
            if (attemptGen == currentGeneration && readySocket === webSocket) {
              pendingProbe?.complete(ProbeOutcome.FAILED)
            }
          }
          events.close()
        }
      }

      val wsHeaders = runInterruptible(ioDispatcher) {
        hostGateway.webSocketHeaders(origin, "/api/realtime/v1/ws", ticketPayload.getString("ticket"))
      }
      val wsRequestBuilder = XopcLinkLoopback.socketRequest(origin, "/api/realtime/v1/ws")
      wsHeaders.forEach { (k, v) -> wsRequestBuilder.header(k, v) }
      socket = webSocketFactory.newWebSocket(
        wsRequestBuilder.build(),
        listener,
      )

      var helloReadyPayload: JSONObject? = null
      var handshakeSucceeded = false
      try {
        emitPhase(TransportPhase.CONNECTING, ConnectingStage.SYNCHRONIZING)
        var helloDeadline = clockMs() + helloTimeoutMs
        var handoff = false
        var first: String? = null
        while (true) {
          val event = withTimeoutOrNull(helloDeadline - clockMs()) {
            select<HandshakeEvent> {
              events.onReceiveCatching { HandshakeEvent.Message(it.getOrNull()) }
              signals.onReceive { HandshakeEvent.Signal(it) }
            }
          }
          when (event) {
            null -> {
              if (handoff) return AttemptResult.ReplaceNow(resetRetry = true, ignoreOffline = false, reason = "HANDOFF_TIMEOUT")
              break
            }
            is HandshakeEvent.Message -> {
              first = event.text
              break
            }
            is HandshakeEvent.Signal -> when (val signal = event.signal) {
              is RealtimeSignal.Disconnect -> return AttemptResult.Disconnected
              is RealtimeSignal.RetryNow -> return AttemptResult.ReplaceNow(resetRetry = true, ignoreOffline = true, reason = "RETRY_DURING_HELLO")
              is RealtimeSignal.NetworkChanged -> {
                reportedNetwork = signal.status
                if (ConnectionStateMachine.resolveNetworkStatus(signal.status, origin) == NetworkStatus.OFFLINE && !ignoreOffline) {
                  return AttemptResult.NetworkOffline
                }
                if (signal.status == NetworkStatus.ONLINE) {
                  // Give a migrating handshake a short chance without extending its original deadline.
                  handoff = true
                  helloDeadline = minOf(helloDeadline, clockMs() + 1_500L)
                }
              }
              is RealtimeSignal.Connect, is RealtimeSignal.Wakeup, is RealtimeSignal.MigrateRoute -> Unit
            }
          }
        }
        if (first == null) {
          val code = wsCloseCode.get()
          val failure = wsFailureError.get()
          val blocked = ConnectionStateMachine.classifyBlockedReason(failure, code)
          if (blocked != null) {
            return AttemptResult.Blocked(blocked, code?.let { "WS_$it" } ?: (failure?.message ?: blocked.name))
          }
          throw IllegalStateException("REALTIME_HELLO_TIMEOUT", failure)
        }
        val ready = JSONObject(first)
        require(ready.getInt("protocolVersion") == 2 && ready.getString("kind") == "realtime.ready") {
          "INVALID_REALTIME_READY"
        }
        helloReadyPayload = ready.getJSONObject("payload")
        handshakeSucceeded = true
      } finally {
        if (!handshakeSucceeded) {
          events.cancel()
          withContext(NonCancellable + ioDispatcher) { runCatching { socket.cancel() } }
        }
      }
      readyPayload = helloReadyPayload!!
    }

    var established = initialHandoff != null
    var connectedAtMs = if (initialHandoff != null) clockMs() else 0L
    var handedOffOut = false
    val handoffInFlight = java.util.concurrent.atomic.AtomicBoolean(false)
    val handoffSettled = AtomicReference<CompletableDeferred<Boolean>?>(null)

    try {
      val foregroundTimeoutMs = readyPayload.optLong("heartbeatTimeoutMs", 45_000L).takeIf { it > 0 } ?: 45_000L
      val backgroundTimeoutMs = readyPayload.optLong("backgroundHeartbeatTimeoutMs", foregroundTimeoutMs).takeIf { it > 0 } ?: foregroundTimeoutMs
      val endpointReady = readyPayload.getJSONObject("endpoint")
      require(endpointReady.getString("endpointId") == clientId && endpointReady.getString("turnToken").length >= 32) {
        "MISSING_ENDPOINT_CLAIM"
      }
      claim = TurnClaim(
        clientId,
        endpointReady.getString("turnToken"),
        bootstrap.supportsClarificationV2,
      )
      synchronized(this) {
        if (attemptGen != currentGeneration) return AttemptResult.Disconnected
        environment = null
        environmentSequence = 0L
        acknowledgedSequence = 0L
        readySocket = socket
        val negotiated = readyPayload.optJSONArray("negotiatedCapabilities") ?: JSONArray()
        val caps = (0 until negotiated.length()).mapTo(HashSet()) { negotiated.optString(it) }
        browserPreviewSupported = "browser.preview.v1" in caps
        browserManagedSupported = "browser.managed.v1" in caps
        watchedRunTopic?.let { topic ->
          val resumeCursor = cursorRegistry.snapshot(topic)?.cursor ?: watchedRunSeq
          cursorRegistry.subscribe(topic, afterSeq = resumeCursor)
          subscribe(socket, topic, resumeCursor)
        }
        val alreadySubscribed = initialHandoff?.subscribedInHello ?: emptySet()
        extraTopics.forEach { topic ->
          if (topic != watchedRunTopic && topic !in alreadySubscribed) {
            val resumeCursor = cursorRegistry.snapshot(topic)?.cursor ?: 0L
            cursorRegistry.subscribe(topic, afterSeq = resumeCursor)
            subscribe(socket, topic, resumeCursor)
          }
        }
      }
      notifySubscriptions()

      established = true
      connectedAtMs = clockMs()
      logInfo("connected gen=$attemptGen handoff=${initialHandoff != null} routeKind=${ConnectionStateMachine.classifyRouteKind(origin)} p2p=${ConnectionStateMachine.isP2pLinkOrigin(origin)} fgTimeoutMs=$foregroundTimeoutMs bgTimeoutMs=$backgroundTimeoutMs")
      if (initialHandoff == null) {
        emitPhase(TransportPhase.CONNECTED, null)
      }
      if (ConnectionStateMachine.isP2pLinkOrigin(origin)) {
        XopcNetBridge.recordP2pPromoted(clockMs())
      }

      if (appForeground && isAppForeground()) sendPing(socket, true)
      val catalogRequired = readyPayload.optBoolean("catalogRequired", true)
      if (deviceTools != null && catalogRequired) {
        socket.send(endpointFrame("provider.catalog.replace", JSONObject(DeviceToolCatalog.appProviderJson)))
      }

      val outcome = coroutineScope {
        val leaseResult = CompletableDeferred<AttemptResult>()

        val stabilityJob = launch {
          delay(BackoffPolicy.BACKOFF_RESET_AFTER_MS)
          if (attemptGen == currentGeneration) onStabilityReached()
        }

        val missedHeartbeat = Channel<Long>(Channel.CONFLATED)
        val eventsJob = launch {
          var providerAccepted = false
          var providerSequence = 0L
          var providerLastReport = 0L
          var lastForeground: Boolean? = null

          suspend fun publishProviderState() {
            if (!providerAccepted) return
            val now = clockMs()
            val foreground = appForeground && isAppForeground()
            if (foreground == lastForeground && now - providerLastReport < 15_000L) return
            providerLastReport = now
            lastForeground = foreground
            socket.send(
              endpointFrame(
                "provider.state.changed",
                JSONObject()
                  .put("localId", DeviceToolCatalog.appProviderId)
                  .put("catalogRevision", 1)
                  .put("sequence", ++providerSequence)
                  .put("validForMs", 30_000)
                  .put("reason", if (foreground) "ready" else "needs_foreground"),
              ),
            )
          }

          var lastReceived = clockMs()
          var lastPingSent = lastReceived
          while (isActive && attemptGen == currentGeneration) {
            publishProviderState()
            val now = clockMs()
            val foreground = appForeground
            val inResumeGrace = foreground && foregroundResumedAtMs > lastReceived &&
              now - foregroundResumedAtMs < foregroundTimeoutMs
            val activeTimeout = if (foreground && !inResumeGrace) {
              foregroundTimeoutMs
            } else {
              maxOf(foregroundTimeoutMs, backgroundTimeoutMs)
            }
            if (pendingProbe == null && now - lastReceived > activeTimeout) {
              leaseResult.complete(
                AttemptResult.Failed(
                  established = true,
                  connectedForMs = now - connectedAtMs,
                  error = "REALTIME_HEARTBEAT_TIMEOUT",
                ),
              )
              break
            }
            val pingInterval = if (foreground) 15_000L else 25_000L
            if (foreground && !inResumeGrace && pendingProbe == null && lastPingSent > lastReceived &&
              now - lastReceived >= 20_000L && now - lastPingSent >= 5_000L) {
              missedHeartbeat.trySend(inboundFrames.get())
            } else if (now - lastPingSent >= pingInterval) {
              lastPingSent = now
              sendPing(socket, foreground)
            }
            val received = withTimeoutOrNull(5_000L) { events.receiveCatching() } ?: continue
            val raw = received.getOrNull()
            if (raw == null) {
              if (handoffInFlight.get()) {
                val settled = withTimeoutOrNull(3_000L) { handoffSettled.get()?.await() } == true
                if (settled || attemptGen != currentGeneration) {
                  break
                }
              }
              val code = wsCloseCode.get()
              val failure = wsFailureError.get()
              val blocked = ConnectionStateMachine.classifyBlockedReason(failure, code)
              if (blocked != null) {
                leaseResult.complete(
                  AttemptResult.Blocked(
                    blocked,
                    code?.let { "WS_$it" } ?: (failure?.message ?: blocked.name),
                  ),
                )
              } else {
                leaseResult.complete(
                  AttemptResult.Failed(
                    established = true,
                    connectedForMs = clockMs() - connectedAtMs,
                    error = failure?.message ?: "REALTIME_DISCONNECTED",
                  ),
                )
              }
              break
            }
            lastReceived = clockMs()
            val message = JSONObject(raw)
            require(message.getInt("protocolVersion") == 2) { "INVALID_REALTIME_FRAME" }
            when (message.getString("kind")) {
              "realtime.pong" -> {
                val rttMs = (clockMs() - lastPingSent).coerceAtLeast(0L)
                if (lastPingSent > 0L && rttMs <= 10_000L) {
                  val currentProf = hostGateway.currentProfile()
                  val socketIsP2p = ConnectionStateMachine.isP2pLinkOrigin(origin)
                  val matchedRouteId = if (socketIsP2p) {
                    currentProf?.routes?.firstOrNull { it.kind == "p2p" }?.id
                  } else {
                    currentProf?.routes?.firstOrNull { it.url == origin }?.id
                      ?: currentProf?.routes?.firstOrNull { it.id == currentProf.activeRouteId && it.kind != "p2p" }?.id
                  }
                  XopcNetBridge.recordRouteOutcome(
                    routeId = matchedRouteId ?: origin,
                    rttMs = rttMs,
                    failed = false,
                    nowMs = clockMs(),
                  )
                }
                synchronized(this@RealtimeClient) {
                  val ack = message.optJSONObject("payload")?.optLong("environmentSequence")
                  if (socket === readySocket && ack == environmentSequence) acknowledgedSequence = ack
                }
              }
              "browser.preview" -> browserPreviewMessages.emit(message.getJSONObject("payload"))
              "endpoint.message" -> {
                val inner = message.getJSONObject("payload")
                require(inner.optInt("protocolVersion") == 3) { "INVALID_ENDPOINT_FRAME" }
                when (inner.getString("type")) {
                  "provider.catalog.ack" -> {
                    val ack = inner.getJSONObject("payload")
                    providerAccepted = ack.optInt("revision") == 1 && ack.optBoolean("accepted")
                  }
                  "tool.invoke" -> {
                    val request = inner.getJSONObject("payload")
                    val appReady = request.optString("toolName").startsWith("provider_mobile_app.") &&
                      providerAccepted && isAppForeground()
                    deviceTools?.invoke(request, appReady) { kind, payload -> socket.send(endpointFrame(kind, payload)) }
                  }
                  "tool.cancel" -> {
                    val id = inner.getJSONObject("payload").getString("invocationId")
                    DeviceLocation.cancel(id)
                    DeviceDataTools.cancel(id)
                    MobileAppToolBridge.cancel(id)
                  }
                }
              }
              "realtime.subscribed" -> {
                val subPayload = message.getJSONObject("payload")
                val topic = subPayload.getString("topic")
                val cursor = subPayload.optLong("cursor", 0L)
                val updated = synchronized(this@RealtimeClient) {
                  val committed = cursorRegistry.markSubscribed(topic, cursor)
                  if (committed && topic == watchedRunTopic) {
                    watchedRunSeq = cursor
                  }
                  committed
                }
                if (updated) notifySubscriptions()
              }
              "realtime.event" -> {
                val payload = message.getJSONObject("payload")
                val topic = payload.getString("topic")
                val seq = payload.optLong("seq", -1L)
                val eventName = payload.getString("event")
                val dataObj = payload.optJSONObject("data")
                val snapshot = synchronized(this@RealtimeClient) { cursorRegistry.snapshot(topic) }
                if (snapshot != null && (seq <= 0L || seq > snapshot.cursor)) {
                  if (topic == "sessions" || topic == "gateway") {
                    val applied = try {
                      if (topic == "sessions" && eventName == "session.next-turn-suggestion.changed") {
                        val conversationId = dataObj?.optString("conversationId").orEmpty()
                        if (conversationId.isNotBlank()) onSuggestionChanged(conversationId)
                      } else if (topic == "sessions" && eventName in conversationHistoryEvents) {
                        val conversationId = dataObj?.optString("conversationId").orEmpty()
                        if (conversationId.isNotBlank()) onTaskResult(conversationId)
                      } else if (topic == "sessions" && eventName in unreadAndRunStatusEvents) {
                        // Handled directly by onTopicEventApplied without full list invalidation spam.
                      } else if (eventName == "browser.live.updated") {
                        if (dataObj != null) browserLiveUpdates.tryEmit(dataObj)
                      } else if (eventName == "browser_input_form") {
                        if (dataObj != null) browserInputFormEvents.tryEmit(dataObj)
                      } else if (eventName == "browser_takeover") {
                        if (dataObj != null) browserTakeoverEvents.tryEmit(dataObj)
                      } else if (
                        eventName == "spaces.layout.updated" ||
                        eventName.startsWith("local_app.") ||
                        eventName == "ui_surface.updated" ||
                        (topic == "gateway" && (eventName == "config.reload" || eventName == "memory.changed"))
                      ) {
                        // Handled directly by onTopicEventApplied without invalidating conversation list.
                      } else {
                        onInvalidation(topic)
                      }
                      onTopicEventApplied(topic, eventName, dataObj)
                    } catch (error: CancellationException) {
                      throw error
                    } catch (_: Throwable) {
                      false
                    }
                    if (applied && seq > 0L && attemptGen == currentGeneration) {
                      synchronized(this@RealtimeClient) {
                        cursorRegistry.commit(topic, seq, snapshot.ownerGeneration)
                      }
                    }
                  } else if (topic in synchronized(this@RealtimeClient) { extraTopics.toSet() } && topic != watchedRunTopic) {
                    if (eventName == "browser_input_form" && dataObj != null) {
                      browserInputFormEvents.tryEmit(dataObj)
                    } else if (eventName == "browser_takeover" && dataObj != null) {
                      browserTakeoverEvents.tryEmit(dataObj)
                    } else {
                      sideChatEvents.tryEmit(SideChatRealtimeEvent(topic = topic, event = eventName, data = dataObj))
                    }
                    if (seq > 0L && attemptGen == currentGeneration) {
                      synchronized(this@RealtimeClient) {
                        cursorRegistry.commit(topic, seq, snapshot.ownerGeneration)
                      }
                    }
                  } else if (topic.startsWith("run:")) {
                    val eligible = synchronized(this@RealtimeClient) {
                      topic == watchedRunTopic && seq > watchedRunSeq && seq > snapshot.cursor
                    }
                    if (eligible) {
                      val parsed = if (dataObj != null) RunStreamEvent.parse(topic, eventName, dataObj) else null
                      if (parsed != null) {
                        val applied = try {
                          onRunEvent(parsed)
                        } catch (error: CancellationException) {
                          throw error
                        } catch (_: Throwable) {
                          false
                        }
                        if (applied && attemptGen == currentGeneration) {
                          synchronized(this@RealtimeClient) {
                            if (topic == watchedRunTopic &&
                              cursorRegistry.commit(topic, seq, snapshot.ownerGeneration)) {
                              watchedRunSeq = seq
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
              "realtime.gap" -> {
                val gap = message.getJSONObject("payload")
                val topic = gap.getString("topic")
                val recoverable = gap.optBoolean("recoverable")
                val cached = hasCachedData(topic)
                synchronized(this@RealtimeClient) {
                  cursorRegistry.markGap(topic, recoverable = recoverable, hasCachedData = cached)
                  if (!recoverable && topic == watchedRunTopic) {
                    watchedRunSeq = 0L
                  }
                }
                notifySubscriptions()
                if (topic == "sessions") onSuggestionChanged(null)
                onInvalidation(topic)
                if (topic.startsWith("run:") && !recoverable) {
                  synchronized(this@RealtimeClient) {
                    if (topic == watchedRunTopic) {
                      subscribe(socket, topic, null)
                    }
                  }
                }
              }
              "realtime.error" -> {
                val errPayload = message.getJSONObject("payload")
                val code = errPayload.optString("code", "REALTIME_ERROR")
                val errMsg = errPayload.optString("message")
                val blocked = ConnectionStateMachine.classifyErrorCode(code)
                if (blocked != null) {
                  leaseResult.complete(AttemptResult.Blocked(blocked, code))
                  break
                }
                val explicitTopic = errPayload.optString("topic").takeIf(String::isNotBlank)
                val inferredTopic = explicitTopic
                  ?: errMsg.substringAfter("Topic is not available: ", "").trim().takeIf(String::isNotBlank)
                  ?: synchronized(this@RealtimeClient) { watchedRunTopic }
                  ?: "sessions"
                synchronized(this@RealtimeClient) {
                  cursorRegistry.markError(inferredTopic, code, hasCachedData = hasCachedData(inferredTopic))
                }
                notifySubscriptions()
              }
            }
            // Yield between frames so replay bursts after long background never starve UI rendering or input.
            yield()
          }
        }

        var handoffJob: Job? = null
        val signalMonitorJob = launch {
          while (isActive && attemptGen == currentGeneration) {
            val signal = select<RealtimeSignal?> {
              signals.onReceive { it }
              missedHeartbeat.onReceive { frames ->
                if (appForeground && frames == inboundFrames.get()) {
                  RealtimeSignal.Wakeup(WakeupReason.APPLICATION_ACTIVE_PROBE)
                } else null
              }
            } ?: continue
            when (signal) {
              is RealtimeSignal.Disconnect -> {
                handoffJob?.cancel()
                leaseResult.complete(AttemptResult.Disconnected)
                break
              }
              is RealtimeSignal.Connect -> Unit
              is RealtimeSignal.MigrateRoute -> {
                if (ConnectionStateMachine.isP2pLinkOrigin(origin) || handoffInFlight.get() || handoffJob?.isActive == true) continue
                val runActive = synchronized(this@RealtimeClient) { watchedRunTopic != null }
                if (runActive) continue
                val settled = CompletableDeferred<Boolean>()
                handoffSettled.set(settled)
                handoffJob = launch {
                  val nextHandoff = try {
                    openStandbyP2pSession(
                      profile = profile,
                      clientId = clientId,
                      displayName = displayName,
                      onBeforeHello = { handoffInFlight.set(true) },
                    )
                  } catch (error: CancellationException) {
                    handoffInFlight.set(false)
                    settled.complete(false)
                    throw error
                  } catch (_: Throwable) {
                    null
                  }
                  if (nextHandoff != null) {
                    handedOffOut = true
                    settled.complete(true)
                    handoffInFlight.set(false)
                    leaseResult.complete(AttemptResult.HandedOff(nextHandoff))
                  } else {
                    handoffInFlight.set(false)
                    settled.complete(false)
                  }
                }
              }
              is RealtimeSignal.RetryNow -> {
                when (
                  probeWithSilentCheck(
                    initialReason = WakeupReason.RETRY_REQUESTED,
                    origin = origin,
                    expectedGatewayId = profile.gatewayId,
                    socket = socket,
                    attemptGen = attemptGen,
                    initialReportedNetwork = reportedNetwork,
                    signalChannel = signals,
                    onNetworkUpdated = { reportedNetwork = it },
                    onAvailabilityUpdated = { appForeground = it },
                  )
                ) {
                  ProbeOutcome.CANCELLED -> continue
                  ProbeOutcome.ALIVE -> onConnectionVerified()
                  ProbeOutcome.DISCONNECTED -> {
                    leaseResult.complete(AttemptResult.Disconnected)
                    break
                  }
                  ProbeOutcome.SILENT, ProbeOutcome.FAILED, ProbeOutcome.TIMED_OUT -> {
                    leaseResult.complete(AttemptResult.ReplaceNow(resetRetry = true, ignoreOffline = true, reason = "RETRY_PROBE_FAILED"))
                    break
                  }
                }
              }
              is RealtimeSignal.NetworkChanged -> {
                reportedNetwork = signal.status
                when (
                  probeWithSilentCheck(
                    initialReason = WakeupReason.NETWORK_CHANGED,
                    origin = origin,
                    expectedGatewayId = profile.gatewayId,
                    socket = socket,
                    attemptGen = attemptGen,
                    initialReportedNetwork = signal.status,
                    signalChannel = signals,
                    onNetworkUpdated = { reportedNetwork = it },
                    onAvailabilityUpdated = { appForeground = it },
                  )
                ) {
                  ProbeOutcome.CANCELLED -> continue
                  ProbeOutcome.ALIVE -> onConnectionVerified()
                  ProbeOutcome.DISCONNECTED -> {
                    leaseResult.complete(AttemptResult.Disconnected)
                    break
                  }
                  ProbeOutcome.SILENT -> {
                    leaseResult.complete(AttemptResult.ReplaceNow(resetRetry = true, ignoreOffline = true, reason = "NETWORK_PROBE_SILENT"))
                    break
                  }
                  ProbeOutcome.FAILED, ProbeOutcome.TIMED_OUT -> {
                    if (ConnectionStateMachine.resolveNetworkStatus(reportedNetwork, origin) == NetworkStatus.OFFLINE) {
                      leaseResult.complete(AttemptResult.NetworkOffline)
                    } else {
                      leaseResult.complete(AttemptResult.ReplaceNow(resetRetry = true, ignoreOffline = false, reason = "NETWORK_PROBE_FAILED"))
                    }
                    break
                  }
                }
              }
              is RealtimeSignal.Wakeup -> {
                if (signal.reason == WakeupReason.CREDENTIALS_CHANGED) {
                  // HTTP token/credential changes never tear down a healthy live WebSocket.
                  continue
                }
                appForeground = true
                when (
                  probeWithSilentCheck(
                    initialReason = signal.reason,
                    origin = origin,
                    expectedGatewayId = profile.gatewayId,
                    socket = socket,
                    attemptGen = attemptGen,
                    initialReportedNetwork = reportedNetwork,
                    signalChannel = signals,
                    onNetworkUpdated = { reportedNetwork = it },
                    onAvailabilityUpdated = { appForeground = it },
                  )
                ) {
                  ProbeOutcome.CANCELLED -> continue
                  ProbeOutcome.ALIVE -> onConnectionVerified()
                  ProbeOutcome.DISCONNECTED -> {
                    leaseResult.complete(AttemptResult.Disconnected)
                    break
                  }
                  ProbeOutcome.SILENT -> {
                    leaseResult.complete(AttemptResult.ReplaceNow(resetRetry = true, ignoreOffline = true, reason = "WAKEUP_PROBE_SILENT"))
                    break
                  }
                  ProbeOutcome.FAILED, ProbeOutcome.TIMED_OUT -> {
                    if (ConnectionStateMachine.resolveNetworkStatus(reportedNetwork, origin) == NetworkStatus.OFFLINE) {
                      leaseResult.complete(AttemptResult.NetworkOffline)
                    } else {
                      leaseResult.complete(AttemptResult.ReplaceNow(resetRetry = true, ignoreOffline = false, reason = "WAKEUP_PROBE_FAILED"))
                    }
                    break
                  }
                }
              }
            }
          }
        }

        val awaited = leaseResult.await()
        handoffJob?.cancel()
        stabilityJob.cancel()
        eventsJob.cancel()
        signalMonitorJob.cancel()
        awaited
      }
      if (outcome is AttemptResult.Failed && established && ConnectionStateMachine.isP2pLinkOrigin(origin)) {
        XopcNetBridge.recordP2pFallback(clockMs())
      }
      return outcome
    } finally {
      if (!handedOffOut) {
        cancelDeviceInvocations()
        claim = null
        val probe = synchronized(this) {
          if (readySocket === socket) readySocket = null
          val pending = pendingProbe
          pendingProbe = null
          pending
        }
        probe?.complete(ProbeOutcome.FAILED)
        if (established) {
          cursorRegistry.markDisconnected(hasCachedData)
          notifySubscriptions()
        }
      } else {
        val probe = synchronized(this) {
          if (readySocket === socket) readySocket = null
          val pending = pendingProbe
          pendingProbe = null
          pending
        }
        probe?.complete(ProbeOutcome.CANCELLED)
      }
      events.cancel()
      withContext(NonCancellable + ioDispatcher) {
        runCatching {
          if (handedOffOut) {
            socket.close(1000, "Route handoff")
          } else if (established) {
            socket.close(1000, "Closing")
          } else {
            socket.cancel()
          }
        }
      }
    }
  }

  private suspend fun probeWithSilentCheck(
    initialReason: WakeupReason,
    origin: String,
    expectedGatewayId: String,
    socket: WebSocket,
    attemptGen: Long,
    initialReportedNetwork: NetworkStatus,
    signalChannel: Channel<RealtimeSignal>,
    onNetworkUpdated: (NetworkStatus) -> Unit,
    onAvailabilityUpdated: (Boolean) -> Unit,
  ): ProbeOutcome {
    val routeKind = ConnectionStateMachine.classifyRouteKind(origin)
    val isP2pLink = ConnectionStateMachine.isP2pLinkOrigin(origin)
    val probeStartedAtMs = clockMs()
    var currentSpec = ProbePlan.specFor(initialReason, routeKind, initialReportedNetwork, isP2pLink) ?: return ProbeOutcome.ALIVE
    var toleratesMiss = currentSpec.toleratesMiss

    val outcome = coroutineScope {
      val raceChannel = Channel<ProbeRaceEvent>(Channel.UNLIMITED)
      var probeId = 0
      var timeoutToken = 0
      var timeoutJob: Job? = null
      var probeAwaiterJob: Job? = null
      var silentJob: Job? = null

      fun scheduleTimeout(deadlineMs: Long) {
        timeoutJob?.cancel()
        val token = ++timeoutToken
        val waitMs = (deadlineMs - clockMs()).coerceAtLeast(0L)
        timeoutJob = launch {
          delay(waitMs)
          raceChannel.trySend(ProbeRaceEvent.TimedOut(token))
        }
      }

      fun startPing(): Boolean {
        val id = ++probeId
        probeAwaiterJob?.cancel()
        val deferred = CompletableDeferred<ProbeOutcome>()
        synchronized(this@RealtimeClient) {
          if (attemptGen != currentGeneration || readySocket !== socket) return false
          pendingProbe?.complete(ProbeOutcome.FAILED)
          pendingProbe = deferred
        }
        val sent = runCatching {
          sendPing(socket, appForeground)
        }.getOrDefault(false)
        if (!sent) {
          synchronized(this@RealtimeClient) { if (pendingProbe === deferred) pendingProbe = null }
          return false
        }
        probeAwaiterJob = launch {
          raceChannel.trySend(ProbeRaceEvent.ProbeCompleted(id, deferred.await()))
        }
        return true
      }

      fun startSilentCheckIfNeeded(spec: ProbeSpec) {
        if (!spec.runSilentSocketCheck || silentJob?.isActive == true) return
        val id = probeId
        silentJob = launch {
          val checkStartedAt = clockMs()
          delay(ProbePlan.SILENT_SOCKET_CHECK_AFTER_MS)
          val framesAtCheckStart = inboundFrames.get()
          while (isActive && attemptGen == currentGeneration) {
            val hostAnswered = runCatching {
              hostGateway.probeRouteHealth(origin, expectedGatewayId)
            }.getOrDefault(false)
            if (hostAnswered) {
              if (spec.silentFloorMs > 0L) {
                val elapsed = clockMs() - checkStartedAt
                val remainingFloor = spec.silentFloorMs - elapsed
                if (remainingFloor > 0L) delay(remainingFloor)
              }
              if (inboundFrames.get() == framesAtCheckStart) {
                raceChannel.trySend(ProbeRaceEvent.SocketSilent(id))
              }
              break
            }
            delay(ProbePlan.SILENT_SOCKET_RECHECK_EVERY_MS)
          }
        }
      }

      if (!startPing()) {
        return@coroutineScope ProbeOutcome.FAILED
      }
      var deadline = clockMs() + currentSpec.timeoutMs
      scheduleTimeout(deadline)
      startSilentCheckIfNeeded(currentSpec)

      try {
        while (isActive && attemptGen == currentGeneration) {
          val step = select<ProbeLoopStep> {
            raceChannel.onReceive { ProbeLoopStep.Event(it) }
            signalChannel.onReceive { ProbeLoopStep.Signal(it) }
          }
          when (step) {
            is ProbeLoopStep.Event -> when (val ev = step.event) {
              is ProbeRaceEvent.ProbeCompleted -> {
                if (ev.probeId == probeId) return@coroutineScope ev.outcome
              }
              is ProbeRaceEvent.SocketSilent -> {
                if (ev.probeId == probeId) return@coroutineScope ProbeOutcome.SILENT
              }
              is ProbeRaceEvent.TimedOut -> {
                if (ev.token != timeoutToken) continue
                if (toleratesMiss) {
                  toleratesMiss = false
                  if (!startPing()) return@coroutineScope ProbeOutcome.FAILED
                  deadline = clockMs() + currentSpec.timeoutMs
                  scheduleTimeout(deadline)
                } else {
                  return@coroutineScope ProbeOutcome.TIMED_OUT
                }
              }
            }
            is ProbeLoopStep.Signal -> when (val sig = step.signal) {
              is RealtimeSignal.Disconnect -> return@coroutineScope ProbeOutcome.DISCONNECTED
              is RealtimeSignal.Connect, is RealtimeSignal.MigrateRoute -> Unit
              is RealtimeSignal.RetryNow -> {
                toleratesMiss = false
                val nextSpec = ProbePlan.specFor(WakeupReason.RETRY_REQUESTED, routeKind, isP2pLink = isP2pLink)!!
                currentSpec = nextSpec
                startSilentCheckIfNeeded(nextSpec)
                val nextDeadline = clockMs() + nextSpec.timeoutMs
                if (nextDeadline < deadline) {
                  deadline = nextDeadline
                  scheduleTimeout(deadline)
                }
              }
              is RealtimeSignal.NetworkChanged -> {
                onNetworkUpdated(sig.status)
                toleratesMiss = false
                val nextSpec = ProbePlan.specFor(WakeupReason.NETWORK_CHANGED, routeKind, sig.status, isP2pLink)!!
                // The old ping and HTTP health check may both belong to the lost network.
                silentJob?.cancel()
                silentJob = null
                if (!startPing()) return@coroutineScope ProbeOutcome.FAILED
                currentSpec = nextSpec
                deadline = clockMs() + nextSpec.timeoutMs
                scheduleTimeout(deadline)
                startSilentCheckIfNeeded(nextSpec)
              }
              is RealtimeSignal.Wakeup -> {
                if (sig.reason == WakeupReason.CREDENTIALS_CHANGED) continue
                onAvailabilityUpdated(true)
                val nextSpec = ProbePlan.specFor(sig.reason, routeKind, isP2pLink = isP2pLink) ?: continue
                if (sig.reason != WakeupReason.APPLICATION_ACTIVE) toleratesMiss = false
                currentSpec = nextSpec
                startSilentCheckIfNeeded(nextSpec)
                val nextDeadline = clockMs() + nextSpec.timeoutMs
                if (nextDeadline < deadline) {
                  deadline = nextDeadline
                  scheduleTimeout(deadline)
                }
              }
            }
          }
        }
        ProbeOutcome.FAILED
      } finally {
        timeoutJob?.cancel()
        probeAwaiterJob?.cancel()
        silentJob?.cancel()
        synchronized(this@RealtimeClient) {
          if (pendingProbe?.isCompleted == false) {
            pendingProbe?.complete(ProbeOutcome.FAILED)
          }
          pendingProbe = null
        }
      }
    }
    logInfo("probe reason=$initialReason outcome=$outcome routeKind=$routeKind p2p=$isP2pLink elapsedMs=${(clockMs() - probeStartedAtMs).coerceAtLeast(0L)}")
    if (outcome in setOf(ProbeOutcome.SILENT, ProbeOutcome.TIMED_OUT, ProbeOutcome.FAILED) &&
      ConnectionStateMachine.resolveNetworkStatus(reportedNetwork, origin) != NetworkStatus.OFFLINE) {
      XopcNetBridge.recordSample(failed = true, nowMs = clockMs())
    }
    return outcome
  }

  private fun logInfo(message: String) {
    runCatching { android.util.Log.i(LOG_TAG, message) }
  }

  private fun logWarn(message: String) {
    runCatching { android.util.Log.w(LOG_TAG, message) }
  }

  private companion object {
    const val LOG_TAG = "XopcRealtime"
  }

  private var environment: Pair<String, String>? = null
  private var environmentSequence = 0L
  private var acknowledgedSequence = 0L

  private fun sendPing(socket: WebSocket, foreground: Boolean): Boolean {
    val frameText = synchronized(this) {
      if (socket !== readySocket) return false
      val active = foreground && appForeground
      val payload = JSONObject().put("availability", if (active) "foreground" else "background")
      if (active) {
        val settings = java.util.TimeZone.getDefault().id to java.util.Locale.getDefault().toLanguageTag()
        if (settings != environment) {
          environment = settings
          environmentSequence++
        }
        if (acknowledgedSequence != environmentSequence) {
          payload.put("environment", JSONObject()
            .put("sequence", environmentSequence)
            .put("timezone", settings.first)
            .put("locale", settings.second))
        }
      }
      frame("realtime.ping", payload)
    }
    return socket.send(frameText)
  }

  private fun endpointHello(
    principalId: String,
    endpointId: String,
    displayName: String,
    supportsDeviceTools: Boolean,
    supportsLocationTools: Boolean,
    supportsDeviceDataTools: Boolean,
    supportsExtendedTools: Boolean,
  ): JSONObject {
    val unsigned = JSONObject()
      .put("appVersion", XopcClientMetadata.version)
      .put("availability", if (appForeground) "foreground" else "background")
      .put("connectionInstanceId", UUID.randomUUID().toString())
      .put("displayName", displayName)
      .put("endpointId", endpointId)
      .put("kind", "mobile")
      .put("nonce", UUID.randomUUID().toString())
      .put("platform", "android")
      .put("principalId", principalId)
      .put("signedAt", clockMs())
      .put("tools", if (supportsDeviceTools) deviceTools?.catalog(supportsLocationTools, supportsDeviceDataTools, supportsExtendedTools) ?: JSONArray() else JSONArray())
    val canonical = canonicalEndpointJson(unsigned)
    return unsigned.put("signature", signPayload(canonical))
  }

  private fun endpointFrame(kind: String, payload: JSONObject): String = frame(
    "endpoint.message",
    JSONObject()
      .put("protocolVersion", 3)
      .put("messageId", UUID.randomUUID().toString())
      .put("type", kind)
      .put("sentAt", clockMs())
      .put("payload", payload),
  )

  private fun frame(kind: String, payload: JSONObject): String = JSONObject()
    .put("protocolVersion", 2)
    .put("messageId", UUID.randomUUID().toString())
    .put("kind", kind)
    .put("sentAt", clockMs())
    .put("payload", payload)
    .toString()
}

internal fun canonicalEndpointJson(value: Any?): String = when (value) {
  is JSONObject -> value.keys().asSequence().toList().sorted().joinToString(",", "{", "}") {
    quoteCanonicalJsonString(it) + ":" + canonicalEndpointJson(value.get(it))
  }
  is JSONArray -> (0 until value.length()).joinToString(",", "[", "]") { canonicalEndpointJson(value.get(it)) }
  is String -> quoteCanonicalJsonString(value)
  null, JSONObject.NULL -> "null"
  else -> value.toString()
}
