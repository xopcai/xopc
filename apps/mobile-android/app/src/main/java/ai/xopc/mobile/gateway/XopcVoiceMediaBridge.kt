package ai.xopc.mobile.gateway

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.read
import kotlin.concurrent.write
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

internal const val DEFAULT_VOICE_BARGE_IN_FADE_MS = 15

/**
 * Opus parameters matching `xopc_voice_media::OpusConfig` (camelCase JSON).
 */
data class XopcVoiceOpusConfig(
  val sampleRate: Int = 24_000,
  val channels: Int = 1,
  val uplinkBitrateBps: Int = 24_000,
  val downlinkBitrateBps: Int = 32_000,
  val dtx: Boolean = true,
  val inbandFec: Boolean = true,
) {
  fun toJson(): JSONObject = JSONObject()
    .put("sampleRate", sampleRate)
    .put("channels", channels)
    .put("uplinkBitrateBps", uplinkBitrateBps)
    .put("downlinkBitrateBps", downlinkBitrateBps)
    .put("dtx", dtx)
    .put("inbandFec", inbandFec)
}

/**
 * Open configuration matching `xopc_link_mobile_ffi::voice::OpenVoiceConfig` (camelCase JSON).
 */
data class XopcVoiceOpenConfig(
  val peerEndpointId: String,
  val sessionId: String,
  val mediaToken: String,
  val relayUrl: String? = null,
  val directAddrs: List<String> = emptyList(),
  val connectionEpoch: Int = 1,
  val sampleRateIn: Int = 16_000,
  val sampleRateOut: Int = 24_000,
  val codec: String = "opus",
  val opus: XopcVoiceOpusConfig? = XopcVoiceOpusConfig(),
) {
  fun toJson(): JSONObject {
    val root = JSONObject()
      .put("peerEndpointId", peerEndpointId.trim())
      .put("sessionId", sessionId)
      .put("mediaToken", mediaToken)
      .put("connectionEpoch", connectionEpoch.coerceIn(1, 0xffff))
      .put("sampleRateIn", sampleRateIn)
      .put("sampleRateOut", sampleRateOut)
      .put("codec", codec)
    relayUrl?.trim()?.takeIf { it.isNotEmpty() }?.let { root.put("relayUrl", it) }
    if (directAddrs.isNotEmpty()) {
      val array = JSONArray()
      for (addr in directAddrs) {
        val trimmed = addr.trim()
        if (trimmed.isNotEmpty()) array.put(trimmed)
      }
      if (array.length() > 0) root.put("directAddrs", array)
    }
    opus?.let { root.put("opus", it.toJson()) }
    return root
  }
}

/**
 * Playback poll state matching `xopc_voice_media::PlaybackPollState` wire codes.
 */
enum class VoicePlaybackPollState(val wireCode: Int) {
  SILENCE(0),
  AUDIO(1),
  PLC_CONCEALED(2),
  FADING_OUT(3);

  companion object {
    fun fromWire(code: Int): VoicePlaybackPollState = entries.firstOrNull { it.wireCode == code } ?: SILENCE
  }
}

data class VoicePlaybackPollResult(
  val samplesWritten: Int,
  val streamId: Int,
  val playedMs: Int,
  val state: VoicePlaybackPollState,
) {
  companion object {
    internal fun parse(samplesWritten: Int, metaJson: String?): VoicePlaybackPollResult {
      if (metaJson.isNullOrBlank()) {
        return VoicePlaybackPollResult(
          samplesWritten = samplesWritten.coerceAtLeast(0),
          streamId = 0,
          playedMs = 0,
          state = if (samplesWritten > 0) VoicePlaybackPollState.AUDIO else VoicePlaybackPollState.SILENCE,
        )
      }
      val json = runCatching { JSONObject(metaJson) }.getOrNull()
      val streamId = json?.optInt("streamId", 0) ?: 0
      val playedMs = json?.optInt("playedMs", 0) ?: 0
      val stateCode = json?.optInt("state", 0) ?: 0
      return VoicePlaybackPollResult(
        samplesWritten = samplesWritten.coerceAtLeast(0),
        streamId = streamId,
        playedMs = playedMs.coerceAtLeast(0),
        state = VoicePlaybackPollState.fromWire(stateCode),
      )
    }
  }
}

/**
 * Parsed snapshot from `xopc_voice_get_stats_json`.
 */
data class XopcVoiceMediaStats(
  val datagram: Boolean,
  val pathKind: XopcLinkPathKind,
  val rttMs: Double,
  val jitterMs: Double,
  val packetLossPct: Double,
  val plcRatePct: Double,
  val targetJitterMs: Int,
  val queuedFrames: Int,
  val underrunCount: Long,
  val fecRecoveredCount: Long,
  val plcFrames: Long,
  val framesPlayed: Long,
  val level: String,
) {
  companion object {
    fun parse(rawJson: String?): XopcVoiceMediaStats? {
      if (rawJson.isNullOrBlank()) return null
      val root = runCatching { JSONObject(rawJson) }.getOrNull() ?: return null
      if (root.has("ok") && !root.optBoolean("ok")) return null
      val stats = root.optJSONObject("stats") ?: return null
      return XopcVoiceMediaStats(
        datagram = root.optBoolean("datagram", false),
        pathKind = XopcLinkPathKind.fromWire(root.optString("pathKind", "")),
        rttMs = stats.optDouble("rttMs", 0.0).takeIf { it.isFinite() } ?: 0.0,
        jitterMs = stats.optDouble("jitterMs", 0.0).takeIf { it.isFinite() } ?: 0.0,
        packetLossPct = stats.optDouble("packetLossPct", 0.0).takeIf { it.isFinite() } ?: 0.0,
        plcRatePct = stats.optDouble("plcRatePct", 0.0).takeIf { it.isFinite() } ?: 0.0,
        targetJitterMs = stats.optInt("targetJitterMs", 40).coerceAtLeast(0),
        queuedFrames = stats.optInt("queuedFrames", 0).coerceAtLeast(0),
        underrunCount = stats.optLong("underrunCount", 0L).coerceAtLeast(0L),
        fecRecoveredCount = stats.optLong("fecRecoveredCount", 0L).coerceAtLeast(0L),
        plcFrames = stats.optLong("plcFrames", 0L).coerceAtLeast(0L),
        framesPlayed = stats.optLong("framesPlayed", 0L).coerceAtLeast(0L),
        level = stats.optString("level", "good").ifBlank { "good" },
      )
    }
  }
}

/**
 * Abstract JNI surface for `xopc_voice_*` so JVM unit tests can exercise [XopcVoiceMediaBridge]
 * without loading native `.so` libraries.
 */
internal interface XopcVoiceNativeBridge {
  fun open(linkHandle: Long, configJson: String, output: Array<String?>): Long
  fun pushCapture(voiceHandle: Long, streamId: Int, pcm: ShortArray, flags: Int, timestampMs: Int): Int
  fun pollPlayback(voiceHandle: Long, outPcm: ShortArray, outMeta: Array<String?>): Int
  fun bargeInFade(voiceHandle: Long, streamId: Int, fadeMs: Int): Int
  fun updateEpoch(voiceHandle: Long, epoch: Int): Int
  fun getStats(voiceHandle: Long): String?
  fun close(voiceHandle: Long)
}

internal object AndroidXopcVoiceNativeBridge : XopcVoiceNativeBridge {
  override fun open(linkHandle: Long, configJson: String, output: Array<String?>): Long =
    AndroidXopcLinkNative.voiceOpen(linkHandle, configJson, output)

  override fun pushCapture(
    voiceHandle: Long,
    streamId: Int,
    pcm: ShortArray,
    flags: Int,
    timestampMs: Int,
  ): Int = AndroidXopcLinkNative.voicePushCapture(voiceHandle, streamId, pcm, flags, timestampMs)

  override fun pollPlayback(
    voiceHandle: Long,
    outPcm: ShortArray,
    outMeta: Array<String?>,
  ): Int = AndroidXopcLinkNative.voicePollPlayback(voiceHandle, outPcm, outMeta)

  override fun bargeInFade(voiceHandle: Long, streamId: Int, fadeMs: Int): Int =
    AndroidXopcLinkNative.voiceBargeInFade(voiceHandle, streamId, fadeMs)

  override fun updateEpoch(voiceHandle: Long, epoch: Int): Int =
    AndroidXopcLinkNative.voiceUpdateEpoch(voiceHandle, epoch)

  override fun getStats(voiceHandle: Long): String? =
    AndroidXopcLinkNative.voiceGetStats(voiceHandle)

  override fun close(voiceHandle: Long) =
    AndroidXopcLinkNative.voiceClose(voiceHandle)
}

/**
 * Safe Kotlin wrapper around the Rust `xopc_voice_*` JNI voice media pipeline
 * (`native/xopc-link/crates/xopc-link-mobile-ffi/src/android.rs`).
 *
 * Thread-safe and idempotent on [close]. Supports both [ShortArray] and little-endian PCM16
 * [ByteBuffer] audio I/O for low-allocation capture and playback loops.
 */
internal class XopcVoiceMediaBridge private constructor(
  private val handle: Long,
  val datagram: Boolean,
  val sessionTag: Long,
  private val nativeBridge: XopcVoiceNativeBridge,
) : AutoCloseable {
  private val lock = ReentrantReadWriteLock()
  @Volatile private var closed = false
  private val captureScratchLock = Any()
  private var captureScratch = ShortArray(0)
  private val playbackScratchLock = Any()
  private var playbackScratch = ShortArray(0)
  private val playbackMetaScratch = arrayOfNulls<String>(1)

  val isClosed: Boolean get() = closed

  /**
   * Pushes one 20 ms PCM16 frame into the Rust Opus + QUIC Datagram uplink pipeline.
   * Returns `0` (sent), `1` (DTX suppressed), or `< 0` on error / closed handle.
   */
  fun pushCapture(
    streamId: Int,
    pcm: ShortArray,
    flags: Int = 0,
    timestampMs: Int = 0,
  ): Int {
    if (pcm.isEmpty()) return -1
    return lock.read {
      if (closed) return@read -1
      runCatching {
        nativeBridge.pushCapture(handle, streamId.coerceAtLeast(1), pcm, flags, timestampMs.coerceAtLeast(0))
      }.getOrDefault(-1)
    }
  }

  /**
   * Reads little-endian PCM16 samples from [pcmBytes] (without mutating its position/limit) and
   * pushes them to the Rust uplink pipeline.
   */
  fun pushCapture(
    streamId: Int,
    pcmBytes: ByteBuffer,
    flags: Int = 0,
    timestampMs: Int = 0,
  ): Int {
    val sampleCount = pcmBytes.remaining() / 2
    if (sampleCount <= 0) return -1
    val view = pcmBytes.slice().order(ByteOrder.LITTLE_ENDIAN)
    return synchronized(captureScratchLock) {
      if (captureScratch.size != sampleCount) {
        captureScratch = ShortArray(sampleCount)
      }
      view.asShortBuffer().get(captureScratch, 0, sampleCount)
      pushCapture(streamId, captureScratch, flags, timestampMs)
    }
  }

  /**
   * Polls one 20 ms decoded PCM16 playback frame from the Rust adaptive jitter buffer.
   * Returns `null` when closed or on native error.
   */
  fun pollPlayback(outPcm: ShortArray): VoicePlaybackPollResult? {
    if (outPcm.isEmpty()) return null
    return lock.read {
      if (closed) return@read null
      synchronized(playbackScratchLock) {
        playbackMetaScratch[0] = null
        val written = runCatching {
          nativeBridge.pollPlayback(handle, outPcm, playbackMetaScratch)
        }.getOrDefault(-1)
        if (written < 0) return@synchronized null
        VoicePlaybackPollResult.parse(written, playbackMetaScratch[0])
      }
    }
  }

  /**
   * Polls one 20 ms decoded PCM16 playback frame and writes little-endian PCM16 bytes into
   * [outBuffer], advancing its position by `samplesWritten * 2`.
   */
  fun pollPlayback(
    outBuffer: ByteBuffer,
    expectedSamples: Int = outBuffer.remaining() / 2,
  ): VoicePlaybackPollResult? {
    val capacitySamples = minOf(expectedSamples, outBuffer.remaining() / 2)
    if (capacitySamples <= 0) return null
    return lock.read {
      if (closed) return@read null
      synchronized(playbackScratchLock) {
        if (playbackScratch.size != capacitySamples) {
          playbackScratch = ShortArray(capacitySamples)
        }
        playbackMetaScratch[0] = null
        val written = runCatching {
          nativeBridge.pollPlayback(handle, playbackScratch, playbackMetaScratch)
        }.getOrDefault(-1)
        if (written < 0) return@synchronized null
        val clamped = written.coerceAtMost(capacitySamples)
        val previousOrder = outBuffer.order()
        outBuffer.order(ByteOrder.LITTLE_ENDIAN)
        for (i in 0 until clamped) {
          outBuffer.putShort(playbackScratch[i])
        }
        outBuffer.order(previousOrder)
        VoicePlaybackPollResult.parse(clamped, playbackMetaScratch[0])
      }
    }
  }

  /**
   * Immediately triggers a pop-free cosine fade-out (default 15 ms) in the Rust jitter buffer
   * and returns the exact played duration in milliseconds for [streamId].
   */
  fun bargeInFade(streamId: Int = 0, fadeMs: Int = DEFAULT_VOICE_BARGE_IN_FADE_MS): Int = lock.read {
    if (closed) return@read 0
    runCatching {
      nativeBridge.bargeInFade(handle, streamId.coerceAtLeast(0), fadeMs.coerceIn(0, 100))
    }.getOrDefault(0).coerceAtLeast(0)
  }

  /**
   * Updates `connectionEpoch` in-place on `session.resume` without tearing down the audio pipeline.
   */
  fun updateEpoch(newConnectionEpoch: Int): Boolean = lock.read {
    if (closed) return@read false
    runCatching {
      nativeBridge.updateEpoch(handle, newConnectionEpoch.coerceIn(1, 0xffff)) == 0
    }.getOrDefault(false)
  }

  /**
   * Queries live voice media quality telemetry (RTT, jitter, loss, PLC rate, underruns, path kind).
   */
  fun getStats(): XopcVoiceMediaStats? = lock.read {
    if (closed) return@read null
    val raw = runCatching { nativeBridge.getStats(handle) }.getOrNull()
    XopcVoiceMediaStats.parse(raw)
  }

  override fun close() {
    lock.write {
      if (closed) return
      closed = true
      runCatching { nativeBridge.close(handle) }
    }
  }

  companion object {
    /**
     * Opens a Voice Protocol v4 QUIC-Opus media session on an existing [linkHandle].
     * Throws [IllegalStateException] when the native library is unavailable or open fails.
     */
    fun open(
      linkHandle: Long,
      config: XopcVoiceOpenConfig,
      nativeBridge: XopcVoiceNativeBridge = AndroidXopcVoiceNativeBridge,
    ): XopcVoiceMediaBridge {
      require(linkHandle > 0L) { "INVALID_XOPC_LINK_HANDLE" }
      val output = arrayOfNulls<String>(1)
      val voiceHandle = nativeBridge.open(linkHandle, config.toJson().toString(), output)
      val envelope = output[0]?.let { raw -> runCatching { JSONObject(raw) }.getOrNull() }
      if (voiceHandle <= 0L || envelope?.optBoolean("ok", false) != true) {
        if (voiceHandle > 0L) {
          runCatching { nativeBridge.close(voiceHandle) }
        }
        val detail = envelope?.optString("error")?.takeIf { it.isNotBlank() } ?: "XOPC_VOICE_OPEN_FAILED"
        throw IllegalStateException(detail)
      }
      return XopcVoiceMediaBridge(
        handle = voiceHandle,
        datagram = envelope.optBoolean("datagram", false),
        sessionTag = envelope.optLong("sessionTag", 0L),
        nativeBridge = nativeBridge,
      )
    }
  }
}

/**
 * Raised-cosine fade-out gain in `[0f, 1f]` for sample index [sampleIndex] out of [totalFadeSamples].
 * Matches the C1-continuous Hann half-window in `xopc-voice-media::AdaptiveJitterBuffer::poll_playback`.
 */
internal fun cosineFadeOutGain(sampleIndex: Int, totalFadeSamples: Int): Float {
  if (totalFadeSamples <= 0 || sampleIndex >= totalFadeSamples) return 0f
  if (sampleIndex <= 0) return 1f
  val progress = sampleIndex.toDouble() / totalFadeSamples.toDouble()
  return (0.5 * (1.0 + cos(PI * progress))).toFloat().coerceIn(0f, 1f)
}

/**
 * Applies a pop-free cosine fade-out (default 15 ms) in-place on mono PCM16 [samples] and zeroes
 * any remaining tail after the fade window. Returns the number of samples faded.
 */
internal fun applyCosineFadeOutPcm16(
  samples: ShortArray,
  sampleRate: Int = 24_000,
  fadeMs: Int = DEFAULT_VOICE_BARGE_IN_FADE_MS,
): Int {
  if (samples.isEmpty()) return 0
  val fadeSamples = ((sampleRate.coerceAtLeast(1).toLong() * fadeMs.coerceIn(0, 100)) / 1_000L)
    .toInt()
    .coerceAtMost(samples.size)
  if (fadeSamples <= 0) {
    samples.fill(0)
    return 0
  }
  for (i in 0 until fadeSamples) {
    val gain = cosineFadeOutGain(i, fadeSamples)
    val scaled = (samples[i].toFloat() * gain).roundToInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt())
    samples[i] = scaled.toShort()
  }
  for (i in fadeSamples until samples.size) {
    samples[i] = 0
  }
  return fadeSamples
}

/**
 * Applies a pop-free cosine fade-out (default 15 ms = 360 samples = 720 bytes @ 24 kHz) to
 * little-endian mono PCM16 [bytes], returning a newly allocated faded copy without mutating input.
 */
internal fun applyCosineFadeOutPcm16Le(
  bytes: ByteArray,
  sampleRate: Int = 24_000,
  fadeMs: Int = DEFAULT_VOICE_BARGE_IN_FADE_MS,
): ByteArray {
  val sampleCount = bytes.size / 2
  if (sampleCount <= 0) return ByteArray(0)
  val samples = ShortArray(sampleCount)
  ByteBuffer.wrap(bytes, 0, sampleCount * 2)
    .order(ByteOrder.LITTLE_ENDIAN)
    .asShortBuffer()
    .get(samples)
  applyCosineFadeOutPcm16(samples, sampleRate, fadeMs)
  val out = ByteArray(sampleCount * 2)
  ByteBuffer.wrap(out)
    .order(ByteOrder.LITTLE_ENDIAN)
    .asShortBuffer()
    .put(samples)
  return out
}
