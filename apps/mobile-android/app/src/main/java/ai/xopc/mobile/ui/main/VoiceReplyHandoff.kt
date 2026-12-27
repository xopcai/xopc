package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.GatewayHttpException
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout

internal suspend fun awaitVoiceReady(ready: Deferred<Unit>, timeoutMs: Long = 30_000) {
  try { withTimeout(timeoutMs) { ready.await() } }
  catch (failure: TimeoutCancellationException) { throw IllegalStateException("CONNECT_TIMEOUT", failure) }
}

internal enum class VoiceReplyDisposition { START, DEFER, REJECT }

internal fun voiceReconnectDelay(reason: String, attempt: Int): Long? {
  if (reason !in setOf("NETWORK", "CONNECT_TIMEOUT", "route_lost", "CAPTURE_FAILED", "PLAYBACK_FAILED",
      "PLAYBACK_STALLED", "CAPTURE_INTERRUPTED", "INPUT_DROPPED", "OMNI_CONNECTION_CLOSED",
      "OMNI_CONNECTION_FAILED") || attempt !in 0..4) return null
  return longArrayOf(500, 1000, 2000, 4000, 8000)[attempt]
}

internal val ACTIVE_VOICE_PHASES = setOf("connecting", "connected", "recovering")

internal fun isActiveVoicePhase(phase: String): Boolean = phase in ACTIVE_VOICE_PHASES

/**
 * Validates incoming server control event sequence continuity for Voice Protocol v4.
 *
 * During a `session.resume` handshake (before `session.resumed` completes and `socketReady`
 * becomes `true`), replayed events may jump past non-replayable frames (such as `session.pong`)
 * or ring-buffer evictions (>128 events), so any strictly increasing `incomingSeq > lastServerSeq`
 * is accepted. Once `session.resumed` arrives (and during normal live calls), strict `+1`
 * continuity is enforced.
 */
internal fun isValidVoiceEventSequence(
  incomingSeq: Int,
  lastServerSeq: Int,
  eventType: String,
  resumingHandshake: Boolean,
): Boolean {
  if (incomingSeq <= lastServerSeq) return false
  if (resumingHandshake || eventType == "session.resumed") return true
  return incomingSeq == lastServerSeq + 1
}

internal const val VOICE_PLAYBACK_PRE_ROLL_BYTES = 2_400 // ~50 ms at 24 kHz 16-bit mono
internal const val VOICE_PLAYBACK_PRE_ROLL_MAX_WAIT_MS = 50L
internal const val VOICE_PLAYBACK_POLL_INTERVAL_MS = 40L
internal const val VOICE_PLAYBACK_ACK_INTERVAL_MS = 250L

internal sealed interface VoicePlaybackCommand {
  data class Audio(val responseId: String, val epoch: Int, val bytes: ByteArray) : VoicePlaybackCommand
  data class End(val responseId: String, val epoch: Int) : VoicePlaybackCommand
  data class Flush(val epoch: Int, val fadeOutMs: Int = 0) : VoicePlaybackCommand
}

internal fun classifyVoiceStartError(failure: Throwable, fresh: Boolean): String = when {
  failure is java.io.IOException -> "NETWORK"
  failure is GatewayHttpException -> {
    val code = failure.code?.trim()?.takeIf { it.isNotEmpty() }
    if (!fresh && failure.status == 409 && (code == null || code == "SESSION_CONFLICT")) "NETWORK"
    else if (failure.status in setOf(502, 504) && code == null) "NETWORK"
    else code ?: when (failure.status) {
      409 -> "SESSION_CONFLICT"
      503 -> "PROVIDER_UNAVAILABLE"
      else -> "VOICE_UNAVAILABLE"
    }
  }
  else -> failure.message?.trim()?.takeIf { it.isNotEmpty() } ?: "VOICE_UNAVAILABLE"
}

internal fun unsignedFrameDelta(headPosition: Long, startFrame: Long): Long =
  ((headPosition and 0xffffffffL) - (startFrame and 0xffffffffL)) and 0xffffffffL

internal fun computePlayedFrames(
  headPosition: Long,
  startFrame: Long,
  maxFrames: Long,
  sampleRate: Int = 24_000,
): Long {
  if (maxFrames <= 0L || sampleRate <= 0) return 0L
  val deltaFrames = unsignedFrameDelta(headPosition, startFrame)
  // Guard against AudioTrack returning a stale/wrapped head position transiently after flush.
  return if (deltaFrames > maxFrames + sampleRate) 0L else deltaFrames.coerceAtMost(maxFrames)
}

internal fun isPlaybackDrained(
  headPosition: Long,
  startFrame: Long,
  totalFrames: Long,
  sampleRate: Int = 24_000,
): Boolean {
  if (totalFrames <= 0L) return true
  return computePlayedFrames(headPosition, startFrame, totalFrames, sampleRate) >= totalFrames
}

internal fun computePlayedDurationMs(
  headPosition: Long,
  startFrame: Long,
  maxFrames: Long,
  sampleRate: Int = 24_000,
): Long {
  if (maxFrames <= 0L || sampleRate <= 0) return 0L
  val clampedFrames = computePlayedFrames(headPosition, startFrame, maxFrames, sampleRate)
  return (clampedFrames * 1_000L) / sampleRate
}

/** Single-owner playback pre-roll and ACK tracker used exclusively by playbackJob. */
internal class VoicePlaybackTracker(
  private val preRollBytesThreshold: Int = VOICE_PLAYBACK_PRE_ROLL_BYTES,
  private val preRollMaxWaitMs: Long = VOICE_PLAYBACK_PRE_ROLL_MAX_WAIT_MS,
  private val ackIntervalMs: Long = VOICE_PLAYBACK_ACK_INTERVAL_MS,
  private val sampleRate: Int = 24_000,
) {
  var responseId: String = ""
    private set
  var epoch: Int = 0
    private set
  var bufferedBytes: Long = 0L
    private set
  var responseStartFrame: Long = 0L
    private set
  var responseStartFrameCaptured: Boolean = false
    private set
  var preRollFlushed: Boolean = false
    private set
  private val preRollBuffer = ArrayList<ByteArray>()
  private var preRollBytes: Int = 0
  private var preRollStartedAtMs: Long = 0L
  private var lastAckResponseId: String = ""
  private var lastAckAtMs: Long = 0L
  private var lastAckedMs: Long = -1L

  val isActive: Boolean get() = responseId.isNotEmpty()
  val hasPendingPreRoll: Boolean get() = !preRollFlushed && preRollBuffer.isNotEmpty()
  val totalWrittenFrames: Long get() = bufferedBytes / 2L

  fun reset() {
    responseId = ""
    epoch = 0
    bufferedBytes = 0L
    responseStartFrame = 0L
    responseStartFrameCaptured = false
    preRollFlushed = false
    preRollBuffer.clear()
    preRollBytes = 0
    preRollStartedAtMs = 0L
    lastAckResponseId = ""
    lastAckAtMs = 0L
    lastAckedMs = -1L
  }

  fun beginIfNeeded(id: String, frameEpoch: Int, nowMs: Long) {
    if (id == responseId && frameEpoch == epoch) return
    reset()
    responseId = id
    epoch = frameEpoch
    preRollStartedAtMs = nowMs
    lastAckResponseId = id
    lastAckAtMs = nowMs
    lastAckedMs = -1L
  }

  fun bufferPreRoll(chunk: ByteArray, nowMs: Long): Boolean {
    if (preRollBuffer.isEmpty()) preRollStartedAtMs = nowMs
    preRollBuffer.add(chunk)
    preRollBytes += chunk.size
    return shouldFlushPreRoll(nowMs)
  }

  fun shouldFlushPreRoll(nowMs: Long): Boolean {
    if (preRollFlushed || preRollBuffer.isEmpty()) return false
    return preRollBytes >= preRollBytesThreshold || (nowMs - preRollStartedAtMs) >= preRollMaxWaitMs
  }

  fun takePreRollChunks(): List<ByteArray> {
    preRollFlushed = true
    val chunks = ArrayList(preRollBuffer)
    preRollBuffer.clear()
    preRollBytes = 0
    return chunks
  }

  fun captureStartFrameIfNeeded(headPosition: Long) {
    if (!responseStartFrameCaptured) {
      responseStartFrame = headPosition and 0xffffffffL
      responseStartFrameCaptured = true
    }
  }

  /** Records written PCM bytes and returns true iff this is the first non-zero write for the response. */
  fun recordWrittenBytes(written: Int): Boolean {
    bufferedBytes += written
    return bufferedBytes == written.toLong()
  }

  fun isDrained(headPosition: Long): Boolean =
    isPlaybackDrained(headPosition, responseStartFrame, totalWrittenFrames, sampleRate)

  /** Returns playedDurationMs to emit via response.audio.played, or null when no ACK should be sent. */
  fun nextPlayedAckMs(id: String, headPosition: Long, nowMs: Long, force: Boolean): Long? {
    if (id.isEmpty() || id != responseId) return null
    if (id != lastAckResponseId) {
      lastAckResponseId = id
      lastAckAtMs = nowMs
      lastAckedMs = -1L
    }
    if (!force && nowMs - lastAckAtMs < ackIntervalMs) return null
    val playedMs = computePlayedDurationMs(headPosition, responseStartFrame, totalWrittenFrames, sampleRate)
    if (playedMs > lastAckedMs && (playedMs > 0L || force)) {
      lastAckAtMs = nowMs
      lastAckedMs = playedMs
      return playedMs
    }
    return null
  }
}

internal fun formatVoiceCallDuration(durationMs: Long): String {
  val totalSeconds = (durationMs / 1_000L).coerceAtLeast(0L)
  val hours = totalSeconds / 3_600L
  val minutes = (totalSeconds % 3_600L) / 60L
  val seconds = totalSeconds % 60L
  return if (hours > 0L) "%d:%02d:%02d".format(hours, minutes, seconds)
  else "%02d:%02d".format(minutes, seconds)
}

internal fun voiceReplyDisposition(activeId: String, activeDone: Boolean,
  incomingId: String, pendingId: String = ""): VoiceReplyDisposition = when {
  pendingId.isNotEmpty() && incomingId != pendingId -> VoiceReplyDisposition.REJECT
  incomingId.isEmpty() || activeId.isEmpty() || incomingId == activeId -> VoiceReplyDisposition.START
  activeDone -> VoiceReplyDisposition.DEFER
  else -> VoiceReplyDisposition.REJECT
}

/** Keeps a later reply in wire order while the current response drains from the speaker. */
internal class VoiceDeferredReplies<T> {
  var responseId: String = ""
    private set
  private val entries = ArrayDeque<T>()
  private var bytes = 0

  fun begin(responseId: String) { this.responseId = responseId }

  fun add(item: T, size: Int) {
    require(size >= 0 && entries.size < 1024 && bytes + size <= 256_000) {
      "AUDIO_QUEUE_FULL"
    }
    entries.addLast(item)
    bytes += size
  }

  fun take(): List<T> {
    val result = entries.toList()
    reset()
    return result
  }

  fun reset() {
    responseId = ""
    entries.clear()
    bytes = 0
  }
}
