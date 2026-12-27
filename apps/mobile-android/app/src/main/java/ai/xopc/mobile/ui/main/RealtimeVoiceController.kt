package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ClarificationCommand
import ai.xopc.mobile.gateway.ClarificationRepository
import ai.xopc.mobile.gateway.ClarificationRequest
import ai.xopc.mobile.gateway.DEFAULT_VOICE_BARGE_IN_FADE_MS
import ai.xopc.mobile.gateway.DeviceRequestProof
import ai.xopc.mobile.gateway.ImageUploadOptimizer
import ai.xopc.mobile.gateway.VOICE_PROTOCOL_VERSION
import ai.xopc.mobile.gateway.VOICE_PROXY_WS_PATH
import ai.xopc.mobile.gateway.VOICE_V4_CODEC_PCM_S16LE
import ai.xopc.mobile.gateway.VOICE_V4_FLAG_START
import ai.xopc.mobile.gateway.VOICE_V4_MAX_ATTACHMENT_REF_BYTES
import ai.xopc.mobile.gateway.VoiceAgentArtifact
import ai.xopc.mobile.gateway.VoiceApprovalRequest
import ai.xopc.mobile.gateway.VoiceBargeInConfig
import ai.xopc.mobile.gateway.VoiceCallConnection
import ai.xopc.mobile.gateway.VoiceMediaQuality
import ai.xopc.mobile.gateway.VoiceNegotiatedMedia
import ai.xopc.mobile.gateway.VoiceSentAttachment
import ai.xopc.mobile.gateway.VoiceTranscriptEntry
import ai.xopc.mobile.gateway.XopcLinkLoopback
import ai.xopc.mobile.gateway.XopcVoiceMediaBridge
import ai.xopc.mobile.gateway.applyCosineFadeOutPcm16Le
import ai.xopc.mobile.gateway.parseVoiceAgentArtifact
import ai.xopc.mobile.gateway.parseVoiceApprovalRequest
import ai.xopc.mobile.gateway.parseVoiceDownlinkV4
import ai.xopc.mobile.gateway.parseVoiceMediaQuality
import ai.xopc.mobile.gateway.voiceApprovalDecisionMessage
import ai.xopc.mobile.gateway.voiceBargeInLocalMessage
import ai.xopc.mobile.gateway.voiceClientEvent
import ai.xopc.mobile.gateway.voiceMediaTransportFallbackMessage
import ai.xopc.mobile.gateway.voiceMultimodalAttachmentMessage
import ai.xopc.mobile.gateway.voiceSessionResumeMessage
import ai.xopc.mobile.gateway.voiceSessionStartMessage
import ai.xopc.mobile.gateway.voiceUplinkV4
import ai.xopc.mobile.gateway.withLoopbackNoProxy
import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AudioEffect
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.util.Base64
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import java.io.ByteArrayOutputStream
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject

private sealed interface PendingVoiceReply {
  data class Event(val value: JSONObject) : PendingVoiceReply
  data class Audio(val responseId: String, val bytes: ByteArray) : PendingVoiceReply
}

/** One scoped Voice Protocol v4 call. Socket callbacks only update Compose state through the main scope. */
internal class RealtimeVoiceController(
  private val context: Context,
  private val scope: CoroutineScope,
  private val create: suspend (String) -> VoiceCallConnection,
  private val cancel: suspend (VoiceCallConnection) -> Unit,
  private val respond: suspend (String, Int, String, String) -> Unit,
  private val telecomCoordinator: TelecomCallCoordinator = TelecomCallCoordinator(context, scope),
) {
  var phase by mutableStateOf("idle"); private set
  var error by mutableStateOf(""); private set
  var userText by mutableStateOf(""); private set
  var assistantText by mutableStateOf(""); private set
  var speaking by mutableStateOf(false); private set
  var muted by mutableStateOf(false); private set
  var speaker by mutableStateOf(false); private set
  var audioRoute by mutableStateOf("system"); private set
  var held by mutableStateOf(false); private set
  var telecomManaged by mutableStateOf(false); private set
  var hardwareAecAvailable by mutableStateOf(detectHardwareAecAvailable()); private set
  var connectedDurationMs by mutableStateOf(0L); private set
  var connectedSinceMs by mutableStateOf(0L); private set
  var clarification by mutableStateOf<ClarificationRequest?>(null); private set
  var clarificationBusy by mutableStateOf(false); private set
  var taskId by mutableStateOf(""); private set
  var taskCancelling by mutableStateOf(false); private set
  var activity by mutableStateOf(""); private set
  var hasReply by mutableStateOf(false); private set
  var workspace by mutableStateOf(VoiceWorkspaceUiState()); private set
  var pickingVisualMedia by mutableStateOf(false); private set

  val pendingApprovals: List<VoiceApprovalRequest> get() = workspace.pendingApprovals
  val approval: VoiceApprovalRequest? get() = workspace.pendingApprovals.firstOrNull()
  val artifacts: List<VoiceAgentArtifact> get() = workspace.artifacts
  val transcriptEntries: List<VoiceTranscriptEntry> get() = workspace.transcriptEntries
  val sentAttachments: List<VoiceSentAttachment> get() = workspace.sentAttachments
  val mediaQuality: VoiceMediaQuality? get() = workspace.mediaQuality
  val drawerExpanded: Boolean get() = workspace.drawerExpanded
  val attachmentSending: Boolean get() = workspace.attachmentSending
  val resolvingApprovalIds: Set<String> get() = workspace.resolvingApprovalIds

  private val client = OkHttpClient.Builder()
    .withLoopbackNoProxy()
    .followRedirects(false)
    .pingInterval(15, TimeUnit.SECONDS)
    .build()
  @Volatile private var generation = 0
  @Volatile private var connection: VoiceCallConnection? = null
  @Volatile private var socket: WebSocket? = null
  @Volatile private var socketReady = false
  @Volatile private var currentEpoch: Int = 1
  private var bargeInConfig: VoiceBargeInConfig = VoiceBargeInConfig()
  private var negotiatedMedia: VoiceNegotiatedMedia = VoiceNegotiatedMedia()
  private var recorder: AudioRecord? = null
  private var echoCanceler: AcousticEchoCanceler? = null
  private var noiseSuppressor: NoiseSuppressor? = null
  private var gainControl: AutomaticGainControl? = null
  @Volatile private var player: AudioTrack? = null
  private var captureJob: Job? = null
  private var playbackJob: Job? = null
  private var heartbeatJob: Job? = null
  private var durationJob: Job? = null
  private var duckJob: Job? = null
  private var cleanupJob: Job? = null
  private var reconnectJob: Job? = null
  private var resumeJob: Job? = null
  private var resumingSession = false
  private var reconnectAttempt = 0
  private var activeConversationId = ""
  private var connectedAt = 0L
  private var accumulatedConnectedMs = 0L
  private var lastActivityAt = 0L
  private var pingPending = false
  private val connectivity = context.getSystemService(ConnectivityManager::class.java)
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  private var pathProbeJob: Job? = null
  var requestedMute by mutableStateOf(false); private set
  private var appliedSpeaker = false
  private var speakerJob: Job? = null
  private var commDeviceListener: AudioManager.OnCommunicationDeviceChangedListener? = null
  @Volatile private var captureMuted = false
  private var playbackQueue = Channel<VoicePlaybackCommand>(PLAYBACK_QUEUE_CAPACITY)
  private var eventSequence = 0
  private var audioSequence = 0L
  private val inputStateLock = Any()
  private var inputSequence = 0L
  private var uplinkStreamId = 1L
  private var uplinkTimestampMs = 0L
  @Volatile private var responseId = ""
  @Volatile private var lastPlayedDurationMs = 0L
  private var responseDone = false
  private var receivedBytes = 0L
  private val streamToResponse = LinkedHashMap<Long, String>()
  private val cancelledResponses = LinkedHashSet<String>()
  private val firstAudioTiming = VoiceFirstAudioTiming()
  private val pendingReply = VoiceDeferredReplies<PendingVoiceReply>()
  private val playbackEpoch = AtomicInteger(0)
  private var playbackGain = 1f
  private val speakingUtterances = mutableSetOf<String>()
  private var audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private var previousAudioMode: Int? = null
  private var audioFocusAcquired = false
  @Volatile private var voiceMediaBridge: XopcVoiceMediaBridge? = null
  private val voiceAttributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
  private val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
    .setAudioAttributes(voiceAttributes)
    .setOnAudioFocusChangeListener { change ->
      if (telecomManaged) return@setOnAudioFocusChangeListener
      if (change == AudioManager.AUDIOFOCUS_LOSS ||
        change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
        scope.launch { if (phase == "connected") fail("CAPTURE_INTERRUPTED", generation) }
    }.build()

  /** Attaches an optional Rust `XopcVoiceMediaBridge` for QUIC-Opus barge-in fade and teardown. */
  fun attachVoiceMediaBridge(bridge: XopcVoiceMediaBridge?) {
    voiceMediaBridge = bridge
  }

  fun setDrawerExpanded(expanded: Boolean) {
    workspace = workspace.copy(drawerExpanded = expanded)
  }

  fun updatePickingVisualMedia(active: Boolean) {
    pickingVisualMedia = active
  }

  suspend fun start(conversationId: String, fresh: Boolean = true) {
    val preservedDuration = if (fresh) 0L else accumulatedConnectedMs
    val preservedWorkspace = if (fresh) VoiceWorkspaceUiState() else workspace.copy(
      pendingApprovals = emptyList(),
      resolvingApprovalIds = emptySet(),
      attachmentSending = false,
    )
    if (fresh) { reconnectAttempt = 0 }
    val restoreMute = !fresh && requestedMute
    val restoreSpeaker = !fresh && speaker
    val current = ++generation
    val currentJob = currentCoroutineContext()[Job]
    reconnectJob?.let { if (it !== currentJob) it.cancel() }
    reconnectJob = null
    resumeJob?.cancel(); resumeJob = null; resumingSession = false
    durationJob?.cancel(); durationJob = null
    accumulatedConnectedMs = preservedDuration
    connectedDurationMs = preservedDuration
    connectedSinceMs = 0L
    activeConversationId = conversationId
    connectedAt = 0L
    phase = if (fresh) "connecting" else "recovering"
    error = ""
    if (fresh) { userText = ""; assistantText = "" }
    speaking = false
    clarification = null; taskId = ""; taskCancelling = false; activity = ""
    workspace = preservedWorkspace
    requestedMute = restoreMute; muted = restoreMute
    captureMuted = restoreMute; speaker = restoreSpeaker; appliedSpeaker = false
    try {
      cleanupJob?.join(); cleanupJob = null
      if (current != generation) return
      release()
      if (current != generation) return
      workspace = preservedWorkspace
      requestedMute = restoreMute; muted = restoreMute; captureMuted = restoreMute
      playbackQueue = Channel(PLAYBACK_QUEUE_CAPACITY)
      require(ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
        PackageManager.PERMISSION_GRANTED) { "MICROPHONE_PERMISSION_REQUIRED" }
      val session = create(conversationId)
      if (current != generation) { cancel(session); return }
      connection = session
      currentEpoch = session.connectionEpoch
      bargeInConfig = session.bargeIn
      negotiatedMedia = session.media
      captureMuted = true
      held = false
      val displayName = runCatching {
        context.getString(ai.xopc.mobile.R.string.voice_call_notification_title)
      }.getOrDefault(TelecomCallCoordinator.DEFAULT_DISPLAY_NAME)
      telecomManaged = telecomCoordinator.startCall(
        displayName = displayName,
        callbacks = object : TelecomCallCallbacks {
          override fun onAudioRouteChanged(route: String, isSpeaker: Boolean) {
            scope.launch {
              if (current != generation) return@launch
              audioRoute = route
              if (speakerJob?.isActive != true) {
                appliedSpeaker = isSpeaker
                speaker = isSpeaker
              }
            }
          }

          override fun onSystemMuteChanged(muted: Boolean) {
            scope.launch {
              if (current != generation || held) return@launch
              if (requestedMute != muted) {
                requestedMute = muted
                updateMute()
              }
            }
          }

          override fun onSystemHold() {
            scope.launch {
              if (current != generation) return@launch
              handleTelecomHold()
            }
          }

          override fun onSystemResume() {
            scope.launch {
              if (current != generation) return@launch
              handleTelecomResume()
            }
          }

          override fun onSystemDisconnect(causeCode: Int) {
            scope.launch {
              if (current != generation) return@launch
              stop()
            }
          }
        },
      )
      if (current != generation) {
        telecomCoordinator.endCall()
        telecomManaged = false
        return
      }
      coroutineScope {
        val opening = async(start = CoroutineStart.UNDISPATCHED) { openSocket(session, fresh, current) }
        startAudio(current)
        if (restoreSpeaker) {
          val applied = applySpeakerRouteWithTelecom(true)
          if (current != generation) return@coroutineScope
          appliedSpeaker = applied
          speaker = applied
        } else if (!telecomManaged && Build.VERSION.SDK_INT < 31) {
          withContext(Dispatchers.IO) { runCatching { startBluetoothScoIfPresent() } }
          if (current != generation) return@coroutineScope
          refreshAudioRoute()
        }
        opening.await()
      }
      if (current != generation) return
      require(recorder?.recordingState == AudioRecord.RECORDSTATE_RECORDING &&
        player?.playState == AudioTrack.PLAYSTATE_PLAYING) { "AUDIO_UNAVAILABLE" }
      phase = "connected"
      if (telecomManaged) {
        telecomCoordinator.markConnected()
      }
      connectedAt = SystemClock.elapsedRealtime()
      connectedSinceMs = connectedAt
      connectedDurationMs = accumulatedConnectedMs
      lastActivityAt = connectedAt
      pingPending = false
      updateMute()
      refreshAudioRoute()
      durationJob?.cancel()
      durationJob = scope.launch {
        while (isActive && current == generation && (phase == "connected" || resumingSession)) {
          if (phase == "connected") {
            connectedDurationMs = accumulatedConnectedMs +
              (SystemClock.elapsedRealtime() - connectedSinceMs).coerceAtLeast(0L)
          }
          delay(1_000)
        }
      }
      heartbeatJob = scope.launch {
        val started = SystemClock.elapsedRealtime()
        while (isActive && current == generation) {
          delay(5_000)
          if (current != generation) break
          if (SystemClock.elapsedRealtime() - started >= session.maxSessionMs) {
            fail("TIME_LIMIT", current); break
          }
          if (resumingSession) continue
          if (SystemClock.elapsedRealtime() - lastActivityAt >= 15_000) {
            handleUnexpectedSocketDrop(current)
            continue
          }
          probeConnection()
        }
      }
      watchNetwork(current)
    } catch (failure: CancellationException) {
      withContext(NonCancellable) {
        if (current == generation) {
          ++generation
          phase = "idle"
          speaking = false
          audioRoute = "system"
          release()
        }
      }
      throw failure
    } catch (failure: Exception) {
      fail(classifyVoiceStartError(failure, fresh), current)
    }
  }

  private suspend fun openSocket(session: VoiceCallConnection, fresh: Boolean, current: Int) {
    val started = AtomicBoolean(false)
    val path = if (!fresh && reconnectAttempt % 2 == 1) VOICE_PROXY_WS_PATH else session.websocketPath
    try { connect(session, path, current, started, resume = false) }
    catch (failure: CancellationException) { throw failure }
    catch (failure: Exception) {
      if (current != generation) return
      // A session.start may consume the ticket even if session.ready never arrives.
      if (started.get() || path == VOICE_PROXY_WS_PATH || failure.message == "PROTOCOL_ERROR") throw failure
      connect(session, VOICE_PROXY_WS_PATH, current, started, resume = false)
    }
  }

  private fun probeConnection() {
    if (pingPending || socket == null || !socketReady) return
    pingPending = true
    send("session.ping", JSONObject())
  }

  private fun watchNetwork(current: Int) {
    val manager = connectivity ?: return
    var active = manager.activeNetwork
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        scope.launch {
          if (current != generation || network == active) return@launch
          val hadNetwork = active != null
          active = network
          if (!hadNetwork) return@launch
          val started = SystemClock.elapsedRealtime()
          probeConnection()
          pathProbeJob?.cancel()
          pathProbeJob = scope.launch {
            delay(2_000)
            if (current == generation && !resumingSession && lastActivityAt < started) {
              handleUnexpectedSocketDrop(current)
            }
          }
        }
      }
    }
    runCatching { manager.registerDefaultNetworkCallback(callback) }.onSuccess { networkCallback = callback }
  }

  private fun handleUnexpectedSocketDrop(current: Int) {
    if (current != generation || resumingSession) return
    val session = connection
    if (session == null || session.resumeToken.length < 32 || phase != "connected") {
      fail("NETWORK", current)
      return
    }
    resumingSession = true
    phase = "recovering"
    pingPending = false
    socketReady = false
    val staleSocket = socket
    socket = null
    runCatching { staleSocket?.cancel() }
    resumeJob?.cancel()
    resumeJob = scope.launch {
      val startedAt = SystemClock.elapsedRealtime()
      val graceWindowMs = (session.resumeGraceMs - 1_500L).coerceAtLeast(5_000L)
      val deadline = startedAt + graceWindowMs
      var resumed = false
      var rejected = false
      try {
        for (attempt in RESUME_BACKOFF_DELAYS_MS.indices) {
          if (current != generation || SystemClock.elapsedRealtime() >= deadline) break
          delay(RESUME_BACKOFF_DELAYS_MS[attempt])
          if (current != generation || SystemClock.elapsedRealtime() >= deadline) break
          val path = if (attempt % 2 == 1) VOICE_PROXY_WS_PATH else session.websocketPath
          val succeeded = runCatching {
            withTimeoutOrNull(5_000L) {
              connect(session, path, current, AtomicBoolean(false), resume = true)
              true
            } ?: false
          }.getOrElse { failure ->
            if (failure is CancellationException) throw failure
            if (failure.message == "RESUME_REJECTED") {
              rejected = true
            }
            false
          }
          if (rejected) break
          if (succeeded && current == generation) {
            resumed = true
            break
          }
        }
      } finally {
        if (current == generation) {
          resumingSession = false
        }
      }
      if (current != generation) return@launch
      if (resumed) {
        phase = "connected"
        error = ""
        lastActivityAt = SystemClock.elapsedRealtime()
        pingPending = false
        updateMute()
      } else {
        fail("NETWORK", current)
      }
    }
  }

  private suspend fun connect(
    session: VoiceCallConnection,
    path: String,
    current: Int,
    started: AtomicBoolean,
    resume: Boolean,
  ) {
    val ready = CompletableDeferred<Unit>()
    var socketForAttempt: WebSocket? = null
    val attemptClosed = AtomicBoolean(false)
    val listener = object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        if (current != generation || attemptClosed.get()) return
        socketForAttempt = webSocket
        started.set(true)
        val initialMessage = if (resume) {
          voiceSessionResumeMessage(
            sessionId = session.sessionId,
            resumeToken = session.resumeToken,
            lastServerSeq = eventSequence,
            activeResponseId = responseId.ifEmpty { null },
            playedDurationMs = if (responseId.isNotEmpty()) lastPlayedDurationMs else null,
            clientCapabilities = session.clientCapabilities,
          )
        } else {
          voiceSessionStartMessage(
            sessionId = session.sessionId,
            ticket = session.ticket,
            clientCapabilities = session.clientCapabilities,
          )
        }
        webSocket.send(initialMessage)
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        scope.launch {
          if (current != generation || webSocket !== socketForAttempt || webSocket !== socket) return@launch
          try {
            val event = JSONObject(text)
            val seq = event.getInt("seq")
            val type = event.getString("type")
            require(
              event.getInt("protocolVersion") == VOICE_PROTOCOL_VERSION &&
                event.getString("sessionId") == session.sessionId &&
                isValidVoiceEventSequence(
                  incomingSeq = seq,
                  lastServerSeq = eventSequence,
                  eventType = type,
                  resumingHandshake = resume && !socketReady,
                ),
            ) { "PROTOCOL_ERROR" }
            eventSequence = seq
            lastActivityAt = SystemClock.elapsedRealtime()
            handleEvent(event, session, ready)
          } catch (failure: Exception) {
            if (!ready.isCompleted) ready.completeExceptionally(failure)
            else fail(failure.message ?: "PROTOCOL_ERROR", current)
          }
        }
      }

      override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
        scope.launch {
          if (current != generation || webSocket !== socketForAttempt || webSocket !== socket) return@launch
          try {
            val frame = parseVoiceDownlinkV4(bytes.toByteArray())
            require(frame.connectionEpoch == currentEpoch && frame.seq == audioSequence + 1L) {
              "PROTOCOL_ERROR"
            }
            audioSequence = frame.seq
            lastActivityAt = SystemClock.elapsedRealtime()
            val resolvedId = streamToResponse[frame.streamId] ?: responseId.takeIf { it.isNotEmpty() }
            if (resolvedId != null && resolvedId !in cancelledResponses) {
              handleAudio(resolvedId, frame.payload)
            }
          } catch (failure: Exception) {
            fail(failure.message ?: "PROTOCOL_ERROR", current)
          }
        }
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        scope.launch {
          if (current != generation || webSocket !== socketForAttempt || webSocket !== socket) return@launch
          if (!ready.isCompleted) ready.completeExceptionally(IllegalStateException("NETWORK"))
          else handleUnexpectedSocketDrop(current)
        }
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        scope.launch {
          if (current != generation || webSocket !== socketForAttempt || webSocket !== socket) return@launch
          if (!ready.isCompleted) {
            val err = if (resume && code == 4401) "RESUME_REJECTED" else "NETWORK"
            ready.completeExceptionally(IllegalStateException(err))
          } else if (phase == "connected") {
            handleUnexpectedSocketDrop(current)
          } else {
            socketReady = false
          }
        }
      }
    }
    socketReady = false
    val wsBuilder = XopcLinkLoopback.socketRequest(session.origin, path)
    if (session.bearer.startsWith("xopc_at_")) {
      val proofToken = if (resume) session.resumeToken else session.ticket
      val connectionProof = withContext(Dispatchers.IO) {
        DeviceRequestProof.connection(session.origin, path, proofToken)
      }
      wsBuilder.header("X-Xopc-Proof", connectionProof)
    } else {
      wsBuilder.header("Authorization", "Bearer ${session.bearer}")
        .header("x-xopc-client-kind", ai.xopc.mobile.gateway.CLOUD_CLIENT_KIND)
    }
    val attempt = client.newWebSocket(wsBuilder.build(), listener)
    socketForAttempt = attempt
    socket = attempt
    try {
      awaitVoiceReady(ready)
    } catch (failure: Exception) {
      attemptClosed.set(true)
      attempt.cancel()
      if (socket === attempt) {
        socketReady = false
        socket = null
      }
      if (!resume) {
        eventSequence = 0
        audioSequence = 0L
      }
      throw failure
    }
  }

  private fun registerStreamId(streamId: Long, respId: String) {
    if (streamId <= 0L || respId.isEmpty()) return
    if (streamToResponse.size >= 1_024 && !streamToResponse.containsKey(streamId)) {
      val oldest = streamToResponse.keys.firstOrNull()
      if (oldest != null) streamToResponse.remove(oldest)
    }
    streamToResponse[streamId] = respId
  }

  private fun markCancelledResponse(respId: String) {
    if (respId.isEmpty()) return
    if (cancelledResponses.size >= 1_024) {
      val oldest = cancelledResponses.firstOrNull()
      if (oldest != null) cancelledResponses.remove(oldest)
    }
    cancelledResponses.add(respId)
  }

  private fun handleEvent(
    event: JSONObject,
    session: VoiceCallConnection,
    ready: CompletableDeferred<Unit>,
  ) {
    val payload = event.getJSONObject("payload")
    val incomingId = payload.optString("responseId")
    if (pendingReply.responseId.isNotEmpty() && incomingId == pendingReply.responseId) {
      deferReply(PendingVoiceReply.Event(event), event.toString().length * 2)
      return
    }
    when (event.getString("type")) {
      "session.ready" -> {
        require(
          payload.getInt("connectionEpoch") == currentEpoch &&
            payload.getJSONObject("route").getString("engine") == session.routeEngine,
        ) { "PROTOCOL_ERROR" }
        payload.optJSONObject("bargeIn")?.let { bargeInConfig = VoiceBargeInConfig.parse(it) }
        payload.optJSONObject("media")?.let { negotiatedMedia = VoiceNegotiatedMedia.parse(it) }
        socketReady = true
        if (negotiatedMedia.transport == "quic-opus" && voiceMediaBridge == null) {
          sendMediaTransportFallback(
            from = "quic-opus",
            to = "websocket-pcm",
            reason = "NATIVE_QUIC_UNAVAILABLE",
          )
        }
        ready.complete(Unit)
      }

      "session.resumed" -> {
        val nextEpoch = payload.getInt("connectionEpoch")
        require(nextEpoch > currentEpoch && nextEpoch <= 0xffff) { "PROTOCOL_ERROR" }
        currentEpoch = nextEpoch
        audioSequence = 0L
        synchronized(inputStateLock) {
          uplinkStreamId = if (uplinkStreamId >= 0xffffffffL) 1L else uplinkStreamId + 1L
          inputSequence = 0L
        }
        payload.optJSONObject("bargeIn")?.let { bargeInConfig = VoiceBargeInConfig.parse(it) }
        payload.optJSONObject("media")?.let { negotiatedMedia = VoiceNegotiatedMedia.parse(it) }
        voiceMediaBridge?.updateEpoch(nextEpoch)
        socketReady = true
        if (negotiatedMedia.transport == "quic-opus" && voiceMediaBridge == null) {
          sendMediaTransportFallback(
            from = "quic-opus",
            to = "websocket-pcm",
            reason = "NATIVE_QUIC_UNAVAILABLE",
          )
        }
        ready.complete(Unit)
      }

      "session.context_updated" -> {
        // Seamless context refresh via session.update; keep active call uninterrupted.
      }

      "media.quality" -> {
        val quality = parseVoiceMediaQuality(payload)
        workspace = workspace.copy(mediaQuality = quality)
      }

      "approval.requested" -> {
        val request = parseVoiceApprovalRequest(payload)
        workspace = workspace.withApprovalRequested(request)
        updateMute()
      }

      "approval.resolved" -> {
        val resolvedId = payload.optString("requestId")
        if (resolvedId.isNotBlank()) {
          workspace = workspace.withApprovalResolved(resolvedId)
          if (clarification?.id == resolvedId) {
            clarification = null
          }
          updateMute()
        }
      }

      "agent.artifact" -> {
        val artifact = parseVoiceAgentArtifact(payload)
        workspace = workspace.withArtifact(artifact)
      }

      "input.transcript.delta" -> {
        val text = payload.optString("text")
        if (text.isNotEmpty()) userText = text
      }

      "input.transcript.final" -> {
        val text = payload.optString("text")
        userText = text
        if (text.isNotBlank()) {
          val id = payload.optString("utteranceId").ifBlank { "user-${event.optInt("seq", 0)}" }
          workspace = workspace.withTranscriptEntry(
            VoiceTranscriptEntry(
              id = "user:$id",
              role = "user",
              text = text,
              isFinal = true,
              timestampMs = event.optLong("sentAt", System.currentTimeMillis()),
            ),
          )
        }
      }

      "input.speech_started" -> if (!captureMuted) {
        firstAudioTiming.speechStarted()
        speakingUtterances.add(payload.optString("utteranceId"))
        if (bargeInConfig.enabled && responseId.isNotEmpty() && receivedBytes > 0) {
          if (bargeInConfig.isAcousticInstant) {
            val interruptedId = responseId
            val rustPlayedMs = triggerLocalBargeInFade(fadeMs = bargeInConfig.localFadeMs).toLong()
            val playedMs = maxOf(lastPlayedDurationMs, rustPlayedMs)
            markCancelledResponse(interruptedId)
            sendRaw(voiceBargeInLocalMessage(responseId = interruptedId, playedDurationMs = playedMs))
            finishResponse(restorePlaybackGain = false)
          } else {
            fadePlayback(0.25f, 60L)
          }
        }
      }

      "input.speech_stopped" -> if (!captureMuted &&
        speakingUtterances.remove(payload.optString("utteranceId")) &&
        speakingUtterances.isEmpty()) {
        firstAudioTiming.speechStopped(SystemClock.elapsedRealtime())
        fadePlayback(1f, 120L)
      }

      "session.pong" -> pingPending = false

      "response.created" -> {
        if (payload.has("streamId") && !payload.isNull("streamId")) {
          registerStreamId(payload.optLong("streamId", 0L), incomingId)
        }
        when (voiceReplyDisposition(responseId, responseDone, incomingId,
          pendingReply.responseId)) {
          VoiceReplyDisposition.DEFER -> {
            firstAudioTiming.created(incomingId)
            pendingReply.begin(incomingId)
            deferReply(PendingVoiceReply.Event(event), event.toString().length * 2)
            return
          }
          VoiceReplyDisposition.REJECT -> {
            send("response.stop_playback", JSONObject().put("responseId", incomingId))
            return
          }
          VoiceReplyDisposition.START -> Unit
        }
        firstAudioTiming.created(incomingId)
        responseId = incomingId
        lastPlayedDurationMs = 0L
        hasReply = incomingId.isNotEmpty()
        if (error in setOf(
            "INPUT_DROPPED", "INPUT_BACKPRESSURE", "EMPTY_UTTERANCE",
            "RESPONSE_FAILED", "NO_RESPONSE_AUDIO", "VOICE_CONFIRM_NOT_ALLOWED",
            "APPROVAL_FAILED", "MULTIMODAL_UNAVAILABLE",
          )) {
          error = ""
        }
        assistantText = ""; receivedBytes = 0; responseDone = false
        speaking = false
      }

      "response.text.delta" -> if (incomingId == responseId) {
        assistantText = (assistantText + payload.optString("delta")).takeLast(32_000)
      }

      "response.text.done" -> if (incomingId == responseId && assistantText.isNotBlank()) {
        workspace = workspace.withTranscriptEntry(
          VoiceTranscriptEntry(
            id = "assistant:$incomingId",
            role = "assistant",
            text = assistantText,
            isFinal = true,
            timestampMs = event.optLong("sentAt", System.currentTimeMillis()),
          ),
        )
      }

      "task.created" -> { taskId = payload.optString("taskId"); taskCancelling = false }

      "task.activity" -> if (payload.optString("taskId") == taskId) {
        activity = if (payload.optString("status") == "running") payload.optString("toolName") else ""
      }

      "task.done" -> if (payload.optString("taskId") == taskId) {
        taskId = ""; taskCancelling = false; activity = ""
      }

      "response.audio.started" -> {
        if (payload.has("streamId") && !payload.isNull("streamId")) {
          registerStreamId(payload.optLong("streamId", 0L), incomingId)
        }
        require(payload.getJSONObject("format").getInt("sampleRate") == 24_000) { "UNSUPPORTED_FORMAT" }
      }

      "response.done" -> if (incomingId == responseId) {
        if (assistantText.isNotBlank()) {
          workspace = workspace.withTranscriptEntry(
            VoiceTranscriptEntry(
              id = "assistant:$incomingId",
              role = "assistant",
              text = assistantText,
              isFinal = true,
              timestampMs = event.optLong("sentAt", System.currentTimeMillis()),
            ),
          )
        }
        responseDone = true
        if (!payload.optBoolean("audio", true) && assistantText.isNotBlank())
          error = "NO_RESPONSE_AUDIO"
        if (!payload.optBoolean("audio", true) || receivedBytes == 0L) finishResponse()
        else {
          val expectedEpoch = playbackEpoch.get()
          val endCommand = VoicePlaybackCommand.End(incomingId, expectedEpoch)
          if (!playbackQueue.trySend(endCommand).isSuccess) {
            val expectedGeneration = generation
            scope.launch {
              if (expectedGeneration == generation && incomingId == responseId &&
                expectedEpoch == playbackEpoch.get()) {
                runCatching { playbackQueue.send(endCommand) }
              }
            }
          }
        }
      }

      "response.clarification" -> if (incomingId == responseId) {
        clarification = ClarificationRepository.parse(payload, activeConversationId)
        updateMute()
      }

      "response.cancelled" -> if (incomingId == responseId) {
        markCancelledResponse(incomingId)
        triggerLocalBargeInFade(fadeMs = bargeInConfig.localFadeMs)
        finishResponse(restorePlaybackGain = false)
      }

      "session.error" -> {
        val code = payload.optString("code", "VOICE_UNAVAILABLE")
        if (code == "APPROVAL_FAILED" || code == "VOICE_CONFIRM_NOT_ALLOWED") {
          workspace = workspace.copy(resolvingApprovalIds = emptySet())
        }
        if (payload.optBoolean("recoverable")) error = code
        else throw IllegalStateException(code)
      }

      "session.closed" -> throw IllegalStateException(payload.optString("reason", "ENDED"))
    }
  }

  private fun handleAudio(id: String, bytes: ByteArray) {
    if (pendingReply.responseId.isNotEmpty() && id == pendingReply.responseId) {
      firstAudioTiming.received(id, SystemClock.elapsedRealtime())?.let {
        reportFirstAudioMetric(id, "speech_end_to_audio_received", it)
      }
      deferReply(PendingVoiceReply.Audio(id, bytes), bytes.size)
      return
    }
    if (id != responseId || responseDone) return
    firstAudioTiming.received(id, SystemClock.elapsedRealtime())?.let {
      reportFirstAudioMetric(id, "speech_end_to_audio_received", it)
    }
    if (receivedBytes == 0L && speakingUtterances.isNotEmpty() && bargeInConfig.enabled && !bargeInConfig.isAcousticInstant) {
      fadePlayback(0.25f, 60L)
    }
    receivedBytes += bytes.size
    if (!playbackQueue.trySend(VoicePlaybackCommand.Audio(id, playbackEpoch.get(), bytes)).isSuccess) {
      throw IllegalStateException("AUDIO_QUEUE_FULL")
    }
  }

  private fun requestPlaybackFlush(fadeOutMs: Int = 0) {
    val nextEpoch = playbackEpoch.incrementAndGet()
    while (playbackQueue.tryReceive().isSuccess) {
      // Drain stale audio/end commands before sending Flush.
    }
    val flush = VoicePlaybackCommand.Flush(nextEpoch, fadeOutMs = fadeOutMs)
    if (!playbackQueue.trySend(flush).isSuccess) {
      val expectedGeneration = generation
      scope.launch {
        if (expectedGeneration == generation) {
          runCatching { playbackQueue.send(flush) }
        }
      }
    }
  }

  /**
   * Triggers a pop-free 15 ms cosine fade-out on barge-in for both the local PCM16 playback track
   * and any attached Rust `XopcVoiceMediaBridge`. Returns played ms reported by the Rust bridge.
   */
  fun triggerLocalBargeInFade(
    streamId: Int = 0,
    fadeMs: Int = DEFAULT_VOICE_BARGE_IN_FADE_MS,
  ): Int {
    val clampedFadeMs = fadeMs.coerceIn(0, 100)
    val playedMs = voiceMediaBridge?.bargeInFade(streamId, clampedFadeMs) ?: 0
    duckJob?.cancel(); duckJob = null
    playbackGain = 1f
    requestPlaybackFlush(fadeOutMs = clampedFadeMs)
    return playedMs
  }

  private fun reportFirstAudioMetric(id: String, metric: String, durationMs: Long) {
    if (metric != "speech_end_to_audio_received" && connection?.timingMetrics?.contains(metric) != true) return
    send(
      "session.metric",
      JSONObject()
        .put("responseId", id)
        .put("metric", metric)
        .put("durationMs", durationMs.coerceIn(0, 600_000)),
    )
  }

  private fun deferReply(item: PendingVoiceReply, size: Int) {
    pendingReply.add(item, size)
  }

  private fun finishResponse(restorePlaybackGain: Boolean = true) {
    firstAudioTiming.finish(responseId)
    if (restorePlaybackGain) {
      fadePlayback(1f, 0L)
    } else {
      duckJob?.cancel(); duckJob = null
      playbackGain = 1f
    }
    speakingUtterances.clear()
    responseId = ""; responseDone = false; receivedBytes = 0; lastPlayedDurationMs = 0L
    hasReply = false
    speaking = false
    val deferred = pendingReply.take()
    if (deferred.isEmpty()) return
    val session = connection ?: return
    val ready = CompletableDeferred<Unit>()
    ready.complete(Unit)
    for (item in deferred) when (item) {
      is PendingVoiceReply.Event -> handleEvent(item.value, session, ready)
      is PendingVoiceReply.Audio -> handleAudio(item.responseId, item.bytes)
    }
  }

  @SuppressLint("MissingPermission")
  private fun startAudio(current: Int) {
    val inputMin = AudioRecord.getMinBufferSize(16_000, AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT)
    val outputMin = AudioTrack.getMinBufferSize(24_000, AudioFormat.CHANNEL_OUT_MONO,
      AudioFormat.ENCODING_PCM_16BIT)
    require(inputMin > 0 && outputMin > 0) { "AUDIO_UNAVAILABLE" }
    if (!telecomManaged) {
      val focus = audioManager.requestAudioFocus(focusRequest)
      require(focus == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { "AUDIO_FOCUS_UNAVAILABLE" }
      audioFocusAcquired = true
      previousAudioMode = audioManager.mode
      audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
    } else {
      audioFocusAcquired = false
    }
    recorder = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, 16_000,
      AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(inputMin, 2560))
    player = AudioTrack.Builder().setAudioAttributes(voiceAttributes)
      .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
        .setSampleRate(24_000).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
      .setBufferSizeInBytes(maxOf(outputMin, 7_680)).setTransferMode(AudioTrack.MODE_STREAM)
      .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY).build()
    require(recorder?.state == AudioRecord.STATE_INITIALIZED && player?.state == AudioTrack.STATE_INITIALIZED) {
      "AUDIO_UNAVAILABLE"
    }
    val sessionId = recorder!!.audioSessionId
    echoCanceler = createEnabledAudioEffect(
      isAvailable = { AcousticEchoCanceler.isAvailable() },
      create = { AcousticEchoCanceler.create(sessionId) },
    )
    hardwareAecAvailable = echoCanceler != null || detectHardwareAecAvailable()
    noiseSuppressor = createEnabledAudioEffect(
      isAvailable = { NoiseSuppressor.isAvailable() },
      create = { NoiseSuppressor.create(sessionId) },
    )
    gainControl = createEnabledAudioEffect(
      isAvailable = { AutomaticGainControl.isAvailable() },
      create = { AutomaticGainControl.create(sessionId) },
    )
    // Preserve buffering capacity while pre-rolling ~40 ms before audio output starts.
    if (Build.VERSION.SDK_INT >= 31) {
      runCatching { player?.setStartThresholdInFrames(960) }
      val listener = AudioManager.OnCommunicationDeviceChangedListener { device ->
        scope.launch {
          if (current != generation) return@launch
          audioRoute = classifyAudioDevice(device)
          val isSpeakerNow = device?.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
          if (speakerJob?.isActive != true) {
            appliedSpeaker = isSpeakerNow
            speaker = isSpeakerNow
          }
        }
      }
      runCatching {
        audioManager.addOnCommunicationDeviceChangedListener(context.mainExecutor, listener)
        commDeviceListener = listener
      }
    }
    refreshAudioRoute()
    recorder?.startRecording(); player?.play()
    captureJob = scope.launch(Dispatchers.IO) {
      val bytes = ByteArray(640)
      val congestion = VoiceUplinkCongestion()
      try {
        while (isActive && current == generation) {
          val count = recorder?.read(bytes, 0, bytes.size, AudioRecord.READ_BLOCKING) ?: break
          if (count < 0) throw IllegalStateException("CAPTURE_FAILED")
          if (count != 640) continue
          if (captureMuted) continue
          if (connection == null) break
          val ws = socket
          if (ws == null || !socketReady) {
            // Seamlessly hold microphone frames until v4 session.ready / session.resumed completes.
            continue
          }
          if (congestion.observe(ws.queueSize(), SystemClock.elapsedRealtime()) == VoiceCongestion.EXPIRED)
            throw IllegalStateException("INPUT_DROPPED")
          if (captureMuted || !socketReady) continue
          val frame = synchronized(inputStateLock) {
            val sequence = ++inputSequence
            val ts = uplinkTimestampMs
            uplinkTimestampMs = (uplinkTimestampMs + 20L) and 0xffffffffL
            voiceUplinkV4(
              epoch = currentEpoch,
              streamId = uplinkStreamId,
              sequence = sequence,
              timestampMs = ts,
              audio = bytes.copyOf(),
              codec = VOICE_V4_CODEC_PCM_S16LE,
              flags = if (sequence == 1L) VOICE_V4_FLAG_START else 0,
            )
          }
          if (!socketReady || ws !== socket) continue
          if (!ws.send(frame.toByteString())) {
            withContext(Dispatchers.Main.immediate) {
              handleUnexpectedSocketDrop(current)
            }
          }
        }
      } catch (failure: CancellationException) { throw failure }
      catch (failure: Exception) {
        withContext(Dispatchers.Main.immediate) {
          fail(failure.message ?: "CAPTURE_FAILED", current)
        }
      }
    }
    playbackJob = scope.launch(Dispatchers.IO) {
      val tracker = VoicePlaybackTracker()
      var lastPcmTail = ByteArray(0)

      fun rememberPcmTail(chunk: ByteArray, length: Int) {
        if (length < 2) return
        val evenLen = length and 1.inv()
        if (evenLen <= 0) return
        if (evenLen >= BARGE_IN_FADE_TAIL_BYTES) {
          lastPcmTail = chunk.copyOfRange(evenLen - BARGE_IN_FADE_TAIL_BYTES, evenLen)
        } else {
          val combined = ByteArray(minOf(lastPcmTail.size + evenLen, BARGE_IN_FADE_TAIL_BYTES))
          val keepOld = (combined.size - evenLen).coerceAtLeast(0)
          if (keepOld > 0) {
            System.arraycopy(lastPcmTail, lastPcmTail.size - keepOld, combined, 0, keepOld)
          }
          System.arraycopy(chunk, 0, combined, keepOld, evenLen)
          lastPcmTail = combined
        }
      }

      fun currentHeadPosition(): Long =
        (player?.playbackHeadPosition?.toLong() ?: 0L) and 0xffffffffL

      fun maybeReportPlayed(id: String, force: Boolean, head: Long = currentHeadPosition()) {
        if (id != responseId) return
        val playedMs = tracker.nextPlayedAckMs(id, head, SystemClock.elapsedRealtime(), force) ?: return
        lastPlayedDurationMs = playedMs
        send(
          "response.audio.played",
          JSONObject().put("responseId", id).put("playedDurationMs", playedMs),
        )
      }

      suspend fun writeChunk(id: String, frameEpoch: Int, chunk: ByteArray): Boolean {
        var offset = 0
        while (offset < chunk.size && current == generation && id == responseId &&
          frameEpoch == playbackEpoch.get()) {
          val written = player?.write(chunk, offset, chunk.size - offset,
            AudioTrack.WRITE_BLOCKING) ?: return false
          if (current != generation || id != responseId || frameEpoch != playbackEpoch.get()) return true
          if (written <= 0) return false
          rememberPcmTail(chunk, offset + written)
          offset += written
          val firstWrite = tracker.recordWrittenBytes(written)
          firstAudioTiming.buffered(id, SystemClock.elapsedRealtime())?.let {
            reportFirstAudioMetric(id, "speech_end_to_audio_buffered", it)
          }
          if (firstWrite) {
            withContext(Dispatchers.Main.immediate) {
              if (current == generation && id == responseId && frameEpoch == playbackEpoch.get()) {
                speaking = true
              }
            }
          }
          maybeReportPlayed(id, force = false)
        }
        return offset >= chunk.size || current != generation || id != responseId ||
          frameEpoch != playbackEpoch.get()
      }

      suspend fun flushPreRoll(id: String, frameEpoch: Int): Boolean {
        val chunks = tracker.takePreRollChunks()
        if (chunks.isEmpty()) return true
        if (Build.VERSION.SDK_INT >= 31) {
          val preRollFrames = chunks.sumOf { it.size } / 2
          val threshold = if (preRollFrames < 960) maxOf(1, preRollFrames) else 960
          runCatching { player?.setStartThresholdInFrames(threshold) }
        }
        // Capture start frame inside playbackJob immediately before the first write (post-flush).
        tracker.captureStartFrameIfNeeded(currentHeadPosition())
        for (chunk in chunks) {
          if (!writeChunk(id, frameEpoch, chunk)) return false
        }
        return true
      }

      try {
        while (isActive && current == generation) {
          val received = if (tracker.isActive) {
            withTimeoutOrNull(VOICE_PLAYBACK_POLL_INTERVAL_MS) { playbackQueue.receiveCatching() }
          } else {
            playbackQueue.receiveCatching()
          }
          if (received == null) {
            if (current != generation) break
            val activeId = tracker.responseId
            val activeEpoch = tracker.epoch
            if (activeId.isEmpty() || activeId != responseId || activeEpoch != playbackEpoch.get()) {
              tracker.reset()
              continue
            }
            val now = SystemClock.elapsedRealtime()
            if (tracker.shouldFlushPreRoll(now)) {
              if (!flushPreRoll(activeId, activeEpoch)) {
                withContext(Dispatchers.Main.immediate) { fail("PLAYBACK_FAILED", current) }
                break
              }
            }
            if (tracker.preRollFlushed && tracker.bufferedBytes > 0L) {
              val head = currentHeadPosition()
              val drained = tracker.isDrained(head)
              maybeReportPlayed(activeId, force = drained, head = head)
            }
            continue
          }
          if (received.isClosed) break
          when (val command = received.getOrNull() ?: break) {
            is VoicePlaybackCommand.Flush -> {
              val tail = lastPcmTail
              lastPcmTail = ByteArray(0)
              val faded = if (command.fadeOutMs > 0 && tail.isNotEmpty()) {
                applyCosineFadeOutPcm16Le(tail, sampleRate = 24_000, fadeMs = command.fadeOutMs)
              } else {
                ByteArray(0)
              }
              runCatching {
                player?.pause()
                player?.flush()
                if (faded.isNotEmpty()) {
                  if (Build.VERSION.SDK_INT >= 31) {
                    val threshold = minOf(960, maxOf(1, faded.size / 2))
                    runCatching { player?.setStartThresholdInFrames(threshold) }
                  }
                  player?.setVolume(1f)
                  player?.play()
                  player?.write(faded, 0, faded.size, AudioTrack.WRITE_BLOCKING)
                }
              }
              if (faded.isNotEmpty()) {
                delay(command.fadeOutMs.toLong())
                runCatching {
                  player?.pause()
                  player?.flush()
                }
              }
              runCatching {
                if (Build.VERSION.SDK_INT >= 31) {
                  runCatching { player?.setStartThresholdInFrames(960) }
                }
                if (!held) {
                  player?.setVolume(1f)
                  player?.play()
                }
              }
              tracker.reset()
            }
            is VoicePlaybackCommand.Audio -> {
              if (command.responseId != responseId || command.epoch != playbackEpoch.get()) continue
              val now = SystemClock.elapsedRealtime()
              tracker.beginIfNeeded(command.responseId, command.epoch, now)
              if (!tracker.preRollFlushed) {
                if (tracker.bufferPreRoll(command.bytes, now)) {
                  if (!flushPreRoll(command.responseId, command.epoch)) {
                    withContext(Dispatchers.Main.immediate) { fail("PLAYBACK_FAILED", current) }
                    break
                  }
                }
              } else {
                if (!writeChunk(command.responseId, command.epoch, command.bytes)) {
                  withContext(Dispatchers.Main.immediate) { fail("PLAYBACK_FAILED", current) }
                  break
                }
              }
            }
            is VoicePlaybackCommand.End -> {
              if (command.responseId != responseId || command.epoch != playbackEpoch.get()) continue
              if (command.responseId != tracker.responseId || command.epoch != tracker.epoch) {
                withContext(Dispatchers.Main.immediate) {
                  if (current == generation && command.responseId == responseId &&
                    command.epoch == playbackEpoch.get()) {
                    finishResponse()
                  }
                }
                tracker.reset()
                continue
              }
              if (tracker.hasPendingPreRoll) {
                if (!flushPreRoll(command.responseId, command.epoch)) {
                  withContext(Dispatchers.Main.immediate) { fail("PLAYBACK_FAILED", current) }
                  break
                }
              }
              val deadline = SystemClock.elapsedRealtime() + 15_000
              while (current == generation && command.responseId == responseId &&
                command.epoch == playbackEpoch.get() &&
                !tracker.isDrained(currentHeadPosition()) &&
                SystemClock.elapsedRealtime() < deadline) {
                maybeReportPlayed(command.responseId, force = false)
                delay(VOICE_PLAYBACK_POLL_INTERVAL_MS)
              }
              if (current == generation && command.responseId == responseId &&
                command.epoch == playbackEpoch.get()) {
                val finalHead = currentHeadPosition()
                maybeReportPlayed(command.responseId, force = true, head = finalHead)
                val drained = tracker.isDrained(finalHead)
                tracker.reset()
                withContext(Dispatchers.Main.immediate) {
                  if (current != generation || command.responseId != responseId ||
                    command.epoch != playbackEpoch.get()) return@withContext
                  if (!drained) fail("PLAYBACK_STALLED", current)
                  else finishResponse()
                }
              } else {
                tracker.reset()
              }
            }
          }
        }
      } catch (failure: CancellationException) { throw failure }
      catch (_: Exception) {
        withContext(Dispatchers.Main.immediate) { fail("PLAYBACK_FAILED", current) }
      }
    }
  }

  private inline fun <T : AudioEffect> createEnabledAudioEffect(
    isAvailable: () -> Boolean,
    create: () -> T?,
  ): T? {
    val available = runCatching(isAvailable).getOrDefault(false)
    if (!available) return null
    val effect = runCatching(create).getOrNull() ?: return null
    val status = runCatching { effect.setEnabled(true) }.getOrElse {
      runCatching { effect.release() }
      return null
    }
    if (status != AudioEffect.SUCCESS) {
      runCatching { effect.release() }
      return null
    }
    return effect
  }

  fun changeMuted(value: Boolean) {
    requestedMute = value
    updateMute()
  }

  private fun updateMute() {
    val requiresTapApproval = workspace.pendingApprovals.any { it.requiresExplicitTap }
    val value = held || voiceInputShouldMute(requestedMute, clarification != null, requiresTapApproval)
    if (muted && !value) synchronized(inputStateLock) {
      uplinkStreamId = if (uplinkStreamId >= 0xffffffffL) 1L else uplinkStreamId + 1L
      inputSequence = 0L
    }
    muted = value
    captureMuted = value
    if (value && speakingUtterances.isNotEmpty()) {
      speakingUtterances.clear()
      fadePlayback(1f, 120L)
    }
    VoiceCallForegroundController.updateCallState(context, held = held, muted = value)
    send("input.mute", JSONObject().put("muted", value))
  }

  private fun handleTelecomHold() {
    if (held) return
    held = true
    updateMute()
    if (playbackJob?.isActive == true) {
      triggerLocalBargeInFade(fadeMs = bargeInConfig.localFadeMs)
    } else {
      runCatching { player?.pause() }
    }
  }

  private fun handleTelecomResume() {
    if (!held) return
    held = false
    duckJob?.cancel(); duckJob = null
    playbackGain = 1f
    runCatching {
      player?.setVolume(1f)
      player?.play()
    }
    updateMute()
    refreshAudioRoute()
  }

  private suspend fun applySpeakerRouteWithTelecom(requested: Boolean): Boolean {
    if (telecomManaged && telecomCoordinator.requestSpeaker(requested)) {
      return true
    }
    return withContext(Dispatchers.IO) { runCatching { applySpeakerRoute(requested) }.isSuccess }
  }

  fun changeSpeaker(value: Boolean) {
    if (phase != "connected" || speaker == value) return
    speaker = value
    if (error == "ROUTE_CHANGE_FAILED") error = ""
    if (speakerJob?.isActive == true) return
    val current = generation
    speakerJob = scope.launch {
      while (current == generation && speaker != appliedSpeaker) {
        val requested = speaker
        val succeeded = applySpeakerRouteWithTelecom(requested)
        if (current != generation) return@launch
        if (succeeded) {
          appliedSpeaker = requested
        } else if (speaker == requested) {
          speaker = appliedSpeaker
          error = "ROUTE_CHANGE_FAILED"
        }
      }
    }
  }

  private fun classifyAudioDevice(device: AudioDeviceInfo?): String {
    if (device == null) return "system"
    val type = device.type
    if ((Build.VERSION.SDK_INT >= 31 && type == AudioDeviceInfo.TYPE_BLE_HEADSET) ||
      type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
      type == AudioDeviceInfo.TYPE_HEARING_AID) {
      return "bluetooth"
    }
    if (type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
      type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
      type == AudioDeviceInfo.TYPE_USB_HEADSET ||
      type == AudioDeviceInfo.TYPE_USB_DEVICE) {
      return "headset"
    }
    return when (type) {
      AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "speaker"
      AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "earpiece"
      else -> "system"
    }
  }

  private fun preferredExternalCommunicationDevice(devices: List<AudioDeviceInfo>): AudioDeviceInfo? {
    val bluetooth = devices.firstOrNull { device ->
      (Build.VERSION.SDK_INT >= 31 && device.type == AudioDeviceInfo.TYPE_BLE_HEADSET) ||
        device.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
        device.type == AudioDeviceInfo.TYPE_HEARING_AID
    }
    if (bluetooth != null) return bluetooth
    return devices.firstOrNull { device ->
      device.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
        device.type == AudioDeviceInfo.TYPE_USB_HEADSET ||
        device.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
        device.type == AudioDeviceInfo.TYPE_USB_DEVICE
    }
  }

  private fun resolveCurrentAudioRoute(): String {
    if (Build.VERSION.SDK_INT >= 31) {
      val current = runCatching { audioManager.communicationDevice }.getOrNull()
      if (current != null) return classifyAudioDevice(current)
      val available = runCatching { audioManager.availableCommunicationDevices }.getOrDefault(emptyList())
      val preferred = preferredExternalCommunicationDevice(available)
      if (preferred != null) return classifyAudioDevice(preferred)
      return if (available.any { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }) "earpiece" else "system"
    }
    @Suppress("DEPRECATION")
    if (audioManager.isSpeakerphoneOn) return "speaker"
    @Suppress("DEPRECATION")
    if (audioManager.isBluetoothScoOn) return "bluetooth"
    val outputs = runCatching { audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).toList() }
      .getOrDefault(emptyList())
    val wiredHeadset = outputs.firstOrNull { device ->
      device.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
        device.type == AudioDeviceInfo.TYPE_USB_HEADSET ||
        device.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
        device.type == AudioDeviceInfo.TYPE_USB_DEVICE
    }
    return if (wiredHeadset != null) classifyAudioDevice(wiredHeadset) else "earpiece"
  }

  private fun refreshAudioRoute() {
    val resolved = resolveCurrentAudioRoute()
    scope.launch { audioRoute = resolved }
  }

  @Suppress("DEPRECATION")
  private fun startBluetoothScoIfPresent() {
    val outputs = runCatching { audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).toList() }
      .getOrDefault(emptyList())
    if (outputs.any { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }) {
      audioManager.startBluetoothSco()
      audioManager.isBluetoothScoOn = true
    }
  }

  private fun applySpeakerRoute(value: Boolean) {
    if (Build.VERSION.SDK_INT >= 31) {
      val devices = audioManager.availableCommunicationDevices
      if (value) {
        val speakerDevice = devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
          ?: throw IllegalStateException("ROUTE_CHANGE_FAILED")
        require(audioManager.setCommunicationDevice(speakerDevice)) { "ROUTE_CHANGE_FAILED" }
      } else {
        val preferredExternal = preferredExternalCommunicationDevice(devices)
        val routedExternal = preferredExternal != null &&
          runCatching { audioManager.setCommunicationDevice(preferredExternal) }.getOrDefault(false)
        if (!routedExternal) {
          audioManager.clearCommunicationDevice()
        }
      }
    } else {
      @Suppress("DEPRECATION")
      if (value) {
        if (audioManager.isBluetoothScoOn) {
          runCatching {
            audioManager.isBluetoothScoOn = false
            audioManager.stopBluetoothSco()
          }
        }
        audioManager.isSpeakerphoneOn = true
      } else {
        audioManager.isSpeakerphoneOn = false
        runCatching { startBluetoothScoIfPresent() }
      }
    }
    refreshAudioRoute()
  }

  fun stopReply() {
    if (taskId.isNotEmpty()) {
      if (!taskCancelling) {
        taskCancelling = true
        send("task.cancel", JSONObject().put("taskId", taskId))
      }
      return
    }
    val id = responseId
    if (id.isEmpty()) return
    val rustPlayedMs = triggerLocalBargeInFade(fadeMs = bargeInConfig.localFadeMs).toLong()
    val playedMs = maxOf(lastPlayedDurationMs, rustPlayedMs)
    markCancelledResponse(id)
    finishResponse(restorePlaybackGain = false)
    if (bargeInConfig.isAcousticInstant) {
      sendRaw(voiceBargeInLocalMessage(responseId = id, playedDurationMs = playedMs))
    } else {
      send("response.stop_playback", JSONObject().put("responseId", id))
    }
  }

  /**
   * Submits an approval decision directly over the Voice Protocol v4 WebSocket (zero HTTP polling).
   * Safety guard: blocks `source == "voice"` when `riskLevel == "high"` or `!allowVoiceConfirm`.
   */
  fun submitApprovalDecision(
    requestId: String,
    allow: Boolean,
    source: String = "tap",
    spokenUtteranceId: String? = null,
  ): Boolean {
    val pending = workspace.pendingApprovals.firstOrNull { it.requestId == requestId } ?: return false
    if (requestId in workspace.resolvingApprovalIds) return false
    if (source == "voice" && pending.requiresExplicitTap) {
      error = "VOICE_CONFIRM_NOT_ALLOWED"
      return false
    }
    val ws = socket.takeIf { socketReady } ?: run {
      error = "APPROVAL_FAILED"
      return false
    }
    workspace = workspace.withApprovalResolving(requestId)
    val sent = runCatching {
      ws.send(
        voiceApprovalDecisionMessage(
          requestId = requestId,
          decision = if (allow) "approve" else "reject",
          source = source,
          spokenUtteranceId = spokenUtteranceId,
        ),
      )
    }.getOrDefault(false)
    if (!sent) {
      workspace = workspace.withApprovalResolveFailed(requestId)
      error = "APPROVAL_FAILED"
      return false
    }
    return true
  }

  /**
   * Sends a base64 image or screen snapshot over the active v4 control WebSocket without
   * interrupting audio capture or playback.
   */
  fun sendVoiceMultimodalAttachment(
    mimeType: String,
    dataBase64: String,
    kind: String = "image",
    caption: String? = null,
    byteSize: Int = 0,
  ): Boolean {
    val ws = socket.takeIf { socketReady } ?: return false
    if (phase != "connected") return false
    val urlOrBase64Ref = if (dataBase64.startsWith("data:") ||
      dataBase64.startsWith("https://") ||
      dataBase64.startsWith("http://")) {
      dataBase64
    } else {
      "data:$mimeType;base64,$dataBase64"
    }
    if (urlOrBase64Ref.length > VOICE_V4_MAX_ATTACHMENT_REF_BYTES) return false
    val attachmentId = UUID.randomUUID().toString()
    val payload = runCatching {
      voiceMultimodalAttachmentMessage(
        attachmentId = attachmentId,
        mimeType = mimeType,
        urlOrBase64Ref = urlOrBase64Ref,
        kind = kind,
        caption = caption,
      )
    }.getOrNull() ?: return false
    val sent = ws.send(payload)
    if (sent) {
      workspace = workspace.withSentAttachment(
        VoiceSentAttachment(
          attachmentId = attachmentId,
          mimeType = mimeType,
          kind = kind,
          caption = caption?.trim().orEmpty(),
          byteSize = byteSize,
          sentAtMs = System.currentTimeMillis(),
        ),
      )
    }
    return sent
  }

  /**
   * Downscales and JPEG-compresses a picked visual media URI on IO threads, then injects it via
   * `input.multimodal_attachment` without interrupting the live voice call.
   */
  suspend fun sendVoiceImageUri(uri: Uri, caption: String? = null): Boolean {
    if (phase != "connected" || socket == null || !socketReady || workspace.attachmentSending) return false
    workspace = workspace.copy(attachmentSending = true)
    return try {
      val compressed = withContext(Dispatchers.IO) {
        compressUriToVoiceJpeg(uri)
      }
      if (compressed == null) {
        workspace = workspace.copy(attachmentSending = false)
        return false
      }
      val base64 = Base64.encodeToString(compressed, Base64.NO_WRAP)
      val sent = sendVoiceMultimodalAttachment(
        mimeType = "image/jpeg",
        dataBase64 = base64,
        kind = "image",
        caption = caption,
        byteSize = compressed.size,
      )
      if (!sent) workspace = workspace.copy(attachmentSending = false)
      sent
    } catch (failure: CancellationException) {
      workspace = workspace.copy(attachmentSending = false)
      throw failure
    } catch (_: Exception) {
      workspace = workspace.copy(attachmentSending = false)
      false
    }
  }

  private fun compressUriToVoiceJpeg(uri: Uri): ByteArray? {
    val raw = context.contentResolver.openInputStream(uri)?.use { stream ->
      val out = ByteArrayOutputStream()
      val buf = ByteArray(16_384)
      var total = 0
      while (true) {
        val read = stream.read(buf)
        if (read <= 0) break
        total += read
        if (total > ImageUploadOptimizer.MAX_SOURCE_BYTES) return null
        out.write(buf, 0, read)
      }
      out.toByteArray()
    } ?: return null
    if (raw.isEmpty()) return null

    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(raw, 0, raw.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    val initialDim = 1_024
    val decodeOptions = BitmapFactory.Options().apply {
      inSampleSize = ImageUploadOptimizer.computeInSampleSize(bounds.outWidth, bounds.outHeight, initialDim)
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val initialBitmap = BitmapFactory.decodeByteArray(raw, 0, raw.size, decodeOptions) ?: return null
    var working = initialBitmap
    val attempts = listOf(1024 to 78, 768 to 68, 640 to 58, 480 to 48, 320 to 40)
    var best: ByteArray? = null
    try {
      for ((dim, quality) in attempts) {
        val (fitW, fitH) = ImageUploadOptimizer.computeFitDimensions(working.width, working.height, dim)
        if (working.width > fitW || working.height > fitH) {
          val scaled = Bitmap.createScaledBitmap(working, fitW, fitH, true)
          if (working !== initialBitmap && !working.isRecycled) working.recycle()
          working = scaled
        }
        val out = ByteArrayOutputStream()
        if (!working.compress(Bitmap.CompressFormat.JPEG, quality, out)) continue
        val candidate = out.toByteArray()
        if (candidate.isEmpty()) continue
        if (best == null || candidate.size < best.size) best = candidate
        if (candidate.size <= VOICE_ATTACHMENT_TARGET_RAW_BYTES) return candidate
      }
    } finally {
      if (working !== initialBitmap && !working.isRecycled) working.recycle()
      if (!initialBitmap.isRecycled) initialBitmap.recycle()
    }
    return best?.takeIf { it.size <= VOICE_ATTACHMENT_MAX_RAW_BYTES }
  }

  /** Reports a media transport fallback (e.g., QUIC-Opus -> WebSocket) without dropping the call. */
  fun sendMediaTransportFallback(
    from: String = negotiatedMedia.transport,
    to: String = "websocket-pcm",
    reason: String,
  ): Boolean {
    val ws = socket.takeIf { socketReady } ?: return false
    val message = runCatching {
      voiceMediaTransportFallbackMessage(from = from, to = to, reason = reason)
    }.getOrNull() ?: return false
    val sent = ws.send(message)
    if (sent) {
      negotiatedMedia = negotiatedMedia.copy(
        transport = to,
        codec = if (to == "websocket-opus") "opus" else "pcm_s16le",
      )
    }
    return sent
  }

  private fun fadePlayback(target: Float, durationMs: Long) {
    duckJob?.cancel(); duckJob = null
    if (durationMs == 0L) {
      playbackGain = target
      runCatching { player?.setVolume(target) }
      return
    }
    val startGain = playbackGain
    duckJob = scope.launch {
      repeat(4) { step ->
        delay(durationMs / 4)
        playbackGain = startGain + (target - startGain) * (step + 1) / 4
        runCatching { player?.setVolume(playbackGain) }
      }
    }
  }

  private fun pauseDurationCounter() {
    durationJob?.cancel()
    durationJob = null
    if (connectedSinceMs > 0L) {
      accumulatedConnectedMs += (SystemClock.elapsedRealtime() - connectedSinceMs).coerceAtLeast(0L)
      connectedSinceMs = 0L
      connectedDurationMs = accumulatedConnectedMs
    }
  }

  fun onBackground() {
    if (!isActiveVoicePhase(phase)) return
    ++generation
    pauseDurationCounter()
    reconnectJob?.cancel(); reconnectJob = null
    resumeJob?.cancel(); resumeJob = null; resumingSession = false
    val previous = cleanupJob
    phase = "paused"; error = "background"; speaking = false
    cleanupJob = scope.launch { previous?.join(); release() }
  }

  suspend fun onForeground() {
    if (phase != "paused" || error != "background" || activeConversationId.isEmpty()) return
    start(activeConversationId, fresh = false)
  }

  private var clarificationAttempt: Triple<String, ClarificationCommand, String>? = null
  suspend fun answerClarification(command: ClarificationCommand) {
    val pending = clarification ?: return
    if (clarificationBusy || pending.expired()) return
    val previous = clarificationAttempt
    val key = if (previous?.first == pending.id && previous.second == command) previous.third else UUID.randomUUID().toString()
    clarificationAttempt = Triple(pending.id, command, key)
    clarificationBusy = true
    try {
      respond(pending.id, pending.version, command.action, command.body(pending.version, key).toString())
      if (clarification?.id == pending.id) { clarification = null; clarificationAttempt = null; updateMute() }
    } catch (failure: CancellationException) { throw failure }
    catch (failure: Exception) { error = failure.message ?: "CLARIFICATION_FAILED" }
    finally { clarificationBusy = false }
  }

  private fun send(type: String, payload: JSONObject) {
    if (!socketReady) return
    socket?.send(voiceClientEvent(type, payload))
  }

  private fun sendRaw(message: String) {
    if (!socketReady) return
    socket?.send(message)
  }

  private fun fail(reason: String, current: Int) {
    if (current != generation) return
    ++generation
    pauseDurationCounter()
    resumeJob?.cancel(); resumeJob = null; resumingSession = false
    error = reason
    if (connectedAt > 0 && SystemClock.elapsedRealtime() - connectedAt >= 30_000)
      reconnectAttempt = 0
    val retryDelay = voiceReconnectDelay(reason, reconnectAttempt)
    phase = if (retryDelay == null) "paused" else "recovering"
    val targetId = activeConversationId
    val expected = generation
    cleanupJob = scope.launch {
      release(waitForCancellation = retryDelay == null)
      if (retryDelay != null && expected == generation && targetId.isNotEmpty()) {
        reconnectAttempt++
        reconnectJob = scope.launch {
          delay(retryDelay)
          if (expected == generation && phase == "recovering")
            start(targetId, fresh = false)
        }
      }
    }
  }

  suspend fun stop() {
    ++generation
    val currentJob = currentCoroutineContext()[Job]
    reconnectJob?.let { if (it !== currentJob) it.cancel() }
    reconnectJob = null
    resumeJob?.cancel(); resumeJob = null; resumingSession = false
    durationJob?.cancel(); durationJob = null
    accumulatedConnectedMs = 0L
    connectedSinceMs = 0L
    connectedDurationMs = 0L
    cleanupJob?.join(); cleanupJob = null
    phase = "idle"; error = ""; clarification = null
    workspace = VoiceWorkspaceUiState()
    pickingVisualMedia = false
    taskId = ""; taskCancelling = false; activity = ""
    speaking = false
    audioRoute = "system"
    release()
  }

  private suspend fun release(waitForCancellation: Boolean = true) {
    pauseDurationCounter()
    val retired = connection
    connection = null
    val cancellation = retired?.let { session -> scope.launch(Dispatchers.IO) {
      runCatching { withTimeout(6_000) { cancel(session) } }
    } }
    resumeJob?.cancel(); resumeJob = null; resumingSession = false
    pathProbeJob?.cancel(); pathProbeJob = null
    networkCallback?.let { callback -> runCatching { connectivity?.unregisterNetworkCallback(callback) } }
    networkCallback = null
    if (Build.VERSION.SDK_INT >= 31) {
      commDeviceListener?.let { listener ->
        runCatching { audioManager.removeOnCommunicationDeviceChangedListener(listener) }
      }
      commDeviceListener = null
    }
    speakerJob?.join(); speakerJob = null
    duckJob?.cancel(); duckJob = null; playbackGain = 1f
    speakingUtterances.clear()
    playbackEpoch.incrementAndGet()
    val prevPlaybackJob = playbackJob
    captureJob?.cancel(); playbackJob?.cancel(); heartbeatJob?.cancel()
    captureJob = null; playbackJob = null; heartbeatJob = null
    playbackQueue.close()
    val wasReady = socketReady
    socketReady = false
    if (wasReady) {
      socket?.send(voiceClientEvent("session.stop", JSONObject().put("reason", "user_finished")))
    }
    socket?.close(1000, "end"); socket = null
    withContext(Dispatchers.IO) {
      val aec = echoCanceler; echoCanceler = null
      runCatching { aec?.release() }
      val ns = noiseSuppressor; noiseSuppressor = null
      runCatching { ns?.release() }
      val agc = gainControl; gainControl = null
      runCatching { agc?.release() }
      val capture = recorder; recorder = null
      runCatching { capture?.stop() }; runCatching { capture?.release() }
      val output = player; player = null
      runCatching { output?.pause() }
      withTimeoutOrNull(300L) { prevPlaybackJob?.join() }
      runCatching { output?.release() }
    }
    val bridge = voiceMediaBridge; voiceMediaBridge = null
    runCatching { bridge?.close() }
    telecomCoordinator.endCall()
    telecomManaged = false
    held = false
    if (audioFocusAcquired) {
      runCatching { audioManager.abandonAudioFocusRequest(focusRequest) }
      audioFocusAcquired = false
    }
    if (Build.VERSION.SDK_INT >= 31) runCatching { audioManager.clearCommunicationDevice() }
    else {
      @Suppress("DEPRECATION")
      runCatching {
        if (audioManager.isBluetoothScoOn) {
          audioManager.isBluetoothScoOn = false
          audioManager.stopBluetoothSco()
        }
        audioManager.isSpeakerphoneOn = false
      }
    }
    previousAudioMode?.let { oldMode ->
      runCatching {
        if (audioManager.mode == AudioManager.MODE_IN_COMMUNICATION) audioManager.mode = oldMode
      }
    }
    previousAudioMode = null
    if (waitForCancellation) cancellation?.join()
    lastActivityAt = 0L
    pingPending = false
    responseId = ""; responseDone = false; receivedBytes = 0; lastPlayedDurationMs = 0L
    hasReply = false
    streamToResponse.clear()
    cancelledResponses.clear()
    pendingReply.reset()
    firstAudioTiming.reset()
    captureMuted = false
    taskId = ""; taskCancelling = false; activity = ""; clarification = null
    workspace = workspace.copy(pendingApprovals = emptyList(), resolvingApprovalIds = emptySet(), attachmentSending = false)
    eventSequence = 0; audioSequence = 0L
    currentEpoch = 1
    bargeInConfig = VoiceBargeInConfig()
    negotiatedMedia = VoiceNegotiatedMedia()
    synchronized(inputStateLock) {
      inputSequence = 0L
      uplinkStreamId = 1L
      uplinkTimestampMs = 0L
    }
  }

  internal companion object {
    const val PLAYBACK_QUEUE_CAPACITY = 128
    // 15 ms @ 24 kHz 16-bit mono = 360 samples = 720 bytes.
    const val BARGE_IN_FADE_TAIL_BYTES = 720
    // Target <= 84 KB raw JPEG so base64 data URI stays comfortably below the 128 KB v4 limit.
    const val VOICE_ATTACHMENT_TARGET_RAW_BYTES = 84_000
    const val VOICE_ATTACHMENT_MAX_RAW_BYTES = 92_000
    val RESUME_BACKOFF_DELAYS_MS = longArrayOf(300L, 600L, 1_200L, 2_400L, 4_000L, 6_000L)

    fun detectHardwareAecAvailable(): Boolean =
      runCatching { AcousticEchoCanceler.isAvailable() }.getOrDefault(false)
  }
}
