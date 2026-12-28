package ai.xopc.mobile.gateway

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject

internal interface NoteRecordingLive {
  val available: StateFlow<Boolean>
  val reconnecting: StateFlow<Boolean>
  val transcript: StateFlow<String>
  val segments: StateFlow<List<NoteRecordingSegment>>
  val interrupted: Boolean
  suspend fun connect()
  fun audio(pcm: ByteArray, audioOffsetMs: Double)
  fun pause()
  fun resume(timelineOffsetMs: Double)
  suspend fun commit()
  fun close()
}

/**
 * Binary frame layout for `/api/notes/recordings/live/v1/ws`:
 *  [0]     uint8   track (0=mix, 1=mic, 2=system)
 *  [1]     uint8   codec (1=pcm_s16le)
 *  [2..9]  f64 LE  audioOffsetMs
 *  [10..]  bytes   PCM16 16kHz mono payload
 */
internal fun encodeNoteRecordingAudioFrame(
  pcm: ByteArray,
  audioOffsetMs: Double,
  track: Int = 0,
): ByteArray {
  require(track in 0..2) { "INVALID_TRACK" }
  require(audioOffsetMs.isFinite() && audioOffsetMs >= 0.0) { "INVALID_AUDIO_OFFSET" }
  require(pcm.isNotEmpty()) { "EMPTY_PCM_FRAME" }
  return ByteBuffer.allocate(10 + pcm.size).order(ByteOrder.LITTLE_ENDIAN).apply {
    put(track.toByte())
    put(1.toByte())
    putDouble(audioOffsetMs)
    put(pcm)
  }.array()
}

internal class NoteRecordingLiveStream(
  private val gateway: GatewaySession,
  private val gatewayId: String,
  private val noteId: String,
  private val recordingId: String,
  private val language: String? = null,
  private val webSockets: WebSocket.Factory = client,
) : NoteRecordingLive {
  override val available = MutableStateFlow(false)
  override val reconnecting = MutableStateFlow(false)
  override val transcript = MutableStateFlow("")
  override val segments = MutableStateFlow<List<NoteRecordingSegment>>(emptyList())
  @Volatile override var interrupted: Boolean = false
    private set

  private var socket: WebSocket? = null
  @Volatile private var committed = false
  @Volatile private var closed = false
  @Volatile private var paused = false
  @Volatile private var lastConfirmedAudioMs = 0L
  @Volatile private var reconnectAttempt = 0
  private var commitAck = CompletableDeferred<Unit>()
  private val finalizedSegments = linkedMapOf<Int, NoteRecordingSegment>()
  private var interimText = ""
  private val bufferedFrames = ArrayDeque<Pair<Double, ByteArray>>()
  private var bufferedBytes = 0

  override suspend fun connect() {
    reconnectAttempt = 0
    while (!committed && !closed) {
      val outcome = connectOnce()
      if (outcome == ConnectOutcome.STOP_PERMANENTLY || committed || closed) {
        break
      }
      interrupted = true
      reconnectAttempt += 1
      reconnecting.value = true
      val backoffMs = min(15_000L, 1_000L shl min(reconnectAttempt - 1, 4))
      delay(backoffMs)
    }
    available.value = false
    reconnecting.value = false
    commitAck.complete(Unit)
  }

  private enum class ConnectOutcome {
    STOP_PERMANENTLY,
    RECONNECT,
  }

  private suspend fun connectOnce(): ConnectOutcome {
    if (committed || closed) return ConnectOutcome.STOP_PERMANENTLY
    var currentSocket: WebSocket? = null
    try {
      val ticketAndOrigin = runInterruptible(Dispatchers.IO) {
        gateway.withActiveGateway(gatewayId) {
          val body = JSONObject().apply {
            language?.trim()?.takeIf(String::isNotEmpty)?.let { put("language", it) }
          }
          val raw = gateway.request(
            "/api/notes/$noteId/recordings/$recordingId/stream-ticket",
            "POST",
            body.toString(),
          )
          val parsed = parseNoteRecordingStreamTicket(JSONObject(raw))
          val auth = gateway.voiceAuth()
          Triple(parsed, auth.origin, if (gateway.currentProfile()?.isCloud == true) auth.bearer else null)
        }
      }
      val (ticket, origin, cloudBearer) = ticketAndOrigin
      if (!ticket.capabilities.streaming) return ConnectOutcome.STOP_PERMANENTLY

      val events = Channel<String>(64)
      val request = runInterruptible(Dispatchers.IO) {
        XopcLinkLoopback.socketRequest(origin, ticket.wsPath)
          .apply { XopcClientMetadata.apply(this) }
          .header("Sec-WebSocket-Protocol", "${ticket.protocol}, ${ticket.ticket}")
          .apply {
            if (!cloudBearer.isNullOrBlank()) {
              header("Authorization", "Bearer $cloudBearer")
            }
          }
          .build()
      }
      val listener = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
          val nextSeq = synchronized(this@NoteRecordingLiveStream) {
            (finalizedSegments.keys.maxOrNull() ?: -1) + 1
          }
          val start = JSONObject()
            .put("type", "session.start")
            .put("tracks", JSONArray().put("mix"))
            .put("nextSequence", nextSeq)
            .put("resumeFromAudioMs", lastConfirmedAudioMs.coerceAtLeast(0L))
            .apply {
              language?.trim()?.takeIf(String::isNotEmpty)?.let { put("language", it) }
            }
          webSocket.send(start.toString())
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
          if (events.trySend(text).isFailure) webSocket.cancel()
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
          webSocket.close(code, null)
          events.close()
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
          events.close()
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
          events.close()
        }
      }

      val connected = webSockets.newWebSocket(request, listener)
      currentSocket = connected
      synchronized(this) {
        if (closed || committed) {
          connected.close(1000, null)
          return ConnectOutcome.STOP_PERMANENTLY
        }
        socket = connected
      }

      val first = withTimeoutOrNull(8_000) { events.receiveCatching().getOrNull() }
        ?: return ConnectOutcome.RECONNECT
      if (!handleMessage(first, connected)) {
        return if (committed || closed) ConnectOutcome.STOP_PERMANENTLY else ConnectOutcome.RECONNECT
      }
      if (!available.value) return ConnectOutcome.RECONNECT

      for (raw in events) {
        if (!handleMessage(raw, connected)) {
          return if (committed || closed) ConnectOutcome.STOP_PERMANENTLY else ConnectOutcome.RECONNECT
        }
      }
      return if (committed || closed) ConnectOutcome.STOP_PERMANENTLY else ConnectOutcome.RECONNECT
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      return if (committed || closed) ConnectOutcome.STOP_PERMANENTLY else ConnectOutcome.RECONNECT
    } finally {
      available.value = false
      synchronized(this) {
        if (socket === currentSocket) {
          socket = null
        }
      }
      currentSocket?.close(1000, null)
    }
  }

  private fun handleMessage(raw: String, ws: WebSocket): Boolean {
    val msg = runCatching { JSONObject(raw) }.getOrNull() ?: return true
    return when (msg.optString("type")) {
      "ready" -> {
        available.value = true
        reconnecting.value = false
        reconnectAttempt = 0
        if (paused) {
          ws.send(JSONObject().put("type", "stream.pause").toString())
        } else {
          flushBufferedFrames(ws)
        }
        true
      }
      "pong" -> {
        val confirmed = msg.optDouble("confirmedAudioMs", Double.NaN)
        if (confirmed.isFinite() && confirmed >= 0.0) {
          lastConfirmedAudioMs = max(lastConfirmedAudioMs, confirmed.toLong())
        }
        true
      }
      "degraded" -> {
        available.value = false
        interrupted = true
        false
      }
      "transcript.interim" -> {
        interimText = msg.optString("text", "").trim()
        publishTranscript()
        true
      }
      "transcript.final" -> {
        val segJson = msg.optJSONObject("segment")
        val segment = segJson?.let(::parseNoteRecordingSegment)
        if (segment != null) {
          synchronized(this) {
            finalizedSegments[segment.sequence] = segment
            lastConfirmedAudioMs = max(lastConfirmedAudioMs, segment.endedAtMs)
          }
          interimText = ""
          segments.value = synchronized(this) { finalizedSegments.values.sortedBy { it.sequence } }
          publishTranscript()
        }
        true
      }
      "session.committed" -> {
        commitAck.complete(Unit)
        false
      }
      else -> true
    }
  }

  private fun publishTranscript() {
    val confirmed = synchronized(this) {
      finalizedSegments.values
        .sortedBy { it.sequence }
        .joinToString("\n") { it.text }
    }
    val combined = listOf(confirmed, interimText)
      .filter { it.isNotBlank() }
      .joinToString("\n")
      .takeLast(MAX_LIVE_TRANSCRIPT_CHARS)
    transcript.value = combined
  }

  @Synchronized
  private fun flushBufferedFrames(ws: WebSocket) {
    while (bufferedFrames.isNotEmpty()) {
      val (offsetMs, pcm) = bufferedFrames.removeFirst()
      bufferedBytes -= pcm.size
      val frame = encodeNoteRecordingAudioFrame(pcm, offsetMs, track = 0).toByteString()
      if (ws.queueSize() > MAX_WS_QUEUE_BYTES || !ws.send(frame)) {
        available.value = false
        ws.cancel()
        break
      }
    }
    bufferedBytes = bufferedBytes.coerceAtLeast(0)
  }

  @Synchronized
  override fun audio(pcm: ByteArray, audioOffsetMs: Double) {
    if (committed || closed || pcm.isEmpty()) return
    val ws = socket
    if (ws != null && available.value) {
      val frame = encodeNoteRecordingAudioFrame(pcm, audioOffsetMs, track = 0).toByteString()
      if (ws.queueSize() > MAX_WS_QUEUE_BYTES || !ws.send(frame)) {
        available.value = false
        ws.cancel()
      } else {
        return
      }
    }
    // Keep a bounded 4-second PCM ring buffer while connecting / reconnecting.
    bufferedFrames.addLast(audioOffsetMs to pcm)
    bufferedBytes += pcm.size
    while (bufferedBytes > MAX_BUFFERED_PCM_BYTES && bufferedFrames.size > 1) {
      bufferedBytes -= bufferedFrames.removeFirst().second.size
    }
  }

  @Synchronized
  override fun pause() {
    paused = true
    if (!available.value || committed || closed) return
    socket?.send(JSONObject().put("type", "stream.pause").toString())
  }

  @Synchronized
  override fun resume(timelineOffsetMs: Double) {
    paused = false
    if (!available.value || committed || closed) return
    socket?.send(
      JSONObject()
        .put("type", "stream.resume")
        .put("timelineOffsetMs", timelineOffsetMs.coerceAtLeast(0.0))
        .toString(),
    )
  }

  override suspend fun commit() {
    val ws = synchronized(this) {
      if (committed) return
      committed = true
      socket
    }
    if (ws != null && available.value) {
      ws.send(JSONObject().put("type", "session.commit").toString())
      withTimeoutOrNull(2_500) { commitAck.await() }
    } else {
      commitAck.complete(Unit)
    }
  }

  @Synchronized
  override fun close() {
    closed = true
    available.value = false
    reconnecting.value = false
    bufferedFrames.clear()
    bufferedBytes = 0
    commitAck.complete(Unit)
    socket?.close(1000, null)
    socket = null
  }

  private companion object {
    const val MAX_BUFFERED_PCM_BYTES = 16_000 * 2 * 4 // 4 seconds
    const val MAX_WS_QUEUE_BYTES = 128 * 1024L
    const val MAX_LIVE_TRANSCRIPT_CHARS = 64_000

    val client = OkHttpClient.Builder()
      .withLoopbackNoProxy()
      .followRedirects(false)
      .pingInterval(5, TimeUnit.SECONDS)
      .build()
  }
}
