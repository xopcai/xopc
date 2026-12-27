package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.GatewayHttpException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceReplyHandoffTest {
  @Test fun setupTimeoutIsRetryableWhileCallerCancellationRemainsCancellation() = runBlocking {
    val timeout = runCatching { awaitVoiceReady(CompletableDeferred(), timeoutMs = 1) }.exceptionOrNull()
    assertEquals("CONNECT_TIMEOUT", timeout?.message)
    assertEquals(false, timeout is CancellationException)
    val cancelled = CompletableDeferred<Unit>()
    cancelled.cancel(CancellationException("caller stopped"))
    val cancellation = runCatching { awaitVoiceReady(cancelled) }.exceptionOrNull()
    assertEquals(true, cancellation is CancellationException)
    awaitVoiceReady(CompletableDeferred(Unit))
  }

  @Test fun nextReplyWaitsForAudibleTailAndReplaysInWireOrder() {
    assertEquals(VoiceReplyDisposition.START, voiceReplyDisposition("", false, "reply-1"))
    assertEquals(VoiceReplyDisposition.REJECT, voiceReplyDisposition("reply-1", false, "reply-2"))
    assertEquals(VoiceReplyDisposition.DEFER, voiceReplyDisposition("reply-1", true, "reply-2"))
    assertEquals(VoiceReplyDisposition.REJECT,
      voiceReplyDisposition("reply-1", true, "reply-3", "reply-2"))

    val pending = VoiceDeferredReplies<String>()
    pending.begin("reply-2")
    pending.add("created", 14)
    pending.add("text", 8)
    pending.add("audio", 960)
    pending.add("done", 10)
    assertEquals("reply-2", pending.responseId)
    assertEquals(listOf("created", "text", "audio", "done"), pending.take())
    assertEquals("", pending.responseId)
    assertEquals(VoiceReplyDisposition.START, voiceReplyDisposition("", false, "reply-2"))
    assertEquals(VoiceReplyDisposition.DEFER, voiceReplyDisposition("reply-2", true, "reply-3"))
  }

  @Test fun deferredAudioIsBoundedAndReleaseDiscardsStaleReply() {
    val pending = VoiceDeferredReplies<String>()
    pending.begin("old-reply")
    pending.add("created", 10)
    assertThrows(IllegalArgumentException::class.java) {
      pending.add("oversized-audio", 256_000)
    }
    pending.reset()
    assertEquals(emptyList<String>(), pending.take())
    assertEquals("", pending.responseId)
  }

  @Test fun transientVoiceFailuresHaveBoundedBackoff() {
    assertEquals(listOf(500L, 1000L, 2000L, 4000L, 8000L),
      (0..4).map { voiceReconnectDelay("NETWORK", it) })
    assertEquals(500L, voiceReconnectDelay("CONNECT_TIMEOUT", 0))
    assertEquals(500L, voiceReconnectDelay("INPUT_DROPPED", 0))
    assertEquals(8000L, voiceReconnectDelay("INPUT_DROPPED", 4))
    assertEquals(null, voiceReconnectDelay("INPUT_DROPPED", 5))
    assertEquals(null, voiceReconnectDelay("CONNECT_TIMEOUT", 5))
    assertEquals(null, voiceReconnectDelay("NETWORK", 5))
    assertEquals(null, voiceReconnectDelay("TIME_LIMIT", 0))
    assertEquals(null, voiceReconnectDelay("PROTOCOL_ERROR", 0))
  }

  @Test fun classifiesStructuredGatewayVoiceStartErrors() {
    assertEquals("VOICE_DISABLED",
      classifyVoiceStartError(GatewayHttpException(503, "VOICE_DISABLED", "Disabled"), fresh = true))
    assertEquals("PROVIDER_UNAVAILABLE",
      classifyVoiceStartError(GatewayHttpException(503, "PROVIDER_UNAVAILABLE", "No provider"), fresh = true))
    assertEquals("SESSION_PREPARING",
      classifyVoiceStartError(GatewayHttpException(503, "SESSION_PREPARING", "Preparing"), fresh = true))
    assertEquals("SESSION_CONFLICT",
      classifyVoiceStartError(GatewayHttpException(409, "SESSION_CONFLICT", "Active call"), fresh = true))
    assertEquals("SESSION_CONFLICT",
      classifyVoiceStartError(GatewayHttpException(409, null, "Active call"), fresh = true))
    assertEquals("NETWORK",
      classifyVoiceStartError(GatewayHttpException(409, "SESSION_CONFLICT", "Stale"), fresh = false))
    assertEquals("NETWORK",
      classifyVoiceStartError(GatewayHttpException(409, null, "Stale"), fresh = false))
    assertEquals("NETWORK",
      classifyVoiceStartError(GatewayHttpException(409, "  ", "Stale"), fresh = false))
    assertEquals("NETWORK",
      classifyVoiceStartError(GatewayHttpException(502, null, "Bad gateway"), fresh = true))
    assertEquals("NETWORK",
      classifyVoiceStartError(GatewayHttpException(504, null, "Gateway timeout"), fresh = false))
    assertEquals("VOICE_DISABLED",
      classifyVoiceStartError(GatewayHttpException(502, "VOICE_DISABLED", "Disabled"), fresh = true))
    assertEquals("NETWORK",
      classifyVoiceStartError(java.io.IOException("timeout"), fresh = true))
    assertEquals("MICROPHONE_PERMISSION_REQUIRED",
      classifyVoiceStartError(IllegalArgumentException("MICROPHONE_PERMISSION_REQUIRED"), fresh = true))
  }

  @Test fun computesPlayedDurationFromPlaybackHeadAndFormatsCallTimer() {
    // 24,000 frames = 1000 ms at 24 kHz
    assertEquals(500L, computePlayedDurationMs(headPosition = 12_000L, startFrame = 0L, maxFrames = 24_000L))
    assertEquals(1000L, computePlayedDurationMs(headPosition = 30_000L, startFrame = 0L, maxFrames = 24_000L))
    // Handles 32-bit unsigned wraparound cleanly
    val nearWrap = 0xfffffff0L
    assertEquals(100L, computePlayedDurationMs(headPosition = (nearWrap + 2_400L) and 0xffffffffL,
      startFrame = nearWrap, maxFrames = 4_800L))
    assertFalse(isPlaybackDrained(headPosition = (nearWrap + 2_400L) and 0xffffffffL,
      startFrame = nearWrap, totalFrames = 4_800L))
    assertTrue(isPlaybackDrained(headPosition = (nearWrap + 4_800L) and 0xffffffffL,
      startFrame = nearWrap, totalFrames = 4_800L))
    // Rejects transient pre-start backwards head position
    assertEquals(0L, computePlayedDurationMs(headPosition = 0L, startFrame = 48_000L, maxFrames = 2_400L))
    assertFalse(isPlaybackDrained(headPosition = 0L, startFrame = 48_000L, totalFrames = 2_400L))

    assertEquals("00:00", formatVoiceCallDuration(0L))
    assertEquals("00:09", formatVoiceCallDuration(9_500L))
    assertEquals("01:05", formatVoiceCallDuration(65_000L))
    assertEquals("1:02:03", formatVoiceCallDuration(3_723_000L))
  }

  @Test fun shortReplyFlushesPreRollOnTimeoutAndSendsFinalPlayedAckWithoutResponseDone() {
    val tracker = VoicePlaybackTracker()
    tracker.beginIfNeeded("reply-short", frameEpoch = 1, nowMs = 1_000L)
    // Single 20 ms chunk (960 bytes = 480 frames) is below 2,400 byte pre-roll threshold.
    assertFalse(tracker.bufferPreRoll(ByteArray(960), nowMs = 1_000L))
    assertTrue(tracker.hasPendingPreRoll)
    assertFalse(tracker.shouldFlushPreRoll(nowMs = 1_040L))
    // After >= 50 ms without more audio, pre-roll flushes immediately.
    assertTrue(tracker.shouldFlushPreRoll(nowMs = 1_050L))
    val chunks = tracker.takePreRollChunks()
    assertEquals(1, chunks.size)
    assertTrue(tracker.preRollFlushed)

    val startFrame = 0xfffffe80L
    tracker.captureStartFrameIfNeeded(startFrame)
    assertTrue(tracker.recordWrittenBytes(960))
    assertEquals(480L, tracker.totalWrittenFrames)

    // Still playing halfway through (240 frames) within ACK interval: no ACK yet.
    val midHead = (startFrame + 240L) and 0xffffffffL
    assertFalse(tracker.isDrained(midHead))
    assertNull(tracker.nextPlayedAckMs("reply-short", midHead, nowMs = 1_070L, force = false))

    // Once AudioTrack reaches totalWrittenFrames (across 32-bit wrap), forced drain ACK is emitted immediately.
    val endHead = (startFrame + 480L) and 0xffffffffL
    assertTrue(tracker.isDrained(endHead))
    assertEquals(20L, tracker.nextPlayedAckMs("reply-short", endHead, nowMs = 1_090L, force = true))
    // Subsequent poll ticks do not emit duplicate ACKs for the same playedDurationMs.
    assertNull(tracker.nextPlayedAckMs("reply-short", endHead, nowMs = 1_130L, force = true))
  }

  @Test fun longReplyFlushesPreRollAtThresholdAndEmitsPeriodicThenFinalDrainAck() {
    val tracker = VoicePlaybackTracker()
    tracker.beginIfNeeded("reply-long", frameEpoch = 2, nowMs = 0L)
    assertFalse(tracker.bufferPreRoll(ByteArray(960), nowMs = 0L))
    assertFalse(tracker.bufferPreRoll(ByteArray(960), nowMs = 20L))
    // Third 20 ms chunk crosses 2,400 bytes -> flush immediately.
    assertTrue(tracker.bufferPreRoll(ByteArray(960), nowMs = 40L))
    val chunks = tracker.takePreRollChunks()
    assertEquals(3, chunks.size)
    tracker.captureStartFrameIfNeeded(10_000L)
    assertTrue(tracker.recordWrittenBytes(960))
    assertFalse(tracker.recordWrittenBytes(960))
    assertFalse(tracker.recordWrittenBytes(960))
    // Add more audio up to 500 ms (24,000 bytes = 12,000 frames).
    tracker.recordWrittenBytes(21_120)
    assertEquals(12_000L, tracker.totalWrittenFrames)

    // Periodic ACK emitted after >= 250 ms interval.
    assertNull(tracker.nextPlayedAckMs("reply-long", 14_800L, nowMs = 200L, force = false))
    assertEquals(250L, tracker.nextPlayedAckMs("reply-long", 16_000L, nowMs = 260L, force = false))

    // Final drain ACK emitted immediately even if < 250 ms since previous periodic ACK.
    assertTrue(tracker.isDrained(22_000L))
    assertEquals(500L, tracker.nextPlayedAckMs("reply-long", 22_000L, nowMs = 400L, force = true))
    assertNull(tracker.nextPlayedAckMs("reply-long", 22_000L, nowMs = 440L, force = true))

    tracker.reset()
    assertFalse(tracker.isActive)
    assertEquals(0L, tracker.bufferedBytes)
    assertEquals(0L, tracker.responseStartFrame)
  }

  @Test fun activeVoicePhasesAndForegroundTokenIgnoreStaleStops() {
    assertTrue(isActiveVoicePhase("connecting"))
    assertTrue(isActiveVoicePhase("connected"))
    assertTrue(isActiveVoicePhase("recovering"))
    assertFalse(isActiveVoicePhase("idle"))
    assertFalse(isActiveVoicePhase("paused"))

    VoiceCallForegroundController.resetForTest()
    try {
      val token1 = VoiceCallForegroundController.beginPendingTokenForTest()
      assertFalse(VoiceCallForegroundController.running)
      assertTrue(VoiceCallForegroundController.markStarted(token1))
      assertTrue(VoiceCallForegroundController.running)

      // A newer start supersedes token1; delayed onDestroy(token1) must not clear token2's running state.
      val token2 = VoiceCallForegroundController.beginPendingTokenForTest()
      assertFalse(VoiceCallForegroundController.running)
      assertTrue(VoiceCallForegroundController.markStarted(token2))
      assertTrue(VoiceCallForegroundController.running)

      VoiceCallForegroundController.markStopped(token1)
      assertTrue(VoiceCallForegroundController.running)

      // Stale token1 cannot mark started after being superseded.
      assertFalse(VoiceCallForegroundController.markStarted(token1))
      assertTrue(VoiceCallForegroundController.running)

      VoiceCallForegroundController.markStopped(token2)
      assertFalse(VoiceCallForegroundController.running)
    } finally {
      VoiceCallForegroundController.resetForTest()
    }
  }
}
