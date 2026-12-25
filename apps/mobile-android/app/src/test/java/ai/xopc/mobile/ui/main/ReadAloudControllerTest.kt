package ai.xopc.mobile.ui.main

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ReadAloudControllerTest {

  private class FakeAudioSink : ReadAloudAudioSink {
    data class PlayCall(
      val bytes: ByteArray,
      val position: ReadAloudPosition,
      val completion: CompletableDeferred<Unit>,
      val onPhaseChanged: (String) -> Unit,
    )

    val calls = mutableListOf<PlayCall>()
    var activeCall: PlayCall? = null
    var positionMs: Int = 0
    var paused: Boolean = false
    var releaseCount: Int = 0

    override suspend fun play(
      bytes: ByteArray,
      position: ReadAloudPosition,
      onPhaseChanged: (String) -> Unit,
      onFocusLoss: () -> Unit,
      onTransientPause: () -> Unit,
    ) {
      val deferred = CompletableDeferred<Unit>()
      val call = PlayCall(bytes, position, deferred, onPhaseChanged)
      calls.add(call)
      activeCall = call
      paused = !position.autoplay
      positionMs = position.offset
      onPhaseChanged(if (position.autoplay) "playing" else "paused")
      try {
        deferred.await()
      } finally {
        if (activeCall === call) activeCall = null
      }
    }

    fun completeActive() {
      val call = activeCall ?: error("No active playback to complete")
      call.completion.complete(Unit)
    }

    override fun currentPositionMs(): Int? = activeCall?.let { positionMs }

    override fun togglePause(): String? {
      if (activeCall == null) return null
      paused = !paused
      return if (paused) "paused" else "playing"
    }

    override fun releaseOutput() {
      releaseCount++
      activeCall?.completion?.cancel()
      activeCall = null
    }
  }

  @Test
  fun readsOnlyNewRepliesInOrderAndStopsQueueWhenTurnedOff() = runTest {
    val dispatcher = UnconfinedTestDispatcher(testScheduler)
    val sink = FakeAudioSink()
    val requests = mutableListOf<String>()
    val controller = ReadAloudController(
      scope = CoroutineScope(backgroundScope.coroutineContext + dispatcher),
      fetch = { text, _ ->
        requests.add(text)
        byteArrayOf(1, 2, 3, 4)
      },
      sink = sink,
      onBeforePlayback = {},
      ioDispatcher = dispatcher,
    )
    val chat = ChatSpeechScope("gw", "chat", "transcript")
    val old = ChatSpeechReply("old", "Old reply")
    val first = ChatSpeechReply("one", "First new reply")
    val second = ChatSpeechReply("two", "Second new reply")
    val third = ChatSpeechReply("three", "Third new reply")

    controller.showConversation(chat, listOf(old), "en-US")
    controller.toggleContinuous(chat)
    assertTrue(controller.state.continuousEnabled)
    assertEquals("idle", controller.state.phase)

    val replies = listOf(old, first, second, third)
    controller.showConversation(chat, replies, "en-US")
    controller.showConversation(chat, replies, "en-US")
    assertEquals(1, sink.calls.size)
    assertEquals(first.id, controller.state.sourceId)
    assertEquals("playing", controller.state.phase)

    sink.completeActive()
    assertEquals(2, sink.calls.size)
    assertEquals(second.id, controller.state.sourceId)

    controller.toggleContinuous(chat)
    assertFalse(controller.state.continuousEnabled)
    assertEquals("idle", controller.state.phase)

    controller.showConversation(chat, replies + ChatSpeechReply("four", "Fourth"), "en-US")
    assertEquals(listOf(first.text, second.text), requests)
  }

  @Test
  fun keepsManualReadToSelectedMessageWhileContinuousIsOff() = runTest {
    val dispatcher = UnconfinedTestDispatcher(testScheduler)
    val sink = FakeAudioSink()
    val requests = mutableListOf<String>()
    val controller = ReadAloudController(
      scope = CoroutineScope(backgroundScope.coroutineContext + dispatcher),
      fetch = { text, _ ->
        requests.add(text)
        byteArrayOf(1, 2, 3, 4)
      },
      sink = sink,
      onBeforePlayback = {},
      ioDispatcher = dispatcher,
    )
    val chat = ChatSpeechScope("gw", "chat", "transcript")
    val first = ChatSpeechReply("one", "First")
    val second = ChatSpeechReply("two", "Second")

    controller.showConversation(chat, listOf(first), "en-US")
    controller.readFrom(chat, first)
    controller.showConversation(chat, listOf(first, second), "en-US")
    sink.completeActive()

    assertEquals("idle", controller.state.phase)
    assertFalse(controller.state.continuousEnabled)
    assertEquals(listOf(first.text), requests)
  }

  @Test
  fun ignoresHistoryPagedAboveBaselineEvenWhenInitialPageHasNoSpeakableReplies() = runTest {
    val dispatcher = UnconfinedTestDispatcher(testScheduler)
    val sink = FakeAudioSink()
    val controller = ReadAloudController(
      scope = CoroutineScope(backgroundScope.coroutineContext + dispatcher),
      fetch = { _, _ -> byteArrayOf(1, 2, 3, 4) },
      sink = sink,
      onBeforePlayback = {},
      ioDispatcher = dispatcher,
    )
    val chat = ChatSpeechScope("gw", "chat", "transcript")
    val old = ChatSpeechReply("old", "Old reply")
    val fresh = ChatSpeechReply("new", "New reply")

    controller.showConversation(chat, emptyList(), "en-US", playbackAllowed = true, rowIds = listOf("user"))
    controller.toggleContinuous(chat)
    controller.showConversation(chat, listOf(old), "en-US", playbackAllowed = true, rowIds = listOf("old", "user"))
    assertEquals("idle", controller.state.phase)

    controller.showConversation(chat, listOf(old, fresh), "en-US", playbackAllowed = true, rowIds = listOf("old", "user", "new"))
    assertEquals(fresh.id, controller.state.sourceId)
    assertEquals("playing", controller.state.phase)
  }

  @Test
  fun carriesSwitchFromDraftIntoTranscriptAndWaitsForCompetingAudio() = runTest {
    val dispatcher = UnconfinedTestDispatcher(testScheduler)
    val sink = FakeAudioSink()
    val controller = ReadAloudController(
      scope = CoroutineScope(backgroundScope.coroutineContext + dispatcher),
      fetch = { _, _ -> byteArrayOf(1, 2, 3, 4) },
      sink = sink,
      onBeforePlayback = {},
      ioDispatcher = dispatcher,
    )
    val draft = ChatSpeechScope("gw", "draft", null)
    val materialized = ChatSpeechScope("gw", "draft", "transcript")
    val first = ChatSpeechReply("one", "First")

    controller.showConversation(draft, emptyList(), "en-US")
    controller.toggleContinuous(draft)
    assertTrue(controller.state.continuousEnabled)

    controller.showConversation(materialized, listOf(first), "en-US", playbackAllowed = false)
    assertTrue(controller.state.continuousEnabled)
    assertEquals("idle", controller.state.phase)

    controller.showConversation(materialized, listOf(first), "en-US", playbackAllowed = true)
    assertEquals(first.id, controller.state.sourceId)
    assertEquals("playing", controller.state.phase)
  }

  @Test
  fun suspendsOnConversationSwitchAndResumesSavedOffsetBeforeLaterReplies() = runTest {
    val dispatcher = UnconfinedTestDispatcher(testScheduler)
    val sink = FakeAudioSink()
    val controller = ReadAloudController(
      scope = CoroutineScope(backgroundScope.coroutineContext + dispatcher),
      fetch = { _, _ -> byteArrayOf(1, 2, 3, 4) },
      sink = sink,
      onBeforePlayback = {},
      ioDispatcher = dispatcher,
    )
    val original = ChatSpeechScope("gw", "original", "a")
    val other = ChatSpeechScope("gw", "other", "b")
    val first = ChatSpeechReply("one", "First")
    val second = ChatSpeechReply("two", "Second")
    val third = ChatSpeechReply("three", "Third")

    controller.showConversation(original, listOf(first), "en-US")
    controller.toggleContinuous(original)
    controller.readFrom(original, first)
    controller.showConversation(original, listOf(first, second), "en-US")
    sink.positionMs = 450

    controller.showConversation(other, emptyList(), "en-US")
    assertFalse(controller.state.continuousEnabled)
    assertEquals("idle", controller.state.phase)

    controller.showConversation(original, listOf(first, second, third), "en-US")
    assertTrue(controller.state.continuousEnabled)
    assertEquals(first.id, controller.state.sourceId)
    assertEquals(450, sink.calls.last().position.offset)

    for (expected in listOf(second, third)) {
      sink.completeActive()
      assertEquals(expected.id, controller.state.sourceId)
    }
    sink.completeActive()
    assertEquals("idle", controller.state.phase)
    assertTrue(controller.state.continuousEnabled)
  }

  @Test
  fun stopClearsCurrentPlaybackWithoutTurningOffContinuousMode() = runTest {
    val dispatcher = UnconfinedTestDispatcher(testScheduler)
    val sink = FakeAudioSink()
    val controller = ReadAloudController(
      scope = CoroutineScope(backgroundScope.coroutineContext + dispatcher),
      fetch = { _, _ -> byteArrayOf(1, 2, 3, 4) },
      sink = sink,
      onBeforePlayback = {},
      ioDispatcher = dispatcher,
    )
    val chat = ChatSpeechScope("gw", "chat", "t1")
    val first = ChatSpeechReply("one", "First")
    val second = ChatSpeechReply("two", "Second")

    controller.showConversation(chat, emptyList(), "en-US")
    controller.toggleContinuous(chat)
    controller.showConversation(chat, listOf(first, second), "en-US")
    assertEquals("playing", controller.state.phase)

    controller.stop()
    assertEquals("idle", controller.state.phase)
    assertTrue(controller.state.continuousEnabled)

    val third = ChatSpeechReply("three", "Third")
    controller.showConversation(chat, listOf(first, second, third), "en-US")
    assertEquals(third.id, controller.state.sourceId)
    assertEquals("playing", controller.state.phase)
  }
}
