package ai.xopc.mobile.gateway

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceProtocolTest {
  @Test fun voiceSessionRequestMatchesStrictV4Contract() {
    // Non-P2P / cloud default must request only websocket-pcm so servers never negotiate unbacked quic-opus.
    val request = voiceConversationRequest("chat-1", "zh", hardwareAec = true)
    assertEquals("conversation", request.getString("purpose"))
    assertEquals("chat-1", request.getString("conversationId"))
    assertEquals("zh", request.getString("language"))
    val versions = request.getJSONArray("supportedProtocolVersions")
    assertEquals(1, versions.length())
    assertEquals(4, versions.getInt(0))
    val mediaPrefs = request.getJSONArray("mediaPreferences")
    assertEquals(1, mediaPrefs.length())
    assertEquals("websocket-pcm", mediaPrefs.getString(0))
    val caps = request.getJSONObject("clientCapabilities")
    assertTrue(caps.getBoolean("hardwareAec"))
    assertTrue(caps.getBoolean("localBargeInFade"))
    assertTrue(caps.getBoolean("richCards"))
    assertEquals("snapshot", caps.getString("multimodalInput"))
    assertEquals("android", caps.getString("platform"))
    assertFalse(request.has("mode"))
    assertFalse(request.has("openingGreeting"))

    // P2P link session with native QUIC available prefers quic-opus with websocket-pcm fallback.
    val p2pRequest = voiceConversationRequest("chat-1", "zh", hardwareAec = true, preferQuicOpus = true)
    val p2pPrefs = p2pRequest.getJSONArray("mediaPreferences")
    assertEquals(2, p2pPrefs.length())
    assertEquals("quic-opus", p2pPrefs.getString(0))
    assertEquals("websocket-pcm", p2pPrefs.getString(1))

    // Dictation always uses websocket-pcm even when preferQuicOpus is true.
    val dictation = voiceSessionRequest(
      purpose = "dictation",
      language = "en",
      hardwareAec = false,
      preferQuicOpus = true,
    )
    assertEquals("dictation", dictation.getString("purpose"))
    assertFalse(dictation.has("conversationId"))
    val dictationPrefs = dictation.getJSONArray("mediaPreferences")
    assertEquals(1, dictationPrefs.length())
    assertEquals("websocket-pcm", dictationPrefs.getString(0))
    assertFalse(dictation.getJSONObject("clientCapabilities").getBoolean("hardwareAec"))
  }

  @Test fun parsesV4SessionResponseAndRejectsLegacyV3() {
    val payload = JSONObject()
      .put("sessionId", "11111111-1111-4111-8111-111111111111")
      .put("ticket", "t".repeat(40))
      .put("resumeToken", "r".repeat(40))
      .put("resumeGraceMs", 30_000)
      .put("websocketPath", VOICE_WS_PATH)
      .put("protocolVersion", 4)
      .put("connectionEpoch", 2)
      .put("purpose", "conversation")
      .put("inputMode", "hybrid_eou")
      .put(
        "bargeIn",
        JSONObject()
          .put("enabled", true)
          .put("mode", "acoustic_instant")
          .put("localFadeMs", 15),
      )
      .put("inputFormat", JSONObject().put("encoding", "pcm_s16le").put("sampleRate", 16_000).put("channels", 1))
      .put(
        "media",
        JSONObject()
          .put("transport", "quic-opus")
          .put("codec", "opus")
          .put("frameDurationMs", 20)
          .put(
            "opus",
            JSONObject()
              .put("sampleRate", 24_000)
              .put("channels", 1)
              .put("uplinkBitrateBps", 24_000)
              .put("downlinkBitrateBps", 32_000)
              .put("dtx", true)
              .put("inbandFec", true),
          )
          .put(
            "quicMedia",
            JSONObject()
              .put("alpn", "xopc/voice/media/4")
              .put("mediaToken", "m".repeat(36))
              .put("maxDatagramBytes", 1_200),
          ),
      )
      .put("limits", JSONObject().put("maxBinaryFrameBytes", 65_536).put("maxSessionMs", 1_800_000).put("idleTimeoutMs", 60_000))
      .put("route", JSONObject().put("engine", "omni"))
      .put("timingMetrics", JSONArray().put("speech_end_to_audio_buffered"))

    val conn = parseVoiceSessionResponseV4(
      payload = payload,
      origin = "https://gw.local",
      bearer = "xopc_at_test",
      clientCapabilities = VoiceClientCapabilities(hardwareAec = true),
    )
    assertEquals("11111111-1111-4111-8111-111111111111", conn.sessionId)
    assertEquals("/api/voice/realtime/v4/ws", conn.websocketPath)
    assertEquals(2, conn.connectionEpoch)
    assertEquals("r".repeat(40), conn.resumeToken)
    assertEquals(30_000L, conn.resumeGraceMs)
    assertEquals("hybrid_eou", conn.inputMode)
    assertTrue(conn.bargeIn.isAcousticInstant)
    assertEquals(15, conn.bargeIn.localFadeMs)
    assertEquals("quic-opus", conn.media.transport)
    assertEquals("opus", conn.media.codec)
    assertEquals("xopc/voice/media/4", conn.media.quicAlpn)
    assertEquals(listOf("speech_end_to_audio_buffered"), conn.timingMetrics)

    // Reject v3 protocolVersion
    val legacy = JSONObject(payload.toString()).put("protocolVersion", 3)
    assertThrows(IllegalArgumentException::class.java) {
      parseVoiceSessionResponseV4(legacy, "https://gw.local", "tok")
    }
    // Reject v3 websocketPath
    val wrongPath = JSONObject(payload.toString()).put("websocketPath", "/api/voice/realtime/v3/ws")
    assertThrows(IllegalArgumentException::class.java) {
      parseVoiceSessionResponseV4(wrongPath, "https://gw.local", "tok")
    }
  }

  @Test fun xop4BinaryFrameRoundtripMatchesCanonicalWireLayout() {
    val audio = ByteArray(640) { (it * 3).toByte() }
    val encoded = voiceUplinkV4(
      epoch = 7,
      streamId = 42L,
      sequence = 9L,
      timestampMs = 1_240L,
      audio = audio,
      codec = VOICE_V4_CODEC_PCM_S16LE,
      flags = VOICE_V4_FLAG_START,
    )
    assertEquals(VOICE_V4_FRAME_HEADER_BYTES + 640, encoded.size)
    assertTrue(isVoiceV4Frame(encoded))

    val header = ByteBuffer.wrap(encoded).order(ByteOrder.BIG_ENDIAN)
    assertEquals(0x584f5034, header.int)
    assertEquals(4, header.get().toInt() and 0xff)
    assertEquals(VOICE_V4_KIND_UPLINK, header.get().toInt() and 0xff)
    assertEquals(VOICE_V4_CODEC_PCM_S16LE, header.get().toInt() and 0xff)
    assertEquals(VOICE_V4_FLAG_START, header.get().toInt() and 0xff)
    assertEquals(7, header.short.toInt() and 0xffff)
    assertEquals(20, header.short.toInt() and 0xffff)
    assertEquals(42L, header.int.toLong() and 0xffffffffL)
    assertEquals(9L, header.int.toLong() and 0xffffffffL)
    assertEquals(1_240L, header.int.toLong() and 0xffffffffL)

    val decoded = decodeVoiceV4Frame(encoded, expectedKind = VOICE_V4_KIND_UPLINK)
    assertEquals(VOICE_V4_KIND_UPLINK, decoded.kind)
    assertEquals(VOICE_V4_CODEC_PCM_S16LE, decoded.codec)
    assertEquals(VOICE_V4_FLAG_START, decoded.flags)
    assertEquals(7, decoded.connectionEpoch)
    assertEquals(20, decoded.durationMs)
    assertEquals(42L, decoded.streamId)
    assertEquals(9L, decoded.seq)
    assertEquals(1_240L, decoded.timestampMs)
    assertArrayEquals(audio, decoded.payload)

    // Downlink roundtrip with unsigned 32-bit values and Opus DTX empty frame
    val opusDtx = encodeVoiceV4Frame(
      VoiceV4AudioFrame(
        kind = VOICE_V4_KIND_DOWNLINK,
        codec = VOICE_V4_CODEC_OPUS,
        flags = VOICE_V4_FLAG_DTX or VOICE_V4_FLAG_HAS_FEC,
        connectionEpoch = 65_535,
        durationMs = 20,
        streamId = 0x80000001L,
        seq = 0x90000002L,
        timestampMs = 0xa0000003L,
        payload = ByteArray(0),
      ),
    )
    val decodedDtx = parseVoiceDownlinkV4(opusDtx)
    assertEquals(65_535, decodedDtx.connectionEpoch)
    assertEquals(0x80000001L, decodedDtx.streamId)
    assertEquals(0x90000002L, decodedDtx.seq)
    assertEquals(0xa0000003L, decodedDtx.timestampMs)
    assertEquals(0, decodedDtx.payload.size)
  }

  @Test fun xop4RejectsInvalidMagicVersionDirectionAndPayloads() {
    val validDownlink = encodeVoiceV4Frame(
      VoiceV4AudioFrame(
        kind = VOICE_V4_KIND_DOWNLINK,
        codec = VOICE_V4_CODEC_PCM_S16LE,
        connectionEpoch = 3,
        durationMs = 20,
        streamId = 5L,
        seq = 1L,
        timestampMs = 0L,
        payload = ByteArray(960),
      ),
    )
    assertEquals(960, parseVoiceDownlinkV4(validDownlink).payload.size)

    // Invalid magic ("XOP3")
    val legacyMagic = validDownlink.copyOf().also { it[3] = '3'.code.toByte() }
    assertFalse(isVoiceV4Frame(legacyMagic))
    assertThrows(IllegalArgumentException::class.java) { parseVoiceDownlinkV4(legacyMagic) }

    // Wrong version
    val wrongVersion = validDownlink.copyOf().also { it[4] = 3 }
    assertFalse(isVoiceV4Frame(wrongVersion))
    assertThrows(IllegalArgumentException::class.java) { parseVoiceDownlinkV4(wrongVersion) }

    // Wrong kind (uplink passed to downlink parser)
    val wrongKind = validDownlink.copyOf().also { it[5] = VOICE_V4_KIND_UPLINK.toByte() }
    assertThrows(IllegalArgumentException::class.java) { parseVoiceDownlinkV4(wrongKind) }

    // Odd PCM payload length
    assertThrows(IllegalArgumentException::class.java) {
      parseVoiceDownlinkV4(validDownlink.copyOf(validDownlink.size - 1))
    }
    assertThrows(IllegalArgumentException::class.java) {
      voiceUplinkV4(1, 1L, 1L, 0L, ByteArray(641))
    }

    // Invalid flags bit outside 0x1F
    val badFlags = validDownlink.copyOf().also { it[7] = 0x20.toByte() }
    assertThrows(IllegalArgumentException::class.java) { parseVoiceDownlinkV4(badFlags) }

    // Non-DTX Opus with empty payload rejected
    assertThrows(IllegalArgumentException::class.java) {
      encodeVoiceV4Frame(
        VoiceV4AudioFrame(
          kind = VOICE_V4_KIND_UPLINK,
          codec = VOICE_V4_CODEC_OPUS,
          flags = 0,
          connectionEpoch = 1,
          streamId = 1L,
          seq = 1L,
          timestampMs = 0L,
          payload = ByteArray(0),
        ),
      )
    }
  }

  @Test fun controlMessageBuildersMatchStrictV4Schema() {
    val start = JSONObject(
      voiceSessionStartMessage(
        sessionId = "11111111-1111-4111-8111-111111111111",
        ticket = "t".repeat(40),
        clientCapabilities = VoiceClientCapabilities(hardwareAec = true),
      ),
    )
    assertEquals(4, start.getInt("protocolVersion"))
    assertEquals("session.start", start.getString("type"))
    assertEquals("android", start.getJSONObject("payload").getJSONObject("clientCapabilities").getString("platform"))

    val resume = JSONObject(
      voiceSessionResumeMessage(
        sessionId = "11111111-1111-4111-8111-111111111111",
        resumeToken = "r".repeat(40),
        lastServerSeq = 17,
        activeResponseId = "resp-1",
        playedDurationMs = 1_250L,
      ),
    )
    assertEquals("session.resume", resume.getString("type"))
    val resumePayload = resume.getJSONObject("payload")
    assertEquals("r".repeat(40), resumePayload.getString("resumeToken"))
    assertEquals(17, resumePayload.getInt("lastServerSeq"))
    assertEquals("resp-1", resumePayload.getString("activeResponseId"))
    assertEquals(1_250L, resumePayload.getLong("playedDurationMs"))

    val bargeIn = JSONObject(
      voiceBargeInLocalMessage(
        responseId = "resp-1",
        playedDurationMs = 640L,
        detectedAtMs = 1_700_000_000_000L,
        peakRms = 0.42,
      ),
    )
    assertEquals("barge_in.local", bargeIn.getString("type"))
    val bargePayload = bargeIn.getJSONObject("payload")
    assertEquals("resp-1", bargePayload.getString("responseId"))
    assertEquals(640L, bargePayload.getLong("playedDurationMs"))
    assertEquals(1_700_000_000_000L, bargePayload.getLong("detectedAtMs"))
    assertEquals(0.42, bargePayload.getDouble("peakRms"), 0.0001)

    val decision = JSONObject(
      voiceApprovalDecisionMessage(
        requestId = "req-1",
        decision = "approve",
        source = "tap",
      ),
    )
    assertEquals("approval.decision", decision.getString("type"))
    val decisionPayload = decision.getJSONObject("payload")
    assertEquals("req-1", decisionPayload.getString("requestId"))
    assertEquals("approve", decisionPayload.getString("decision"))
    assertEquals("tap", decisionPayload.getString("source"))
    assertFalse(decisionPayload.has("confirmedVia"))

    assertThrows(IllegalArgumentException::class.java) {
      voiceApprovalDecisionMessage("req-1", "allow", "tap")
    }
    assertThrows(IllegalArgumentException::class.java) {
      voiceApprovalDecisionMessage("req-1", "approve", "button")
    }

    val attachment = JSONObject(
      voiceMultimodalAttachmentMessage(
        attachmentId = "att-1",
        mimeType = "image/jpeg",
        urlOrBase64Ref = "data:image/jpeg;base64,/9j/4AAQ",
        kind = "image",
        caption = "Error screenshot",
      ),
    )
    assertEquals("input.multimodal_attachment", attachment.getString("type"))
    val attPayload = attachment.getJSONObject("payload")
    assertEquals("att-1", attPayload.getString("attachmentId"))
    assertEquals("image/jpeg", attPayload.getString("mimeType"))
    assertEquals("image", attPayload.getString("kind"))
    assertEquals("data:image/jpeg;base64,/9j/4AAQ", attPayload.getString("urlOrBase64Ref"))
    assertEquals("Error screenshot", attPayload.getString("caption"))

    assertThrows(IllegalArgumentException::class.java) {
      voiceMultimodalAttachmentMessage("att-big", "image/jpeg", "a".repeat(VOICE_V4_MAX_ATTACHMENT_REF_BYTES + 1))
    }

    val fallback = JSONObject(
      voiceMediaTransportFallbackMessage(from = "quic-opus", to = "websocket-pcm", reason = "quic_timeout"),
    )
    assertEquals("media.transport.fallback", fallback.getString("type"))
    assertEquals("quic-opus", fallback.getJSONObject("payload").getString("from"))
    assertEquals("websocket-pcm", fallback.getJSONObject("payload").getString("to"))
    assertEquals("quic_timeout", fallback.getJSONObject("payload").getString("reason"))
  }

  @Test fun parsesApprovalArtifactAndMediaQualityEvents() {
    val highRisk = parseVoiceApprovalRequest(
      JSONObject()
        .put("requestId", "req-high")
        .put("taskId", "task-1")
        .put("kind", "approval")
        .put("title", "Delete production table")
        .put("summary", "Will permanently delete rows")
        .put("operation", "db.drop")
        .put("target", "prod.users")
        .put("impact", "Irreversible data loss")
        .put("riskLevel", "high")
        // Even if server flag were true, high risk must enforce explicit tap confirmation.
        .put("allowVoiceConfirm", true)
        .put("version", 2)
        .put("createdAt", 1_700_000_000_000L),
    )
    assertEquals("req-high", highRisk.requestId)
    assertEquals("high", highRisk.riskLevel)
    assertFalse(highRisk.allowVoiceConfirm)
    assertTrue(highRisk.requiresExplicitTap)
    assertEquals("prod.users", highRisk.target)
    assertEquals("Irreversible data loss", highRisk.impact)
    assertNull(highRisk.expiresAt)

    val lowRisk = parseVoiceApprovalRequest(
      JSONObject()
        .put("requestId", "req-low")
        .put("title", "Create calendar event")
        .put("summary", "Sync at 3pm")
        .put("operation", "calendar.create")
        .put("riskLevel", "low")
        .put("allowVoiceConfirm", true)
        .put("createdAt", 1_700_000_000_000L),
    )
    assertTrue(lowRisk.allowVoiceConfirm)
    assertFalse(lowRisk.requiresExplicitTap)

    val artifact = parseVoiceAgentArtifact(
      JSONObject()
        .put("taskId", "task-1")
        .put("artifactId", "art-1")
        .put("kind", "code")
        .put("title", "Diff summary")
        .put("preview", "fun main() {}")
        .put("openUri", "xopc://open?kind=task&id=task-1"),
    )
    assertEquals("art-1", artifact.artifactId)
    assertEquals("code", artifact.kind)
    assertEquals("fun main() {}", artifact.content)
    assertEquals("xopc://open?kind=task&id=task-1", artifact.openUri)

    val quality = parseVoiceMediaQuality(
      JSONObject()
        .put("rttMs", 28.5)
        .put("jitterMs", 4.2)
        .put("packetLossPct", 0.5)
        .put("plcRatePct", 0.2)
        .put("pathKind", "direct_lan")
        .put("level", "good"),
    )
    assertEquals(28.5, quality.rttMs, 0.001)
    assertEquals("direct_lan", quality.pathKind)
    assertEquals("good", quality.level)
  }
}
