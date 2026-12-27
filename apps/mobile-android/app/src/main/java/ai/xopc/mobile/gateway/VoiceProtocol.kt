package ai.xopc.mobile.gateway

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

internal const val VOICE_PROTOCOL_VERSION = 4
internal const val VOICE_WS_PATH = "/api/voice/realtime/v4/ws"
internal const val VOICE_PROXY_WS_PATH = "/api/realtime/v1/ws?transport=voice-v4"
internal const val VOICE_DEFAULT_RESUME_GRACE_MS = 30_000L

internal const val VOICE_V4_FRAME_HEADER_BYTES = 24
internal const val VOICE_V4_MAGIC = 0x584f5034 // "XOP4"
internal const val VOICE_V4_MAX_FRAME_BYTES = 64 * 1024
internal const val VOICE_V4_MAX_ATTACHMENT_REF_BYTES = 128 * 1024

internal const val VOICE_V4_KIND_UPLINK = 1
internal const val VOICE_V4_KIND_DOWNLINK = 2
internal const val VOICE_V4_KIND_UPLINK_PROBE = 3
internal const val VOICE_V4_KIND_DOWNLINK_FEEDBACK = 4

internal const val VOICE_V4_CODEC_PCM_S16LE = 1
internal const val VOICE_V4_CODEC_OPUS = 2

internal const val VOICE_V4_FLAG_START = 1 shl 0
internal const val VOICE_V4_FLAG_END = 1 shl 1
internal const val VOICE_V4_FLAG_DTX = 1 shl 2
internal const val VOICE_V4_FLAG_HAS_FEC = 1 shl 3
internal const val VOICE_V4_FLAG_BARGE_IN_MARKER = 1 shl 4
private const val VOICE_V4_MAX_FLAGS_MASK =
  VOICE_V4_FLAG_START or
    VOICE_V4_FLAG_END or
    VOICE_V4_FLAG_DTX or
    VOICE_V4_FLAG_HAS_FEC or
    VOICE_V4_FLAG_BARGE_IN_MARKER

data class VoiceClientCapabilities(
  val hardwareAec: Boolean,
  val localBargeInFade: Boolean = true,
  val richCards: Boolean = true,
  val multimodalInput: String = "snapshot",
  val platform: String = "android",
) {
  fun toJson(): JSONObject = JSONObject()
    .put("hardwareAec", hardwareAec)
    .put("localBargeInFade", localBargeInFade)
    .put("richCards", richCards)
    .put("multimodalInput", multimodalInput)
    .put("platform", platform)
}

data class VoiceBargeInConfig(
  val enabled: Boolean = true,
  val mode: String = "transcript_guarded",
  val localFadeMs: Int = DEFAULT_VOICE_BARGE_IN_FADE_MS,
) {
  val isAcousticInstant: Boolean
    get() = enabled && mode == "acoustic_instant"

  companion object {
    fun parse(json: JSONObject?): VoiceBargeInConfig {
      if (json == null) return VoiceBargeInConfig()
      val mode = json.optString("mode", "transcript_guarded").let {
        if (it == "acoustic_instant" || it == "transcript_guarded") it else "transcript_guarded"
      }
      return VoiceBargeInConfig(
        enabled = json.optBoolean("enabled", true),
        mode = mode,
        localFadeMs = json.optInt("localFadeMs", DEFAULT_VOICE_BARGE_IN_FADE_MS).coerceIn(0, 100),
      )
    }
  }
}

data class VoiceNegotiatedMedia(
  val transport: String = "websocket-pcm",
  val codec: String = "pcm_s16le",
  val frameDurationMs: Int = 20,
  val opus: XopcVoiceOpusConfig? = null,
  val quicAlpn: String? = null,
  val quicMediaToken: String? = null,
  val quicMaxDatagramBytes: Int? = null,
) {
  companion object {
    fun parse(json: JSONObject?): VoiceNegotiatedMedia {
      if (json == null) return VoiceNegotiatedMedia()
      val transport = json.optString("transport", "websocket-pcm").ifBlank { "websocket-pcm" }
      val codec = json.optString("codec", "pcm_s16le").ifBlank { "pcm_s16le" }
      val frameDurationMs = json.optInt("frameDurationMs", 20)
      val opusObj = json.optJSONObject("opus")
      val opus = opusObj?.let {
        XopcVoiceOpusConfig(
          sampleRate = it.optInt("sampleRate", 24_000),
          channels = it.optInt("channels", 1),
          uplinkBitrateBps = it.optInt("uplinkBitrateBps", 24_000),
          downlinkBitrateBps = it.optInt("downlinkBitrateBps", 32_000),
          dtx = it.optBoolean("dtx", true),
          inbandFec = it.optBoolean("inbandFec", true),
        )
      }
      val quicObj = json.optJSONObject("quicMedia")
      return VoiceNegotiatedMedia(
        transport = transport,
        codec = codec,
        frameDurationMs = frameDurationMs,
        opus = opus,
        quicAlpn = quicObj?.optString("alpn")?.takeIf { it.isNotBlank() },
        quicMediaToken = quicObj?.optString("mediaToken")?.takeIf { it.isNotBlank() },
        quicMaxDatagramBytes = quicObj?.optInt("maxDatagramBytes", 1_200),
      )
    }
  }
}

data class VoiceCallConnection(
  val sessionId: String,
  val ticket: String,
  val websocketPath: String,
  val connectionEpoch: Int,
  val origin: String,
  val bearer: String,
  val maxSessionMs: Long,
  val routeEngine: String,
  val bargeIn: VoiceBargeInConfig = VoiceBargeInConfig(),
  val timingMetrics: List<String> = emptyList(),
  val resumeToken: String = "",
  val resumeGraceMs: Long = VOICE_DEFAULT_RESUME_GRACE_MS,
  val inputMode: String = "server_vad",
  val media: VoiceNegotiatedMedia = VoiceNegotiatedMedia(),
  val clientCapabilities: VoiceClientCapabilities = VoiceClientCapabilities(hardwareAec = false),
)

data class VoiceApprovalChoice(
  val id: String,
  val label: String,
  val description: String = "",
)

data class VoiceApprovalRequest(
  val requestId: String,
  val taskId: String = "",
  val responseId: String = "",
  val kind: String = "approval",
  val title: String,
  val summary: String = "",
  val operation: String = "",
  val target: String = "",
  val impact: String = "",
  val riskLevel: String = "medium",
  val allowVoiceConfirm: Boolean = false,
  val choices: List<VoiceApprovalChoice> = emptyList(),
  val recommendedChoiceId: String = "",
  val version: Int = 1,
  val createdAt: Long = 0L,
  val expiresAt: Long? = null,
) {
  /** High-risk actions or actions with allowVoiceConfirm=false must be confirmed by an explicit button tap. */
  val requiresExplicitTap: Boolean
    get() = riskLevel.equals("high", ignoreCase = true) || !allowVoiceConfirm
}

data class VoiceAgentArtifact(
  val artifactId: String,
  val taskId: String = "",
  val kind: String = "card",
  val title: String,
  val content: String = "",
  val mimeType: String = "",
  val openUri: String = "",
)

data class VoiceMediaQuality(
  val rttMs: Double = 0.0,
  val jitterMs: Double = 0.0,
  val packetLossPct: Double = 0.0,
  val plcRatePct: Double = 0.0,
  val pathKind: String = "websocket",
  val level: String = "good",
)

data class VoiceTranscriptEntry(
  val id: String,
  val role: String,
  val text: String,
  val isFinal: Boolean = true,
  val timestampMs: Long = 0L,
)

data class VoiceSentAttachment(
  val attachmentId: String,
  val mimeType: String,
  val kind: String = "image",
  val caption: String = "",
  val byteSize: Int = 0,
  val sentAtMs: Long = 0L,
)

internal data class VoiceV4AudioFrame(
  val kind: Int,
  val codec: Int,
  val flags: Int = 0,
  val connectionEpoch: Int,
  val durationMs: Int = 20,
  val streamId: Long,
  val seq: Long,
  val timestampMs: Long,
  val payload: ByteArray,
)

internal fun voiceSessionRequest(
  purpose: String = "conversation",
  conversationId: String? = null,
  language: String = "auto",
  hardwareAec: Boolean = false,
  localBargeInFade: Boolean = true,
  richCards: Boolean = true,
  multimodalInput: String = "snapshot",
  preferQuicOpus: Boolean = false,
): JSONObject {
  val mediaPrefs = JSONArray().apply {
    if (purpose != "dictation" && preferQuicOpus) {
      put("quic-opus")
    }
    put("websocket-pcm")
  }
  val capabilities = VoiceClientCapabilities(
    hardwareAec = hardwareAec,
    localBargeInFade = localBargeInFade,
    richCards = richCards,
    multimodalInput = multimodalInput,
    platform = "android",
  )
  return JSONObject()
    .put("purpose", purpose)
    .apply {
      if (!conversationId.isNullOrBlank()) put("conversationId", conversationId)
      if (language in setOf("auto", "zh", "en")) put("language", language)
    }
    .put("supportedProtocolVersions", JSONArray().put(VOICE_PROTOCOL_VERSION))
    .put("mediaPreferences", mediaPrefs)
    .put("clientCapabilities", capabilities.toJson())
}

internal fun voiceConversationRequest(
  conversationId: String,
  language: String,
  hardwareAec: Boolean = false,
  preferQuicOpus: Boolean = false,
): JSONObject = voiceSessionRequest(
  purpose = "conversation",
  conversationId = conversationId,
  language = language,
  hardwareAec = hardwareAec,
  preferQuicOpus = preferQuicOpus,
)

internal fun parseVoiceSessionResponseV4(
  payload: JSONObject,
  origin: String,
  bearer: String,
  clientCapabilities: VoiceClientCapabilities = VoiceClientCapabilities(hardwareAec = false),
): VoiceCallConnection {
  val protocolVersion = payload.optInt("protocolVersion", -1)
  val websocketPath = payload.optString("websocketPath", "")
  val inputSampleRate = payload.optJSONObject("inputFormat")?.optInt("sampleRate", -1) ?: -1
  val connectionEpoch = payload.optInt("connectionEpoch", 0)
  val resumeToken = payload.optString("resumeToken", "")
  require(
    protocolVersion == VOICE_PROTOCOL_VERSION &&
      websocketPath == VOICE_WS_PATH &&
      inputSampleRate == 16_000 &&
      connectionEpoch in 1..0xffff &&
      resumeToken.length >= 32,
  ) { "UNSUPPORTED_VOICE_SESSION" }
  val timing = payload.optJSONArray("timingMetrics")
  val timingMetrics = (0 until (timing?.length() ?: 0)).map { timing!!.getString(it) }
  val bargeInObj = payload.optJSONObject("bargeIn")
  val bargeIn = if (bargeInObj != null) {
    VoiceBargeInConfig.parse(bargeInObj)
  } else {
    VoiceBargeInConfig(enabled = payload.optBoolean("bargeIn", true))
  }
  val media = VoiceNegotiatedMedia.parse(payload.optJSONObject("media"))
  val resumeGraceMs = payload.optLong("resumeGraceMs", VOICE_DEFAULT_RESUME_GRACE_MS)
    .coerceIn(5_000L, 60_000L)
  return VoiceCallConnection(
    sessionId = payload.getString("sessionId"),
    ticket = payload.getString("ticket"),
    websocketPath = websocketPath,
    connectionEpoch = connectionEpoch,
    origin = origin,
    bearer = bearer,
    maxSessionMs = payload.getJSONObject("limits").getLong("maxSessionMs"),
    routeEngine = payload.getJSONObject("route").getString("engine"),
    bargeIn = bargeIn,
    timingMetrics = timingMetrics,
    resumeToken = resumeToken,
    resumeGraceMs = resumeGraceMs,
    inputMode = payload.optString("inputMode", "server_vad").ifBlank { "server_vad" },
    media = media,
    clientCapabilities = clientCapabilities,
  )
}

internal fun voiceClientEvent(
  type: String,
  payload: JSONObject,
  sentAtMs: Long = System.currentTimeMillis(),
  messageId: String = UUID.randomUUID().toString(),
): String = JSONObject()
  .put("protocolVersion", VOICE_PROTOCOL_VERSION)
  .put("messageId", messageId)
  .put("type", type)
  .put("sentAt", sentAtMs)
  .put("payload", payload)
  .toString()

internal fun voiceSessionStartMessage(
  sessionId: String,
  ticket: String,
  clientCapabilities: VoiceClientCapabilities? = null,
): String = voiceClientEvent(
  "session.start",
  JSONObject()
    .put("sessionId", sessionId)
    .put("ticket", ticket)
    .apply { clientCapabilities?.let { put("clientCapabilities", it.toJson()) } },
)

internal fun voiceSessionResumeMessage(
  sessionId: String,
  resumeToken: String,
  lastServerSeq: Int,
  activeResponseId: String? = null,
  playedDurationMs: Long? = null,
  clientCapabilities: VoiceClientCapabilities? = null,
): String = voiceClientEvent(
  "session.resume",
  JSONObject()
    .put("sessionId", sessionId)
    .put("resumeToken", resumeToken)
    .put("lastServerSeq", lastServerSeq.coerceAtLeast(0))
    .apply {
      if (!activeResponseId.isNullOrBlank()) put("activeResponseId", activeResponseId)
      if (playedDurationMs != null && playedDurationMs >= 0L) {
        put("playedDurationMs", playedDurationMs.coerceAtMost(3_600_000L))
      }
      clientCapabilities?.let { put("clientCapabilities", it.toJson()) }
    },
)

internal fun voiceBargeInLocalMessage(
  responseId: String,
  playedDurationMs: Long,
  detectedAtMs: Long = System.currentTimeMillis(),
  peakRms: Double? = null,
): String {
  require(responseId.isNotBlank()) { "INVALID_BARGE_IN_RESPONSE_ID" }
  return voiceClientEvent(
    "barge_in.local",
    JSONObject()
      .put("responseId", responseId)
      .put("playedDurationMs", playedDurationMs.coerceIn(0L, 3_600_000L))
      .put("detectedAtMs", detectedAtMs.coerceAtLeast(0L))
      .apply {
        if (peakRms != null && peakRms.isFinite()) {
          put("peakRms", peakRms.coerceIn(0.0, 1.0))
        }
      },
  )
}

internal fun voiceApprovalDecisionMessage(
  requestId: String,
  decision: String,
  source: String = "tap",
  spokenUtteranceId: String? = null,
): String {
  require(requestId.isNotBlank()) { "INVALID_APPROVAL_REQUEST_ID" }
  require(decision == "approve" || decision == "reject") { "INVALID_APPROVAL_DECISION" }
  require(source == "tap" || source == "voice") { "INVALID_APPROVAL_SOURCE" }
  return voiceClientEvent(
    "approval.decision",
    JSONObject()
      .put("requestId", requestId)
      .put("decision", decision)
      .put("source", source)
      .apply {
        if (!spokenUtteranceId.isNullOrBlank()) put("spokenUtteranceId", spokenUtteranceId)
      },
  )
}

internal fun voiceMultimodalAttachmentMessage(
  attachmentId: String,
  mimeType: String,
  urlOrBase64Ref: String,
  kind: String = "image",
  caption: String? = null,
): String {
  require(attachmentId.isNotBlank()) { "INVALID_ATTACHMENT_ID" }
  require(mimeType.length in 3..120) { "INVALID_ATTACHMENT_MIME" }
  require(kind == "image" || kind == "screen") { "INVALID_ATTACHMENT_KIND" }
  require(urlOrBase64Ref.isNotEmpty() && urlOrBase64Ref.length <= VOICE_V4_MAX_ATTACHMENT_REF_BYTES) {
    "INVALID_ATTACHMENT_PAYLOAD"
  }
  return voiceClientEvent(
    "input.multimodal_attachment",
    JSONObject()
      .put("attachmentId", attachmentId)
      .put("mimeType", mimeType)
      .put("kind", kind)
      .put("urlOrBase64Ref", urlOrBase64Ref)
      .apply {
        val trimmed = caption?.trim()
        if (!trimmed.isNullOrEmpty()) put("caption", trimmed.take(2_000))
      },
  )
}

internal fun voiceMediaTransportFallbackMessage(
  from: String,
  to: String = "websocket-pcm",
  reason: String,
): String {
  require(from in setOf("quic-opus", "webrtc-opus", "websocket-opus", "websocket-pcm")) {
    "INVALID_MEDIA_TRANSPORT"
  }
  require(to == "websocket-opus" || to == "websocket-pcm") { "INVALID_FALLBACK_TRANSPORT" }
  require(reason.isNotBlank()) { "INVALID_FALLBACK_REASON" }
  return voiceClientEvent(
    "media.transport.fallback",
    JSONObject()
      .put("from", from)
      .put("to", to)
      .put("reason", reason.take(160)),
  )
}

internal fun parseVoiceApprovalRequest(payload: JSONObject): VoiceApprovalRequest {
  val requestId = payload.getString("requestId")
  require(requestId.isNotBlank()) { "INVALID_APPROVAL_REQUEST_ID" }
  val riskLevel = payload.optString("riskLevel", "medium").lowercase().let {
    if (it in setOf("low", "medium", "high")) it else "medium"
  }
  val choicesArray = payload.optJSONArray("choices")
  val choices = buildList {
    if (choicesArray != null) {
      for (i in 0 until choicesArray.length()) {
        val item = choicesArray.optJSONObject(i) ?: continue
        val id = item.optString("id")
        val label = item.optString("label")
        if (id.isNotBlank() && label.isNotBlank()) {
          add(VoiceApprovalChoice(id = id, label = label, description = item.optString("description")))
        }
      }
    }
  }
  val expiresAt = if (payload.has("expiresAt") && !payload.isNull("expiresAt")) {
    payload.optLong("expiresAt", -1L).takeIf { it > 0L }
  } else {
    null
  }
  val allowVoiceConfirm = if (riskLevel == "high") false else payload.optBoolean("allowVoiceConfirm", false)
  return VoiceApprovalRequest(
    requestId = requestId,
    taskId = payload.optString("taskId"),
    responseId = payload.optString("responseId"),
    kind = payload.optString("kind", "approval").ifBlank { "approval" },
    title = payload.optString("title").ifBlank { payload.optString("operation", requestId) },
    summary = payload.optString("summary"),
    operation = payload.optString("operation"),
    target = payload.optString("target"),
    impact = payload.optString("impact"),
    riskLevel = riskLevel,
    allowVoiceConfirm = allowVoiceConfirm,
    choices = choices,
    recommendedChoiceId = payload.optString("recommendedChoiceId"),
    version = payload.optInt("version", 1).coerceAtLeast(1),
    createdAt = payload.optLong("createdAt", 0L).coerceAtLeast(0L),
    expiresAt = expiresAt,
  )
}

internal fun parseVoiceAgentArtifact(payload: JSONObject): VoiceAgentArtifact {
  val artifactId = payload.getString("artifactId")
  require(artifactId.isNotBlank()) { "INVALID_ARTIFACT_ID" }
  val kind = payload.optString("kind", "card").lowercase().let {
    if (it in setOf("card", "table", "code", "file", "link", "summary")) it else "card"
  }
  val content = payload.optString("preview").ifBlank { payload.optString("content") }
  val openUri = payload.optString("openUri").ifBlank { payload.optString("url") }
  return VoiceAgentArtifact(
    artifactId = artifactId,
    taskId = payload.optString("taskId"),
    kind = kind,
    title = payload.optString("title").ifBlank { artifactId },
    content = content,
    mimeType = payload.optString("mimeType"),
    openUri = openUri,
  )
}

internal fun parseVoiceMediaQuality(payload: JSONObject): VoiceMediaQuality {
  val level = payload.optString("level", "good").lowercase().let {
    if (it in setOf("good", "fair", "poor")) it else "good"
  }
  return VoiceMediaQuality(
    rttMs = payload.optDouble("rttMs", 0.0).takeIf { it.isFinite() }?.coerceAtLeast(0.0) ?: 0.0,
    jitterMs = payload.optDouble("jitterMs", 0.0).takeIf { it.isFinite() }?.coerceAtLeast(0.0) ?: 0.0,
    packetLossPct = payload.optDouble("packetLossPct", 0.0).takeIf { it.isFinite() }?.coerceIn(0.0, 100.0) ?: 0.0,
    plcRatePct = payload.optDouble("plcRatePct", 0.0).takeIf { it.isFinite() }?.coerceIn(0.0, 100.0) ?: 0.0,
    pathKind = payload.optString("pathKind", "websocket").ifBlank { "websocket" },
    level = level,
  )
}

/**
 * Encodes an XOP4 24-byte big-endian binary media frame matching
 * `packages/realtime-protocol/src/voice-frame-v4.ts`.
 */
internal fun encodeVoiceV4Frame(frame: VoiceV4AudioFrame): ByteArray {
  val isControlProbe = frame.kind == VOICE_V4_KIND_UPLINK_PROBE ||
    frame.kind == VOICE_V4_KIND_DOWNLINK_FEEDBACK
  val isDtx = (frame.flags and VOICE_V4_FLAG_DTX) != 0
  require(
    frame.kind in VOICE_V4_KIND_UPLINK..VOICE_V4_KIND_DOWNLINK_FEEDBACK &&
      (frame.codec == VOICE_V4_CODEC_PCM_S16LE || frame.codec == VOICE_V4_CODEC_OPUS) &&
      frame.flags >= 0 &&
      (frame.flags and VOICE_V4_MAX_FLAGS_MASK.inv()) == 0 &&
      frame.connectionEpoch in 1..0xffff &&
      frame.durationMs == 20 &&
      frame.streamId in 1L..0xffffffffL &&
      frame.seq in 1L..0xffffffffL &&
      frame.timestampMs in 0L..0xffffffffL &&
      VOICE_V4_FRAME_HEADER_BYTES + frame.payload.size <= VOICE_V4_MAX_FRAME_BYTES,
  ) { "INVALID_VOICE_FRAME" }

  if (!isControlProbe) {
    if (frame.codec == VOICE_V4_CODEC_PCM_S16LE) {
      require(frame.payload.isNotEmpty() && frame.payload.size % 2 == 0) { "INVALID_VOICE_FRAME" }
    } else if (!isDtx) {
      require(frame.payload.isNotEmpty()) { "INVALID_VOICE_FRAME" }
    }
  }

  return ByteBuffer.allocate(VOICE_V4_FRAME_HEADER_BYTES + frame.payload.size)
    .order(ByteOrder.BIG_ENDIAN)
    .apply {
      putInt(VOICE_V4_MAGIC)
      put(VOICE_PROTOCOL_VERSION.toByte())
      put(frame.kind.toByte())
      put(frame.codec.toByte())
      put(frame.flags.toByte())
      putShort(frame.connectionEpoch.toShort())
      putShort(frame.durationMs.toShort())
      putInt(frame.streamId.toInt())
      putInt(frame.seq.toInt())
      putInt(frame.timestampMs.toInt())
      put(frame.payload)
    }.array()
}

/**
 * Decodes an XOP4 24-byte big-endian binary media frame matching
 * `packages/realtime-protocol/src/voice-frame-v4.ts`.
 */
internal fun decodeVoiceV4Frame(bytes: ByteArray, expectedKind: Int? = null): VoiceV4AudioFrame {
  require(bytes.size in VOICE_V4_FRAME_HEADER_BYTES..VOICE_V4_MAX_FRAME_BYTES) {
    "INVALID_VOICE_FRAME"
  }
  val buffer = ByteBuffer.wrap(bytes).order(ByteOrder.BIG_ENDIAN)
  val magic = buffer.int
  val version = buffer.get().toInt() and 0xff
  val kind = buffer.get().toInt() and 0xff
  val codec = buffer.get().toInt() and 0xff
  val flags = buffer.get().toInt() and 0xff
  val connectionEpoch = buffer.short.toInt() and 0xffff
  val durationMs = buffer.short.toInt() and 0xffff
  val streamId = buffer.int.toLong() and 0xffffffffL
  val seq = buffer.int.toLong() and 0xffffffffL
  val timestampMs = buffer.int.toLong() and 0xffffffffL

  require(
    magic == VOICE_V4_MAGIC &&
      version == VOICE_PROTOCOL_VERSION &&
      kind in VOICE_V4_KIND_UPLINK..VOICE_V4_KIND_DOWNLINK_FEEDBACK &&
      (expectedKind == null || kind == expectedKind) &&
      (codec == VOICE_V4_CODEC_PCM_S16LE || codec == VOICE_V4_CODEC_OPUS) &&
      (flags and VOICE_V4_MAX_FLAGS_MASK.inv()) == 0 &&
      connectionEpoch > 0 &&
      durationMs == 20 &&
      streamId > 0L &&
      seq > 0L,
  ) { "INVALID_VOICE_FRAME" }

  val payload = ByteArray(bytes.size - VOICE_V4_FRAME_HEADER_BYTES).also(buffer::get)
  val isControlProbe = kind == VOICE_V4_KIND_UPLINK_PROBE || kind == VOICE_V4_KIND_DOWNLINK_FEEDBACK
  val isDtx = (flags and VOICE_V4_FLAG_DTX) != 0

  if (!isControlProbe) {
    if (codec == VOICE_V4_CODEC_PCM_S16LE) {
      require(payload.isNotEmpty() && payload.size % 2 == 0) { "INVALID_VOICE_FRAME" }
    } else if (!isDtx) {
      require(payload.isNotEmpty()) { "INVALID_VOICE_FRAME" }
    }
  }

  return VoiceV4AudioFrame(
    kind = kind,
    codec = codec,
    flags = flags,
    connectionEpoch = connectionEpoch,
    durationMs = durationMs,
    streamId = streamId,
    seq = seq,
    timestampMs = timestampMs,
    payload = payload,
  )
}

internal fun isVoiceV4Frame(bytes: ByteArray): Boolean {
  if (bytes.size < 5) return false
  val buffer = ByteBuffer.wrap(bytes, 0, 5).order(ByteOrder.BIG_ENDIAN)
  return buffer.int == VOICE_V4_MAGIC && (buffer.get().toInt() and 0xff) == VOICE_PROTOCOL_VERSION
}

internal fun voiceUplinkV4(
  epoch: Int,
  streamId: Long,
  sequence: Long,
  timestampMs: Long,
  audio: ByteArray,
  codec: Int = VOICE_V4_CODEC_PCM_S16LE,
  flags: Int = 0,
): ByteArray = encodeVoiceV4Frame(
  VoiceV4AudioFrame(
    kind = VOICE_V4_KIND_UPLINK,
    codec = codec,
    flags = flags,
    connectionEpoch = epoch,
    durationMs = 20,
    streamId = streamId,
    seq = sequence,
    timestampMs = timestampMs,
    payload = audio,
  ),
)

internal fun parseVoiceDownlinkV4(bytes: ByteArray): VoiceV4AudioFrame =
  decodeVoiceV4Frame(bytes, expectedKind = VOICE_V4_KIND_DOWNLINK)
