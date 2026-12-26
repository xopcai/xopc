package ai.xopc.mobile.gateway

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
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
  val transcript: StateFlow<String>
  val segments: StateFlow<List<NoteRecordingSegment>>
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
  override val transcript = MutableStateFlow("")
  override val segments = MutableStateFlow<List<NoteRecordingSegment>>(emptyList())

  private var socket: WebSocket? = null
  @Volatile private var committed = false
  @Volatile private var closed = false
  private val commitAck = CompletableDeferred<Unit>()
  private val finalizedSegments = linkedMapOf<Int, NoteRecordingSegment>()
  private var interimText = ""

  override suspend fun connect() {
    if (committed || closed) return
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
      if (!ticket.capabilities.streaming) return

      val events = Channel<String>(64)
      val request = runInterruptible(Dispatchers.IO) {
        XopcLinkLoopback.socketRequest(origin, ticket.wsPath)
          .header("Sec-WebSocket-Protocol", "${ticket.protocol}, ${ticket.ticket}")
          .apply {
            if (!cloudBearer.isNullOrBlank()) {
              header("Authorization", "Bearer $cloudBearer")
              header("x-xopc-client-kind", CLOUD_CLIENT_KIND)
            }
          }
          .build()
      }
      val listener = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
          val start = JSONObject()
            .put("type", "session.start")
            .put("tracks", JSONArray().put("mix"))
            .put("nextSequence", finalizedSegments.size)
            .put("resumeFromAudioMs", 0)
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
      synchronized(this) {
        if (closed) {
          connected.close(1000, null)
          return
        }
        socket = connected
      }

      val first = withTimeoutOrNull(8_000) { events.receiveCatching().getOrNull() } ?: return
      if (!handleMessage(first)) return
      if (!available.value) return

      for (raw in events) {
        if (!handleMessage(raw)) break
      }
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      // Live transcription is best-effort; final WAV upload triggers one-shot STT fallback when needed.
    } finally {
      available.value = false
      commitAck.complete(Unit)
      synchronized(this) {
        socket?.close(1000, null)
        socket = null
      }
    }
  }

  private fun handleMessage(raw: String): Boolean {
    val msg = runCatching { JSONObject(raw) }.getOrNull() ?: return true
    return when (msg.optString("type")) {
      "ready" -> {
        available.value = true
        true
      }
      "degraded" -> {
        available.value = false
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
          finalizedSegments[segment.sequence] = segment
          interimText = ""
          segments.value = finalizedSegments.values.sortedBy { it.sequence }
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
    val confirmed = finalizedSegments.values
      .sortedBy { it.sequence }
      .joinToString("\n") { it.text }
    val combined = listOf(confirmed, interimText)
      .filter { it.isNotBlank() }
      .joinToString("\n")
      .takeLast(8_000)
    transcript.value = combined
  }

  @Synchronized
  override fun audio(pcm: ByteArray, audioOffsetMs: Double) {
    val ws = socket ?: return
    if (!available.value || committed || closed || pcm.isEmpty()) return
    val frame = encodeNoteRecordingAudioFrame(pcm, audioOffsetMs, track = 0).toByteString()
    if (ws.queueSize() > 32_768 || !ws.send(frame)) {
      available.value = false
      ws.cancel()
    }
  }

  @Synchronized
  override fun pause() {
    if (!available.value || committed || closed) return
    socket?.send(JSONObject().put("type", "stream.pause").toString())
  }

  @Synchronized
  override fun resume(timelineOffsetMs: Double) {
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
    commitAck.complete(Unit)
    socket?.close(1000, null)
    socket = null
  }

  private companion object {
    val client = OkHttpClient.Builder()
      .withLoopbackNoProxy()
      .followRedirects(false)
      .pingInterval(15, TimeUnit.SECONDS)
      .build()
  }
}
