package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ClarificationRepository
import ai.xopc.mobile.gateway.ClarificationRequest
import ai.xopc.mobile.gateway.ClarificationCommand

import ai.xopc.mobile.gateway.DeviceRequestProof
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.VoiceCallConnection
import ai.xopc.mobile.gateway.VOICE_PROXY_WS_PATH
import ai.xopc.mobile.gateway.parseVoiceDownlink
import ai.xopc.mobile.gateway.voiceClientEvent
import ai.xopc.mobile.gateway.voiceUplink
import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioFocusRequest
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.net.ConnectivityManager
import android.net.Network
import android.os.SystemClock
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import ai.xopc.mobile.gateway.XopcLinkLoopback
import ai.xopc.mobile.gateway.withLoopbackNoProxy
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

data class VoiceApproval(val id: String, val actionId: String, val conversationId: String)

private sealed interface PendingVoiceReply {
  data class Event(val value: JSONObject) : PendingVoiceReply
  data class Audio(val responseId: String, val bytes: ByteArray) : PendingVoiceReply
}

/** One scoped voice call. Socket callbacks only update Compose state through the main scope. */
internal class RealtimeVoiceController(private val context: Context, private val scope: CoroutineScope,
  private val create: suspend (String, String, String, Boolean) -> VoiceCallConnection,
  private val cancel: suspend (VoiceCallConnection) -> Unit,
  private val respond: suspend (String, Int, String, String) -> Unit,
  private val pendingApproval: suspend (String) -> VoiceApproval?,
  private val respondApproval: suspend (VoiceApproval, Boolean) -> Unit) {
  var phase by mutableStateOf("idle"); private set
  var error by mutableStateOf(""); private set
  var userText by mutableStateOf(""); private set
  var assistantText by mutableStateOf(""); private set
  var speaking by mutableStateOf(false); private set
  var muted by mutableStateOf(false); private set
  var speaker by mutableStateOf(false); private set
  var mode by mutableStateOf("auto"); private set
  var clarification by mutableStateOf<ClarificationRequest?>(null); private set
  var clarificationBusy by mutableStateOf(false); private set
  var approval by mutableStateOf<VoiceApproval?>(null); private set
  var approvalBusy by mutableStateOf(false); private set
  var taskId by mutableStateOf(""); private set
  var taskCancelling by mutableStateOf(false); private set
  var activity by mutableStateOf(""); private set
  var hasReply by mutableStateOf(false); private set

  private val client = OkHttpClient.Builder().withLoopbackNoProxy().followRedirects(false).pingInterval(15, TimeUnit.SECONDS).build()
  @Volatile private var generation = 0
  @Volatile private var connection: VoiceCallConnection? = null
  @Volatile private var socket: WebSocket? = null
  private var recorder: AudioRecord? = null
  @Volatile private var player: AudioTrack? = null
  private var captureJob: Job? = null
  private var playbackJob: Job? = null
  private var heartbeatJob: Job? = null
  private var approvalJob: Job? = null
  private var duckJob: Job? = null
  private var cleanupJob: Job? = null
  private var reconnectJob: Job? = null
  private var reconnectAttempt = 0
  private var activeConversationId = ""
  private var connectedAt = 0L
  private var lastActivityAt = 0L
  private var pingPending = false
  private val connectivity = context.getSystemService(ConnectivityManager::class.java)
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  private var pathProbeJob: Job? = null
  var requestedMute by mutableStateOf(false); private set
  private var appliedSpeaker = false
  private var speakerJob: Job? = null
  @Volatile private var captureMuted = false
  private var playbackQueue = Channel<Pair<String, ByteArray>>(64)
  private var eventSequence = 0
  private var audioSequence = 0
  private val inputStateLock = Any()
  private var inputSequence = 0
  private var utteranceId = UUID.randomUUID().toString()
  @Volatile private var responseId = ""
  private var responseDone = false
  private var receivedBytes = 0L
  private val firstAudioTiming = VoiceFirstAudioTiming()
  private val pendingReply = VoiceDeferredReplies<PendingVoiceReply>()
  @Volatile private var bufferedBytes = 0L
  private var responseStartFrame = 0L
  @Volatile private var playbackEpoch = 0
  private var playbackGain = 1f
  private val speakingUtterances = mutableSetOf<String>()
  private var audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private var previousAudioMode: Int? = null
  private val voiceAttributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
  private val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
    .setAudioAttributes(voiceAttributes)
    .setOnAudioFocusChangeListener { change ->
      if (change == AudioManager.AUDIOFOCUS_LOSS ||
        change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
        scope.launch { if (phase == "connected") fail("CAPTURE_INTERRUPTED", generation) }
    }.build()

  private var logicalCallId = UUID.randomUUID().toString()

  suspend fun start(conversationId: String, selectedMode: String, fresh: Boolean = true) {
    if (fresh) { reconnectAttempt = 0; logicalCallId = UUID.randomUUID().toString() }
    val restoreMute = !fresh && requestedMute
    val restoreSpeaker = !fresh && speaker
    stop()
    playbackQueue = Channel(64)
    val current = ++generation
    activeConversationId = conversationId
    connectedAt = 0L
    mode = selectedMode; phase = "connecting"; error = ""; userText = ""; assistantText = ""
    speaking = false
    clarification = null; approval = null; taskId = ""; taskCancelling = false; activity = ""
    requestedMute = restoreMute; muted = restoreMute
    captureMuted = restoreMute; speaker = restoreSpeaker; appliedSpeaker = false
    try {
      require(ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
        PackageManager.PERMISSION_GRANTED) { "MICROPHONE_PERMISSION_REQUIRED" }
      val session = create(conversationId, selectedMode, logicalCallId, !fresh)
      if (current != generation) { cancel(session); return }
      connection = session
      captureMuted = true
      coroutineScope {
        val opening = async(start = CoroutineStart.UNDISPATCHED) { openSocket(session, fresh, current) }
        startAudio(current)
        if (restoreSpeaker) {
          val applied = withContext(Dispatchers.IO) { runCatching { applySpeakerRoute(true) }.isSuccess }
          if (current != generation) return@coroutineScope
          appliedSpeaker = applied
          speaker = applied
        }
        opening.await()
      }
      if (current != generation) return
      require(recorder?.recordingState == AudioRecord.RECORDSTATE_RECORDING &&
        player?.playState == AudioTrack.PLAYSTATE_PLAYING) { "AUDIO_UNAVAILABLE" }
      phase = "connected"
      connectedAt = SystemClock.elapsedRealtime()
      lastActivityAt = connectedAt
      pingPending = false
      if (session.greetingResponseId != null) send("session.output_ready", JSONObject().put("connectionEpoch", session.connectionEpoch))
      updateMute()
      heartbeatJob = scope.launch {
        val started = SystemClock.elapsedRealtime()
        while (isActive && current == generation) {
          delay(5_000)
          if (current != generation) break
          if (SystemClock.elapsedRealtime() - started >= session.maxSessionMs) {
            fail("TIME_LIMIT", current); break
          }
          if (SystemClock.elapsedRealtime() - lastActivityAt >= 15_000) {
            fail("NETWORK", current); break
          }
          probeConnection()
        }
      }
      watchNetwork(current)
      approvalJob = scope.launch {
        while (isActive && current == generation && phase == "connected") {
          runCatching { pendingApproval(conversationId) }.onSuccess { found ->
            approval = found
            updateMute()
          }
          delay(3_000)
        }
      }
    } catch (failure: CancellationException) { throw failure }
    catch (failure: Exception) {
      val staleReservation = !fresh && failure is GatewayHttpException && failure.status == 409 && failure.code == "SESSION_CONFLICT"
      fail(if (failure is java.io.IOException || staleReservation) "NETWORK" else failure.message ?: "VOICE_UNAVAILABLE", current)
    }
  }

  private suspend fun openSocket(session: VoiceCallConnection, fresh: Boolean, current: Int) {
    val started = AtomicBoolean(false)
    val path = if (!fresh && reconnectAttempt % 2 == 1) VOICE_PROXY_WS_PATH else session.websocketPath
    try { connect(session, path, current, started) }
    catch (failure: CancellationException) { throw failure }
    catch (failure: Exception) {
      if (current != generation) return
      // A session.start may consume the ticket even if session.ready never arrives.
      if (started.get() || path == VOICE_PROXY_WS_PATH || failure.message == "PROTOCOL_ERROR") throw failure
      connect(session, VOICE_PROXY_WS_PATH, current, started)
    }
  }

  private fun probeConnection() {
    if (pingPending) return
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
            if (current == generation && lastActivityAt < started) fail("NETWORK", current)
          }
        }
      }
    }
    runCatching { manager.registerDefaultNetworkCallback(callback) }.onSuccess { networkCallback = callback }
  }

  private suspend fun connect(session: VoiceCallConnection, path: String, current: Int, started: AtomicBoolean) {
    val ready = CompletableDeferred<Unit>()
    var socketForAttempt: WebSocket? = null
    val attemptClosed = AtomicBoolean(false)
    val listener = object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        if (current != generation || attemptClosed.get()) return
        socketForAttempt = webSocket
        started.set(true)
        webSocket.send(voiceClientEvent("session.start", JSONObject()
          .put("sessionId", session.sessionId).put("ticket", session.ticket)))
      }
      override fun onMessage(webSocket: WebSocket, text: String) {
        scope.launch {
          if (current != generation || webSocket !== socketForAttempt || webSocket !== socket) return@launch
          try {
            val event = JSONObject(text)
            require(event.getInt("protocolVersion") == 3 &&
              event.getString("sessionId") == session.sessionId &&
              event.getInt("seq") == eventSequence + 1) { "PROTOCOL_ERROR" }
            eventSequence++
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
            val frame = parseVoiceDownlink(bytes.toByteArray())
            require(frame.epoch == session.connectionEpoch && frame.sequence == audioSequence + 1) {
              "PROTOCOL_ERROR"
            }
            audioSequence++
            lastActivityAt = SystemClock.elapsedRealtime()
            handleAudio(frame.responseId, frame.audio)
          } catch (failure: Exception) { fail(failure.message ?: "PROTOCOL_ERROR", current) }
        }
      }
      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        scope.launch {
          if (current != generation || webSocket !== socketForAttempt || webSocket !== socket) return@launch
          if (!ready.isCompleted) ready.completeExceptionally(IllegalStateException("NETWORK"))
          else fail("NETWORK", current)
        }
      }
      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        scope.launch {
          if (current != generation || webSocket !== socketForAttempt || webSocket !== socket) return@launch
          if (!ready.isCompleted) ready.completeExceptionally(IllegalStateException("NETWORK"))
          else if (phase == "connected") fail("NETWORK", current)
        }
      }
    }
    val wsBuilder = XopcLinkLoopback.socketRequest(session.origin, path)
    if (session.bearer.startsWith("xopc_at_")) {
      val connectionProof = withContext(Dispatchers.IO) { DeviceRequestProof.connection(session.origin, path, session.ticket) }
      wsBuilder.header("X-Xopc-Proof", connectionProof)
    } else {
      wsBuilder.header("Authorization", "Bearer ${session.bearer}")
        .header("x-xopc-client-kind", ai.xopc.mobile.gateway.CLOUD_CLIENT_KIND)
    }
    val attempt = client.newWebSocket(wsBuilder.build(), listener)
    socketForAttempt = attempt
    socket = attempt
    try { awaitVoiceReady(ready) }
    catch (failure: Exception) {
      attemptClosed.set(true)
      attempt.cancel()
      if (socket === attempt) socket = null
      eventSequence = 0; audioSequence = 0
      throw failure
    }
  }

  private fun handleEvent(event: JSONObject, session: VoiceCallConnection,
    ready: CompletableDeferred<Unit>) {
    val payload = event.getJSONObject("payload")
    val incomingId = payload.optString("responseId")
    if (pendingReply.responseId.isNotEmpty() && incomingId == pendingReply.responseId) {
      deferReply(PendingVoiceReply.Event(event), event.toString().length * 2)
      return
    }
    when (event.getString("type")) {
      "session.ready" -> {
        require(payload.getInt("connectionEpoch") == session.connectionEpoch &&
          payload.getJSONObject("route").getString("engine") == session.routeEngine) {
          "PROTOCOL_ERROR"
        }
        ready.complete(Unit)
      }
      "input.transcript.final" -> userText = payload.optString("text")
      "input.speech_started" -> if (!captureMuted) {
        firstAudioTiming.speechStarted()
        speakingUtterances.add(payload.optString("utteranceId"))
        if (connection?.bargeIn == true && responseId.isNotEmpty() && receivedBytes > 0)
          fadePlayback(0.25f, 60L)
      }
      "input.speech_stopped" -> if (!captureMuted &&
        speakingUtterances.remove(payload.optString("utteranceId")) &&
        speakingUtterances.isEmpty()) {
        firstAudioTiming.speechStopped(SystemClock.elapsedRealtime())
        fadePlayback(1f, 120L)
      }
      "session.pong" -> pingPending = false
      "response.created" -> {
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
        hasReply = incomingId.isNotEmpty()
        if (error in setOf("INPUT_DROPPED", "INPUT_BACKPRESSURE", "EMPTY_UTTERANCE", "RESPONSE_FAILED", "NO_RESPONSE_AUDIO")) error = ""
        assistantText = ""; bufferedBytes = 0; receivedBytes = 0; responseDone = false
        responseStartFrame = (player?.playbackHeadPosition?.toLong() ?: 0L) and 0xffffffffL
        speaking = false
      }
      "response.text.delta" -> if (incomingId == responseId)
        assistantText = (assistantText + payload.optString("delta")).takeLast(32_000)
      "task.created" -> { taskId = payload.optString("taskId"); taskCancelling = false }
      "task.activity" -> if (payload.optString("taskId") == taskId)
        activity = if (payload.optString("status") == "running") payload.optString("toolName") else ""
      "task.done" -> if (payload.optString("taskId") == taskId) {
        taskId = ""; taskCancelling = false; activity = ""
      }
      "response.audio.started" -> require(payload.getJSONObject("format")
        .getInt("sampleRate") == 24_000) { "UNSUPPORTED_FORMAT" }
      "response.done" -> if (incomingId == responseId) {
        responseDone = true
        if (!payload.optBoolean("audio", true) && assistantText.isNotBlank() && incomingId != connection?.greetingResponseId)
          error = "NO_RESPONSE_AUDIO"
        if (!payload.optBoolean("audio", true) || receivedBytes == 0L) finishResponse()
        else require(playbackQueue.trySend(incomingId to ByteArray(0)).isSuccess) {
          "AUDIO_QUEUE_FULL"
        }
      }
      "response.clarification" -> if (incomingId == responseId) {
        clarification = ClarificationRepository.parse(payload, activeConversationId)
        updateMute()
      }
      "response.cancelled" -> if (incomingId == responseId) {
        fadePlayback(1f, 0L)
        playbackEpoch++
        player?.pause(); player?.flush(); player?.play()
        finishResponse()
      }
      "session.error" -> {
        val code = payload.optString("code", "VOICE_UNAVAILABLE")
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
    if (receivedBytes == 0L && speakingUtterances.isNotEmpty() && connection?.bargeIn == true)
      fadePlayback(0.25f, 60L)
    receivedBytes += bytes.size
    require(playbackQueue.trySend(id to bytes).isSuccess) { "AUDIO_QUEUE_FULL" }
  }

  private fun reportFirstAudioMetric(id: String, metric: String, durationMs: Long) {
    if (metric != "speech_end_to_audio_received" && connection?.timingMetrics?.contains(metric) != true) return
    send("session.metric", JSONObject().put("responseId", id).put("metric", metric)
      .put("durationMs", durationMs.coerceIn(0, 600_000)))
  }

  private fun deferReply(item: PendingVoiceReply, size: Int) {
    pendingReply.add(item, size)
  }

  private fun finishResponse() {
    firstAudioTiming.finish(responseId)
    fadePlayback(1f, 0L)
    speakingUtterances.clear()
    responseId = ""; responseDone = false; receivedBytes = 0; bufferedBytes = 0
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
    val focus = audioManager.requestAudioFocus(focusRequest)
    require(focus == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { "AUDIO_FOCUS_UNAVAILABLE" }
    previousAudioMode = audioManager.mode
    audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
    recorder = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, 16_000,
      AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(inputMin, 2560))
    player = AudioTrack.Builder().setAudioAttributes(voiceAttributes)
      .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
        .setSampleRate(24_000).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
      .setBufferSizeInBytes(maxOf(outputMin, 3840)).setTransferMode(AudioTrack.MODE_STREAM)
      .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY).build()
    require(recorder?.state == AudioRecord.STATE_INITIALIZED && player?.state == AudioTrack.STATE_INITIALIZED) {
      "AUDIO_UNAVAILABLE"
    }
    // Preserve buffering capacity while allowing the first 20 ms frame to start playback.
    if (Build.VERSION.SDK_INT >= 31) runCatching { player?.setStartThresholdInFrames(480) }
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
          val active = connection ?: break
          val ws = socket ?: break
          if (congestion.observe(ws.queueSize(), SystemClock.elapsedRealtime()) == VoiceCongestion.EXPIRED)
            throw IllegalStateException("INPUT_DROPPED")
          if (captureMuted) continue
          val frame = synchronized(inputStateLock) {
            val sequence = ++inputSequence
            voiceUplink(active.connectionEpoch, utteranceId, sequence,
              SystemClock.elapsedRealtimeNanos() / 1_000_000.0 - 20.0,
              sequence == 1, false, bytes.copyOf())
          }
          if (!ws.send(frame.toByteString())) throw IllegalStateException("NETWORK")
        }
      } catch (failure: CancellationException) { throw failure }
      catch (failure: Exception) {
        withContext(Dispatchers.Main.immediate) {
          fail(failure.message ?: "CAPTURE_FAILED", current)
        }
      }
    }
    playbackJob = scope.launch(Dispatchers.IO) {
      try {
      for ((id, audio) in playbackQueue) {
        if (current != generation) break
        if (id != responseId) continue
        val frameEpoch = playbackEpoch
        if (audio.isEmpty()) {
          val targetFrames = responseStartFrame + bufferedBytes / 2
          val deadline = SystemClock.elapsedRealtime() + 15_000
          while (current == generation && id == responseId &&
            ((player?.playbackHeadPosition?.toLong() ?: 0L) and 0xffffffffL) < targetFrames &&
            SystemClock.elapsedRealtime() < deadline) delay(40)
          if (current == generation && id == responseId) withContext(Dispatchers.Main.immediate) {
            if (((player?.playbackHeadPosition?.toLong() ?: 0L) and 0xffffffffL) < targetFrames)
              fail("PLAYBACK_STALLED", current)
            else finishResponse()
          }
          continue
        }
        var offset = 0
        while (offset < audio.size && current == generation && id == responseId &&
          frameEpoch == playbackEpoch) {
          val written = player?.write(audio, offset, audio.size - offset,
            AudioTrack.WRITE_BLOCKING) ?: break
          if (current != generation || id != responseId || frameEpoch != playbackEpoch) break
          if (written <= 0) break
          offset += written
          bufferedBytes += written
          firstAudioTiming.buffered(id, SystemClock.elapsedRealtime())?.let {
            reportFirstAudioMetric(id, "speech_end_to_audio_buffered", it)
          }
          if (bufferedBytes == written.toLong()) withContext(Dispatchers.Main.immediate) { speaking = true }
          send("response.audio.played", JSONObject().put("responseId", id)
            .put("playedDurationMs", bufferedBytes / 48))
        }
        if (offset < audio.size && current == generation && id == responseId &&
          frameEpoch == playbackEpoch) {
          withContext(Dispatchers.Main.immediate) { fail("PLAYBACK_FAILED", current) }
          break
        }
      }
      } catch (failure: CancellationException) { throw failure }
      catch (_: Exception) {
        withContext(Dispatchers.Main.immediate) { fail("PLAYBACK_FAILED", current) }
      }
    }
  }

  fun changeMuted(value: Boolean) {
    requestedMute = value
    updateMute()
  }

  private fun updateMute() {
    val value = voiceInputShouldMute(requestedMute, clarification != null, approval != null)
    if (muted && !value) synchronized(inputStateLock) {
      utteranceId = UUID.randomUUID().toString(); inputSequence = 0
    }
    muted = value
    captureMuted = value
    if (value && speakingUtterances.isNotEmpty()) {
      speakingUtterances.clear()
      fadePlayback(1f, 120L)
    }
    send("input.mute", JSONObject().put("muted", value))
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
        val result = withContext(Dispatchers.IO) { runCatching { applySpeakerRoute(requested) } }
        if (current != generation) return@launch
        if (result.isSuccess) {
          appliedSpeaker = requested
        } else if (speaker == requested) {
          speaker = appliedSpeaker
          error = "ROUTE_CHANGE_FAILED"
        }
      }
    }
  }

  private fun applySpeakerRoute(value: Boolean) {
    if (Build.VERSION.SDK_INT >= 31) {
      val route = audioManager.availableCommunicationDevices.firstOrNull { device ->
        device.type == if (value) AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
          else AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
      }
      if (route != null) require(audioManager.setCommunicationDevice(route)) {
        "ROUTE_CHANGE_FAILED"
      }
      else if (!value) audioManager.clearCommunicationDevice()
      else throw IllegalStateException("ROUTE_CHANGE_FAILED")
    } else {
      @Suppress("DEPRECATION")
      audioManager.isSpeakerphoneOn = value
    }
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
    playbackEpoch++
    player?.pause(); player?.flush(); player?.play()
    finishResponse()
    send("response.stop_playback", JSONObject().put("responseId", id))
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

  fun onBackground() {
    if (phase == "idle" || phase == "paused" && error == "background") return
    ++generation
    reconnectJob?.cancel(); reconnectJob = null
    val previous = cleanupJob
    phase = "paused"; error = "background"; speaking = false
    cleanupJob = scope.launch { previous?.join(); release() }
  }

  suspend fun onForeground() {
    if (phase != "paused" || error != "background" || activeConversationId.isEmpty()) return
    start(activeConversationId, mode, fresh = false)
  }

  private var clarificationAttempt: Triple<String, ClarificationCommand, String>? = null
  suspend fun answerClarification(command: ClarificationCommand) {
    val pending = clarification ?: return
    if (clarificationBusy || pending.expired()) return
    val previous = clarificationAttempt
    val key = if (previous?.first == pending.id && previous.second == command) previous.third else java.util.UUID.randomUUID().toString()
    clarificationAttempt = Triple(pending.id, command, key)
    clarificationBusy = true
    try {
      respond(pending.id, pending.version, command.action, command.body(pending.version, key).toString())
      if (clarification?.id == pending.id) { clarification = null; clarificationAttempt = null; updateMute() }
    } catch (failure: CancellationException) { throw failure }
    catch (failure: Exception) { error = failure.message ?: "CLARIFICATION_FAILED" }
    finally { clarificationBusy = false }
  }

  suspend fun answerApproval(allow: Boolean) {
    val pending = approval ?: return
    if (approvalBusy) return
    approvalBusy = true
    try {
      respondApproval(pending, allow)
      approval = null
      updateMute()
    } catch (failure: Exception) { error = failure.message ?: "APPROVAL_FAILED" }
    finally { approvalBusy = false }
  }

  private fun send(type: String, payload: JSONObject) {
    socket?.send(voiceClientEvent(type, payload))
  }

  private fun fail(reason: String, current: Int) {
    if (current != generation) return
    ++generation
    error = reason
    if (connectedAt > 0 && SystemClock.elapsedRealtime() - connectedAt >= 30_000)
      reconnectAttempt = 0
    val retryDelay = voiceReconnectDelay(reason, reconnectAttempt)
    phase = if (retryDelay == null) "paused" else "recovering"
    val targetId = activeConversationId
    val targetMode = mode
    val expected = generation
    cleanupJob = scope.launch {
      release(waitForCancellation = retryDelay == null)
      if (retryDelay != null && expected == generation && targetId.isNotEmpty()) {
        reconnectAttempt++
        reconnectJob = scope.launch {
          delay(retryDelay)
          if (expected == generation && phase == "recovering")
            start(targetId, targetMode, fresh = false)
        }
      }
    }
  }

  suspend fun stop() {
    ++generation
    val currentJob = currentCoroutineContext()[Job]
    reconnectJob?.let { if (it !== currentJob) it.cancel() }
    reconnectJob = null
    cleanupJob?.join(); cleanupJob = null
    phase = "idle"; error = ""; clarification = null; approval = null
    taskId = ""; taskCancelling = false; activity = ""
    speaking = false
    release()
  }

  private suspend fun release(waitForCancellation: Boolean = true) {
    val retired = connection
    connection = null
    val cancellation = retired?.let { session -> scope.launch(Dispatchers.IO) {
      runCatching { withTimeout(6_000) { cancel(session) } }
    } }
    pathProbeJob?.cancel(); pathProbeJob = null
    networkCallback?.let { callback -> runCatching { connectivity?.unregisterNetworkCallback(callback) } }
    networkCallback = null
    speakerJob?.join(); speakerJob = null
    duckJob?.cancel(); duckJob = null; playbackGain = 1f
    speakingUtterances.clear()
    playbackEpoch++
    captureJob?.cancel(); playbackJob?.cancel(); heartbeatJob?.cancel(); approvalJob?.cancel()
    captureJob = null; playbackJob = null; heartbeatJob = null; approvalJob = null
    playbackQueue.close()
    socket?.send(voiceClientEvent("session.stop", JSONObject().put("reason", "user_finished")))
    socket?.close(1000, "end"); socket = null
    withContext(Dispatchers.IO) {
      val capture = recorder; recorder = null
      runCatching { capture?.stop() }; runCatching { capture?.release() }
      val output = player; player = null
      runCatching { output?.pause() }; runCatching { output?.release() }
    }
    runCatching { audioManager.abandonAudioFocusRequest(focusRequest) }
    if (Build.VERSION.SDK_INT >= 31) runCatching { audioManager.clearCommunicationDevice() }
    else {
      @Suppress("DEPRECATION")
      runCatching { audioManager.isSpeakerphoneOn = false }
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
    responseId = ""; responseDone = false; receivedBytes = 0; bufferedBytes = 0
    hasReply = false
    pendingReply.reset()
    firstAudioTiming.reset()
    captureMuted = false
    taskId = ""; taskCancelling = false; activity = ""; clarification = null; approval = null
    eventSequence = 0; audioSequence = 0
    synchronized(inputStateLock) {
      inputSequence = 0; utteranceId = UUID.randomUUID().toString()
    }
  }
}
