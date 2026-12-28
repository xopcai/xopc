package ai.xopc.mobile.gateway

import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import org.json.JSONArray
import org.json.JSONObject

internal const val NOTE_RECORDING_LIVE_WS_PATH = "/api/notes/recordings/live/v1/ws"
internal const val NOTE_RECORDING_LIVE_WS_PROTOCOL = "xopc-note-recording-live-v1"
internal const val NOTE_RECORDING_SAMPLE_RATE = 16_000
internal const val NOTE_RECORDING_BYTES_PER_MS = NOTE_RECORDING_SAMPLE_RATE * 2 / 1000
/** Max single-clip recording duration: 4 hours (~57.6 MB at 32 kbps AAC-LC). */
internal const val NOTE_RECORDING_MAX_DURATION_MS = 4L * 60 * 60 * 1000
internal const val NOTE_RECORDING_AAC_BIT_RATE = 32_000
/** Fallback uncompressed WAV ceiling (~2h 11m at 16 kHz PCM16 mono, comfortably under 256 MiB gateway cap). */
internal const val NOTE_RECORDING_MAX_PCM_BYTES = 240 * 1024 * 1024

internal fun noteRecordingWavHeader(pcmBytes: Int): ByteArray =
  ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN).apply {
    put("RIFF".toByteArray(Charsets.US_ASCII))
    putInt(36 + pcmBytes)
    put("WAVEfmt ".toByteArray(Charsets.US_ASCII))
    putInt(16)
    putShort(1)
    putShort(1)
    putInt(NOTE_RECORDING_SAMPLE_RATE)
    putInt(NOTE_RECORDING_SAMPLE_RATE * 2)
    putShort(2)
    putShort(16)
    put("data".toByteArray(Charsets.US_ASCII))
    putInt(pcmBytes)
  }.array()

internal fun noteRecordingWav(pcm: ByteArray, size: Int = pcm.size): ByteArray {
  val clamped = size.coerceIn(0, pcm.size)
  return ByteArray(44 + clamped).also { out ->
    noteRecordingWavHeader(clamped).copyInto(out, 0)
    pcm.copyInto(out, 44, 0, clamped)
  }
}

internal data class NoteRecordingSegment(
  val sequence: Int,
  val startedAtMs: Long,
  val endedAtMs: Long,
  val text: String,
  val speakerLabel: String? = null,
)

internal data class NoteRecording(
  val id: String,
  val noteId: String,
  val clipIndex: Int,
  val status: String,
  val audioAttachmentId: String? = null,
  val audioUrl: String? = null,
  val mimeType: String? = null,
  val durationMs: Long = 0L,
  val transcriptText: String = "",
  val language: String? = null,
  val source: String = "mobile",
  val recordedAt: Long = 0L,
  val finishedAt: Long? = null,
  val createdAt: Long = 0L,
  val updatedAt: Long = 0L,
  val segments: List<NoteRecordingSegment> = emptyList(),
) {
  val hasAudio: Boolean get() = !audioAttachmentId.isNullOrBlank() || !audioUrl.isNullOrBlank()
}

internal data class NoteRecordingStreamCapabilities(
  val streaming: Boolean,
  val dualTrack: Boolean,
  val sampleRate: Int,
)

internal data class NoteRecordingStreamTicket(
  val ticket: String,
  val wsPath: String,
  val protocol: String,
  val capabilities: NoteRecordingStreamCapabilities,
)

internal interface NoteRecordingsGateway {
  suspend fun list(gatewayId: String, noteId: String): List<NoteRecording>
  suspend fun createNoteForRecording(gatewayId: String, title: String = ""): NoteDetail
  suspend fun start(gatewayId: String, noteId: String, language: String? = null, recordedAt: Long? = null): NoteRecording
  suspend fun streamTicket(gatewayId: String, noteId: String, recordingId: String, language: String? = null): NoteRecordingStreamTicket
  fun openLiveStream(gatewayId: String, noteId: String, recordingId: String, language: String? = null): NoteRecordingLive? = null
  suspend fun finish(
    gatewayId: String,
    noteId: String,
    recordingId: String,
    durationMs: Long,
    audioFile: File? = null,
    mimeType: String = "audio/mp4",
    transcriptText: String? = null,
    language: String? = null,
    segments: List<NoteRecordingSegment>? = null,
    liveInterrupted: Boolean = false,
  ): NoteRecording
  suspend fun downloadAudio(gatewayId: String, noteId: String, recordingId: String, destination: File)
  suspend fun delete(gatewayId: String, noteId: String, recordingId: String)
}

internal class NoteRecordingsAccess(private val gateway: GatewaySession) : NoteRecordingsGateway {
  override suspend fun list(gatewayId: String, noteId: String): List<NoteRecording> = scoped(gatewayId) {
    requireRecordingId(noteId)
    val raw = gateway.request("/api/notes/$noteId/recordings")
    parseNoteRecordingsList(JSONObject(raw), expectedNoteId = noteId)
  }

  override suspend fun createNoteForRecording(gatewayId: String, title: String): NoteDetail = scoped(gatewayId) {
    val body = JSONObject()
      .put("kind", "thought")
      .put("channel", "app")
      .put("platform", "android")
      .apply {
        val clean = title.trim()
        if (clean.isNotEmpty()) put("title", clean)
      }
    val raw = gateway.request(
      "/api/notes",
      "POST",
      body.toString(),
      mapOf("Idempotency-Key" to UUID.randomUUID().toString()),
    )
    val row = JSONObject(raw).getJSONObject("note")
    NoteRepository.parseDetail(row.getString("id"), raw)
  }

  override suspend fun start(
    gatewayId: String,
    noteId: String,
    language: String?,
    recordedAt: Long?,
  ): NoteRecording = scoped(gatewayId) {
    requireRecordingId(noteId)
    val body = JSONObject().put("source", "mobile").apply {
      language?.trim()?.takeIf(String::isNotEmpty)?.let { put("language", it) }
      if (recordedAt != null && recordedAt >= 0L) put("recordedAt", recordedAt)
    }
    val raw = gateway.request("/api/notes/$noteId/recordings", "POST", body.toString())
    parseNoteRecording(JSONObject(raw), expectedNoteId = noteId)
  }

  override suspend fun streamTicket(
    gatewayId: String,
    noteId: String,
    recordingId: String,
    language: String?,
  ): NoteRecordingStreamTicket = scoped(gatewayId) {
    requireRecordingId(noteId)
    requireRecordingId(recordingId)
    val body = JSONObject().apply {
      language?.trim()?.takeIf(String::isNotEmpty)?.let { put("language", it) }
    }
    val raw = gateway.request(
      "/api/notes/$noteId/recordings/$recordingId/stream-ticket",
      "POST",
      body.toString(),
    )
    parseNoteRecordingStreamTicket(JSONObject(raw))
  }

  override fun openLiveStream(
    gatewayId: String,
    noteId: String,
    recordingId: String,
    language: String?,
  ): NoteRecordingLive = NoteRecordingLiveStream(gateway, gatewayId, noteId, recordingId, language)

  override suspend fun finish(
    gatewayId: String,
    noteId: String,
    recordingId: String,
    durationMs: Long,
    audioFile: File?,
    mimeType: String,
    transcriptText: String?,
    language: String?,
    segments: List<NoteRecordingSegment>?,
    liveInterrupted: Boolean,
  ): NoteRecording = scoped(gatewayId) {
    requireRecordingId(noteId)
    requireRecordingId(recordingId)
    val safeDurationMs = durationMs.coerceAtLeast(0L)
    val path = "/api/notes/$noteId/recordings/$recordingId/finish"
    val raw = if (audioFile != null && audioFile.exists() && audioFile.length() > 0L) {
      val (contentType, prefix, suffix) = buildRecordingFinishMultipartEnvelope(
        fileName = audioFile.name.ifBlank { if (mimeType.contains("wav")) "recording.wav" else "recording.m4a" },
        mimeType = mimeType,
        durationMs = safeDurationMs,
        transcriptText = transcriptText,
        language = language,
        segments = segments,
        liveInterrupted = liveInterrupted,
      )
      gateway.writeProductMediaFile(path, "POST", contentType, prefix, audioFile, suffix)
    } else {
      val body = JSONObject().put("durationMs", safeDurationMs).apply {
        transcriptText?.trim()?.takeIf(String::isNotEmpty)?.let { put("transcriptText", it) }
        language?.trim()?.takeIf(String::isNotEmpty)?.let { put("language", it) }
        segments?.takeIf { it.isNotEmpty() }?.let { put("segments", encodeNoteRecordingSegments(it)) }
      }
      gateway.request(path, "POST", body.toString())
    }
    parseNoteRecording(JSONObject(raw), expectedNoteId = noteId)
  }

  override suspend fun downloadAudio(gatewayId: String, noteId: String, recordingId: String, destination: File) =
    scoped(gatewayId) {
      requireRecordingId(noteId)
      requireRecordingId(recordingId)
      gateway.downloadNoteRecording("/api/notes/$noteId/recordings/$recordingId/audio", destination)
    }

  override suspend fun delete(gatewayId: String, noteId: String, recordingId: String) = scoped(gatewayId) {
    requireRecordingId(noteId)
    requireRecordingId(recordingId)
    val raw = gateway.request("/api/notes/$noteId/recordings/$recordingId", "DELETE")
    require(JSONObject(raw).optBoolean("deleted")) { "UNCONFIRMED_RECORDING_DELETE" }
  }

  private suspend fun <T> scoped(gatewayId: String, block: () -> T): T = runInterruptible(Dispatchers.IO) {
    gateway.withActiveGateway(gatewayId, block)
  }
}

internal fun buildRecordingFinishMultipartEnvelope(
  fileName: String,
  mimeType: String,
  durationMs: Long,
  transcriptText: String? = null,
  language: String? = null,
  segments: List<NoteRecordingSegment>? = null,
  liveInterrupted: Boolean = false,
  boundary: String = "xopc-${UUID.randomUUID()}",
): Triple<String, ByteArray, ByteArray> {
  val safeName = fileName.replace(Regex("[\"\\\\\\r\\n]"), "_").ifBlank { "recording.m4a" }
  val fields = linkedMapOf("durationMs" to durationMs.coerceAtLeast(0L).toString())
  transcriptText?.trim()?.takeIf(String::isNotEmpty)?.let { fields["transcriptText"] = it }
  language?.trim()?.takeIf(String::isNotEmpty)?.let { fields["language"] = it }
  segments?.takeIf { it.isNotEmpty() }?.let { fields["segmentsJson"] = encodeNoteRecordingSegments(it).toString() }
  if (liveInterrupted) fields["liveInterrupted"] = "true"
  val prefix = buildString {
    fields.forEach { (name, value) ->
      append("--").append(boundary).append("\r\n")
      append("Content-Disposition: form-data; name=\"").append(name).append("\"\r\n\r\n")
      append(value).append("\r\n")
    }
    append("--").append(boundary).append("\r\n")
    append("Content-Disposition: form-data; name=\"file\"; filename=\"").append(safeName).append("\"\r\n")
    append("Content-Type: ").append(mimeType).append("\r\n\r\n")
  }
  val suffix = "\r\n--$boundary--\r\n"
  return Triple(
    "multipart/form-data; boundary=$boundary",
    prefix.toByteArray(Charsets.UTF_8),
    suffix.toByteArray(Charsets.UTF_8),
  )
}

internal fun buildRecordingFinishMultipart(
  audioBytes: ByteArray,
  fileName: String,
  mimeType: String,
  durationMs: Long,
  transcriptText: String? = null,
  language: String? = null,
  segments: List<NoteRecordingSegment>? = null,
  liveInterrupted: Boolean = false,
  boundary: String = "xopc-${UUID.randomUUID()}",
): Pair<String, List<ByteArray>> {
  val (contentType, prefix, suffix) = buildRecordingFinishMultipartEnvelope(
    fileName = fileName,
    mimeType = mimeType,
    durationMs = durationMs,
    transcriptText = transcriptText,
    language = language,
    segments = segments,
    liveInterrupted = liveInterrupted,
    boundary = boundary,
  )
  return contentType to listOf(prefix, audioBytes, suffix)
}

internal fun encodeNoteRecordingSegments(segments: List<NoteRecordingSegment>): JSONArray = JSONArray().apply {
  segments.forEach { seg ->
    put(
      JSONObject()
        .put("sequence", seg.sequence)
        .put("startedAtMs", seg.startedAtMs.coerceAtLeast(0L))
        .put("endedAtMs", seg.endedAtMs.coerceAtLeast(seg.startedAtMs.coerceAtLeast(0L)))
        .put("text", seg.text)
        .apply {
          seg.speakerLabel?.trim()?.takeIf(String::isNotEmpty)?.let { put("speakerLabel", it) }
        },
    )
  }
}

internal fun parseNoteRecordingSegment(item: JSONObject): NoteRecordingSegment? {
  val text = item.optString("text", "").trim()
  if (text.isEmpty()) return null
  val started = item.optLong("startedAtMs", 0L).coerceAtLeast(0L)
  val ended = item.optLong("endedAtMs", started).coerceAtLeast(started)
  return NoteRecordingSegment(
    sequence = item.optInt("sequence", 0).coerceAtLeast(0),
    startedAtMs = started,
    endedAtMs = ended,
    text = text,
    speakerLabel = item.optionalNonBlank("speakerLabel"),
  )
}

internal fun parseNoteRecording(json: JSONObject, expectedNoteId: String? = null): NoteRecording {
  val id = json.getString("id").also(::requireRecordingId)
  val noteId = json.getString("noteId").also(::requireRecordingId)
  if (expectedNoteId != null) require(noteId == expectedNoteId) { "RECORDING_NOTE_MISMATCH" }
  val clipIndex = json.getInt("clipIndex").also { require(it >= 1) { "INVALID_CLIP_INDEX" } }
  val status = json.getString("status").also {
    require(it in setOf("recording", "ready", "failed")) { "INVALID_RECORDING_STATUS" }
  }
  val segmentsArray = json.optJSONArray("segments")
  val segments = if (segmentsArray == null) {
    emptyList()
  } else {
    (0 until segmentsArray.length()).mapNotNull { index ->
      parseNoteRecordingSegment(segmentsArray.getJSONObject(index))
    }.sortedBy { it.sequence }
  }
  return NoteRecording(
    id = id,
    noteId = noteId,
    clipIndex = clipIndex,
    status = status,
    audioAttachmentId = json.optionalNonBlank("audioAttachmentId"),
    audioUrl = json.optionalNonBlank("audioUrl"),
    mimeType = json.optionalNonBlank("mimeType"),
    durationMs = json.optLong("durationMs", 0L).coerceAtLeast(0L),
    transcriptText = json.optString("transcriptText", ""),
    language = json.optionalNonBlank("language"),
    source = json.optionalNonBlank("source") ?: "mobile",
    recordedAt = json.optLong("recordedAt", 0L),
    finishedAt = if (json.has("finishedAt") && !json.isNull("finishedAt")) json.optLong("finishedAt") else null,
    createdAt = json.optLong("createdAt", 0L),
    updatedAt = json.optLong("updatedAt", 0L),
    segments = segments,
  )
}

internal fun parseNoteRecordingsList(json: JSONObject, expectedNoteId: String? = null): List<NoteRecording> {
  val noteId = json.getString("noteId").also(::requireRecordingId)
  if (expectedNoteId != null) require(noteId == expectedNoteId) { "RECORDING_NOTE_MISMATCH" }
  val rows = json.getJSONArray("recordings")
  return (0 until rows.length()).map { index ->
    parseNoteRecording(rows.getJSONObject(index), expectedNoteId = noteId)
  }.sortedBy { it.clipIndex }
}

internal fun parseNoteRecordingStreamTicket(json: JSONObject): NoteRecordingStreamTicket {
  val ticket = json.getString("ticket").also { require(it.isNotBlank()) { "INVALID_STREAM_TICKET" } }
  val wsPath = json.getString("wsPath").also { require(it == NOTE_RECORDING_LIVE_WS_PATH) { "INVALID_STREAM_WS_PATH" } }
  val protocol = json.getString("protocol").also {
    require(it == NOTE_RECORDING_LIVE_WS_PROTOCOL) { "INVALID_STREAM_PROTOCOL" }
  }
  val caps = json.getJSONObject("capabilities")
  return NoteRecordingStreamTicket(
    ticket = ticket,
    wsPath = wsPath,
    protocol = protocol,
    capabilities = NoteRecordingStreamCapabilities(
      streaming = caps.optBoolean("streaming", false),
      dualTrack = caps.optBoolean("dualTrack", false),
      sampleRate = caps.optInt("sampleRate", NOTE_RECORDING_SAMPLE_RATE),
    ),
  )
}

private fun JSONObject.optionalNonBlank(key: String): String? =
  (opt(key) as? String)?.trim()?.takeIf { it.isNotEmpty() }

private fun requireRecordingId(id: String) =
  require(id.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "INVALID_RECORDING_ID" }
