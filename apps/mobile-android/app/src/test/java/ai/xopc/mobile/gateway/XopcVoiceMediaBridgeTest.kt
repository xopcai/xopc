package ai.xopc.mobile.gateway

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.abs
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class XopcVoiceMediaBridgeTest {

  @Test
  fun serializesOpenConfigMatchingRustFfiCamelCaseSchema() {
    val config = XopcVoiceOpenConfig(
      peerEndpointId = "  " + "0123456789abcdef".repeat(4) + "  ",
      sessionId = "voice-sess-42",
      mediaToken = "t".repeat(32),
      relayUrl = "https://relay.xopc.ai/",
      directAddrs = listOf("192.168.1.5:4433", "  "),
      connectionEpoch = 3,
      sampleRateIn = 16_000,
      sampleRateOut = 24_000,
      codec = "opus",
      opus = XopcVoiceOpusConfig(
        sampleRate = 24_000,
        channels = 1,
        uplinkBitrateBps = 24_000,
        downlinkBitrateBps = 32_000,
        dtx = true,
        inbandFec = true,
      ),
    )

    val json = config.toJson()
    assertEquals("0123456789abcdef".repeat(4), json.getString("peerEndpointId"))
    assertEquals("voice-sess-42", json.getString("sessionId"))
    assertEquals("t".repeat(32), json.getString("mediaToken"))
    assertEquals("https://relay.xopc.ai/", json.getString("relayUrl"))
    assertEquals(1, json.getJSONArray("directAddrs").length())
    assertEquals("192.168.1.5:4433", json.getJSONArray("directAddrs").getString(0))
    assertEquals(3, json.getInt("connectionEpoch"))
    assertEquals(16_000, json.getInt("sampleRateIn"))
    assertEquals(24_000, json.getInt("sampleRateOut"))
    assertEquals("opus", json.getString("codec"))

    val opus = json.getJSONObject("opus")
    assertEquals(24_000, opus.getInt("sampleRate"))
    assertEquals(1, opus.getInt("channels"))
    assertEquals(24_000, opus.getInt("uplinkBitrateBps"))
    assertEquals(32_000, opus.getInt("downlinkBitrateBps"))
    assertTrue(opus.getBoolean("dtx"))
    assertTrue(opus.getBoolean("inbandFec"))
  }

  @Test
  fun parsesVoiceMediaStatsEnvelopesAndRejectsInvalidPayloads() {
    val raw = """
      {
        "ok": true,
        "datagram": true,
        "pathKind": "direct_lan",
        "stats": {
          "rttMs": 8.5,
          "jitterMs": 3.2,
          "packetLossPct": 0.45,
          "plcRatePct": 0.2,
          "targetJitterMs": 40,
          "queuedFrames": 2,
          "underrunCount": 1,
          "fecRecoveredCount": 4,
          "plcFrames": 2,
          "framesPlayed": 1000,
          "level": "good"
        }
      }
    """.trimIndent()

    val parsed = XopcVoiceMediaStats.parse(raw)
    assertNotNull(parsed)
    assertTrue(parsed!!.datagram)
    assertEquals(XopcLinkPathKind.DIRECT_LAN, parsed.pathKind)
    assertEquals(8.5, parsed.rttMs, 0.001)
    assertEquals(3.2, parsed.jitterMs, 0.001)
    assertEquals(0.45, parsed.packetLossPct, 0.001)
    assertEquals(0.2, parsed.plcRatePct, 0.001)
    assertEquals(40, parsed.targetJitterMs)
    assertEquals(2, parsed.queuedFrames)
    assertEquals(1L, parsed.underrunCount)
    assertEquals(4L, parsed.fecRecoveredCount)
    assertEquals(2L, parsed.plcFrames)
    assertEquals(1000L, parsed.framesPlayed)
    assertEquals("good", parsed.level)

    assertNull(XopcVoiceMediaStats.parse("""{"ok":false,"error":"closed"}"""))
    assertNull(XopcVoiceMediaStats.parse("""{"ok":true}"""))
    assertNull(XopcVoiceMediaStats.parse("not-json"))
    assertNull(XopcVoiceMediaStats.parse(null))
  }

  @Test
  fun bridgeSupportsShortArrayAndByteBufferLifecycleWithIdempotentClose() {
    val fake = FakeVoiceNativeBridge()
    val config = XopcVoiceOpenConfig(
      peerEndpointId = "0123456789abcdef".repeat(4),
      sessionId = "sess-1",
      mediaToken = "k".repeat(32),
    )

    val bridge = XopcVoiceMediaBridge.open(linkHandle = 77L, config = config, nativeBridge = fake)
    assertTrue(bridge.datagram)
    assertEquals(999L, bridge.sessionTag)
    assertFalse(bridge.isClosed)

    // ShortArray capture push
    val captureShorts = ShortArray(320) { (it * 10).toShort() }
    assertEquals(0, bridge.pushCapture(streamId = 2, pcm = captureShorts, flags = 1, timestampMs = 40))
    assertEquals(320, fake.lastCaptured.size)
    assertEquals(20.toShort(), fake.lastCaptured[2])

    // Little-endian ByteBuffer capture push (must not mutate caller position)
    val captureBuf = ByteBuffer.allocateDirect(8).order(ByteOrder.LITTLE_ENDIAN)
    captureBuf.putShort(1234).putShort(-5678).putShort(9000).putShort(-1)
    captureBuf.flip()
    assertEquals(1, bridge.pushCapture(streamId = 3, pcmBytes = captureBuf, flags = 0, timestampMs = 60))
    assertEquals(0, captureBuf.position())
    assertEquals(4, fake.lastCaptured.size)
    assertEquals(1234.toShort(), fake.lastCaptured[0])
    assertEquals((-5678).toShort(), fake.lastCaptured[1])

    // ShortArray playback poll
    val playbackShorts = ShortArray(4)
    val shortRes = bridge.pollPlayback(playbackShorts)
    assertNotNull(shortRes)
    assertEquals(4, shortRes!!.samplesWritten)
    assertEquals(7, shortRes.streamId)
    assertEquals(120, shortRes.playedMs)
    assertEquals(VoicePlaybackPollState.AUDIO, shortRes.state)
    assertEquals(1000.toShort(), playbackShorts[0])
    assertEquals(1003.toShort(), playbackShorts[3])

    // ByteBuffer playback poll
    val playbackBuf = ByteBuffer.allocate(8)
    val bufRes = bridge.pollPlayback(playbackBuf)
    assertNotNull(bufRes)
    assertEquals(8, playbackBuf.position())
    playbackBuf.flip()
    playbackBuf.order(ByteOrder.LITTLE_ENDIAN)
    assertEquals(1000.toShort(), playbackBuf.short)
    assertEquals(1001.toShort(), playbackBuf.short)

    // Barge-in fade, epoch update, stats
    assertEquals(180, bridge.bargeInFade(streamId = 7, fadeMs = 15))
    assertEquals(15, fake.lastFadeMs)
    assertTrue(bridge.updateEpoch(4))
    assertEquals(4, fake.lastEpoch)
    val stats = bridge.getStats()
    assertNotNull(stats)
    assertEquals(XopcLinkPathKind.DIRECT_IPV6, stats!!.pathKind)

    // Double close is idempotent and blocks subsequent calls safely
    bridge.close()
    bridge.close()
    assertTrue(bridge.isClosed)
    assertEquals(1, fake.closeCount.get())
    assertEquals(-1, bridge.pushCapture(1, captureShorts))
    assertNull(bridge.pollPlayback(playbackShorts))
    assertEquals(0, bridge.bargeInFade(7, 15))
    assertFalse(bridge.updateEpoch(5))
    assertNull(bridge.getStats())
  }

  @Test
  fun openRejectsInvalidHandleOrNativeError() {
    val fake = FakeVoiceNativeBridge(openOk = false)
    val config = XopcVoiceOpenConfig(
      peerEndpointId = "0123456789abcdef".repeat(4),
      sessionId = "sess-bad",
      mediaToken = "k".repeat(32),
    )
    assertThrows(IllegalArgumentException::class.java) {
      XopcVoiceMediaBridge.open(linkHandle = 0L, config = config, nativeBridge = fake)
    }
    val err = assertThrows(IllegalStateException::class.java) {
      XopcVoiceMediaBridge.open(linkHandle = 55L, config = config, nativeBridge = fake)
    }
    assertEquals("open failed", err.message)
  }

  @Test
  fun cosineFadeOutRampsSmoothlyOver15MsWithoutClicksAndZeroesTail() {
    assertEquals(1f, cosineFadeOutGain(0, 360), 0.0001f)
    assertEquals(0.5f, cosineFadeOutGain(180, 360), 0.0001f)
    assertTrue(cosineFadeOutGain(359, 360) < 0.001f)
    assertEquals(0f, cosineFadeOutGain(360, 360), 0.0001f)

    // 20 ms @ 24 kHz = 480 samples; 15 ms fade = 360 samples
    val pcm = ShortArray(480) { 20_000 }
    val fadedCount = applyCosineFadeOutPcm16(pcm, sampleRate = 24_000, fadeMs = 15)
    assertEquals(360, fadedCount)
    assertEquals(20_000.toShort(), pcm[0])
    assertTrue("Midpoint should be ~50% amplitude", abs(pcm[180] - 10_000) <= 2)
    for (i in 1 until 360) {
      assertTrue("Cosine fade must be monotonically non-increasing at $i", pcm[i] <= pcm[i - 1])
    }
    for (i in 360 until 480) {
      assertEquals("Tail after 15 ms must be exact silence at $i", 0.toShort(), pcm[i])
    }

    // Little-endian ByteArray roundtrip on full-scale signal (must not overflow)
    val fullScaleBytes = ByteArray(960)
    val bb = ByteBuffer.wrap(fullScaleBytes).order(ByteOrder.LITTLE_ENDIAN)
    repeat(480) { i -> bb.putShort(if (i % 2 == 0) Short.MAX_VALUE else Short.MIN_VALUE) }
    val fadedBytes = applyCosineFadeOutPcm16Le(fullScaleBytes, sampleRate = 24_000, fadeMs = 15)
    assertEquals(960, fadedBytes.size)
    val outShorts = ShortArray(480)
    ByteBuffer.wrap(fadedBytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(outShorts)
    assertEquals(Short.MAX_VALUE, outShorts[0])
    assertTrue(abs(outShorts[359].toInt()) < 5)
    assertEquals(0.toShort(), outShorts[360])
    assertEquals(0.toShort(), outShorts[479])
  }

  private class FakeVoiceNativeBridge(
    private val openOk: Boolean = true,
  ) : XopcVoiceNativeBridge {
    val closeCount = AtomicInteger(0)
    var lastCaptured = ShortArray(0)
    var lastFadeMs = -1
    var lastEpoch = -1

    override fun open(linkHandle: Long, configJson: String, output: Array<String?>): Long {
      if (!openOk) {
        output[0] = JSONObject().put("ok", false).put("error", "open failed").toString()
        return 0L
      }
      output[0] = JSONObject()
        .put("ok", true)
        .put("datagram", true)
        .put("sessionTag", 999L)
        .toString()
      return 1234L
    }

    override fun pushCapture(
      voiceHandle: Long,
      streamId: Int,
      pcm: ShortArray,
      flags: Int,
      timestampMs: Int,
    ): Int {
      lastCaptured = pcm.copyOf()
      return if (streamId == 3) 1 else 0
    }

    override fun pollPlayback(
      voiceHandle: Long,
      outPcm: ShortArray,
      outMeta: Array<String?>,
    ): Int {
      for (i in outPcm.indices) {
        outPcm[i] = (1000 + i).toShort()
      }
      outMeta[0] = JSONObject()
        .put("streamId", 7)
        .put("playedMs", 120)
        .put("state", VoicePlaybackPollState.AUDIO.wireCode)
        .toString()
      return outPcm.size
    }

    override fun bargeInFade(voiceHandle: Long, streamId: Int, fadeMs: Int): Int {
      lastFadeMs = fadeMs
      return 180
    }

    override fun updateEpoch(voiceHandle: Long, epoch: Int): Int {
      lastEpoch = epoch
      return 0
    }

    override fun getStats(voiceHandle: Long): String = JSONObject()
      .put("ok", true)
      .put("datagram", true)
      .put("pathKind", "direct_ipv6")
      .put(
        "stats",
        JSONObject()
          .put("rttMs", 14.0)
          .put("jitterMs", 5.0)
          .put("packetLossPct", 0.0)
          .put("plcRatePct", 0.0)
          .put("targetJitterMs", 40)
          .put("queuedFrames", 1)
          .put("underrunCount", 0)
          .put("fecRecoveredCount", 0)
          .put("plcFrames", 0)
          .put("framesPlayed", 50)
          .put("level", "good"),
      )
      .toString()

    override fun close(voiceHandle: Long) {
      closeCount.incrementAndGet()
    }
  }
}
