package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.NOTE_RECORDING_LIVE_WS_PATH
import ai.xopc.mobile.gateway.NOTE_RECORDING_LIVE_WS_PROTOCOL
import ai.xopc.mobile.gateway.NoteDetail
import ai.xopc.mobile.gateway.NoteRecording
import ai.xopc.mobile.gateway.NoteRecordingLive
import ai.xopc.mobile.gateway.NoteRecordingSegment
import ai.xopc.mobile.gateway.NoteRecordingStreamCapabilities
import ai.xopc.mobile.gateway.NoteRecordingStreamTicket
import ai.xopc.mobile.gateway.NoteRecordingsGateway
import ai.xopc.mobile.gateway.noteRecordingWav
import android.Manifest
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class VoiceNoteJourneyTest {
  @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

  @Test fun wavCaptureWriterEnforcesMaxCapAndPatchesHeader() {
    val file = File.createTempFile("wav-cap-", ".wav", rule.activity.cacheDir)
    try {
      val writer = WavCaptureWriter(file, maxPcmBytes = 1280)
      val frame = ByteArray(640) { 23 }
      assertEquals(640, writer.append(frame))
      assertEquals(640, writer.append(frame))
      assertTrue(writer.atLimit)
      assertEquals(0, writer.append(frame))
      val durationMs = writer.finish()
      assertEquals(40L, durationMs)
      val bytes = file.readBytes()
      assertEquals(1280 + 44, bytes.size)
      assertEquals("RIFF", bytes.copyOfRange(0, 4).decodeToString())
      assertEquals(23.toByte(), bytes.last())
    } finally {
      file.delete()
    }
  }

  @Test fun appendsMultipleClipsToUnifiedNoteWithoutOverwritingHandwrittenNotesAndWiresAiSuggestions() {
    InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(
      rule.activity.packageName,
      Manifest.permission.RECORD_AUDIO,
    )
    val note = NoteDetail(
      id = "note-unified",
      title = "Architecture scratchpad",
      markdown = "- My handwritten point A\n- Keep this untouched",
      status = "inbox",
      kind = "thought",
      updatedAt = 2_000L,
      pinned = false,
      tags = listOf("design"),
      remoteVersion = 3L,
    )
    val access = MultiClipFixture()
    var openedChatNoteId = ""
    var openedChatPrompt: String? = null
    var openedConversationId = ""

    rule.setContent {
      NotesScreen(
        state = NotesUiState(gatewayId = "testing", selectedId = note.id, detail = note),
        insets = PaddingValues(),
        onSearch = { _, _ -> },
        onLoadMore = {},
        onOpen = {},
        onContinueChat = { noteId, prompt ->
          openedChatNoteId = noteId
          openedChatPrompt = prompt
          "conv-note-unified"
        },
        onOpenChat = { openedConversationId = it },
        noteRecordings = access,
        initialNoteId = note.id,
        onExit = {},
      )
    }

    // 1. Existing handwritten note content is visible on the unified canvas
    rule.onNodeWithTag("note-detail-body").assertExists()
    rule.onNodeWithText("My handwritten point A", substring = true).assertExists()

    // 2. Tap mic button inside the note to record Clip 1
    rule.onNodeWithTag("note-detail-record").performClick()
    rule.onNodeWithTag("voice-note-timer").assertExists()
    rule.waitUntil(5_000) {
      rule.onAllNodesWithText("Speaking clip one").fetchSemanticsNodes().isNotEmpty()
    }
    rule.onNodeWithTag("voice-note-pause").performClick()
    rule.onNodeWithTag("voice-note-pause")
      .assertTextContains(rule.activity.getString(R.string.voice_note_resume))
    val pausedAt = access.frames
    SystemClock.sleep(250)
    assertTrue(access.frames <= pausedAt + 1)
    rule.onNodeWithTag("voice-note-pause").performClick()
    SystemClock.sleep(300)
    rule.onNodeWithTag("voice-note-finish").performClick()

    // 3. Returns to the same unified note canvas: handwritten notes untouched + compact clip pill + calm suggestion strip
    rule.waitUntil(8_000) {
      rule.onAllNodesWithTag("note-recording-pill").fetchSemanticsNodes().isNotEmpty()
    }
    rule.onNodeWithText("My handwritten point A", substring = true).assertExists()
    rule.onNodeWithTag("note-recording-suggestions").assertExists()

    // 4. Tap mic button again to append Clip 2 onto the SAME note
    rule.onNodeWithTag("note-detail-record").performClick()
    rule.onNodeWithTag("voice-note-timer").assertExists()
    SystemClock.sleep(350)
    rule.onNodeWithTag("voice-note-finish").performClick()

    // 5. Clip switcher appears with Clip 1 and Clip 2
    rule.waitUntil(8_000) {
      rule.onAllNodesWithTag("note-recording-clip-2").fetchSemanticsNodes().isNotEmpty()
    }
    rule.onNodeWithTag("note-recording-clip-1").assertExists()
    rule.onNodeWithTag("note-recording-clip-2").assertExists()

    // 6. Open raw transcript sheet and inspect transcript
    rule.onNodeWithTag("note-recording-clip-1").performClick()
    rule.onNodeWithTag("note-recording-transcript-button").performClick()
    rule.onNodeWithTag("note-recording-transcript-sheet").assertExists()
    rule.onNodeWithText("Speaking clip one").assertExists()
    rule.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }

    // 7. Tap post-recording suggestion strip action -> wired into note's unified AI chat
    rule.onNodeWithTag("note-suggestion-organize").performClick()
    rule.waitUntil(5_000) { openedConversationId == "conv-note-unified" }
    rule.runOnIdle {
      assertEquals(note.id, openedChatNoteId)
      assertNotNull(openedChatPrompt)
      assertTrue(openedChatPrompt!!.isNotBlank())
      assertEquals(2, access.clips.size)
      assertEquals(listOf(1, 2), access.clips.map { it.clipIndex })
      assertTrue(access.didCommit)
      assertTrue(access.lastUploadedAudio.size > 44)
      assertEquals("RIFF", access.lastUploadedAudio.copyOfRange(0, 4).decodeToString())
    }
  }

  private class MultiClipFixture : NoteRecordingsGateway {
    val clips = mutableListOf<NoteRecording>()
    var lastUploadedAudio = byteArrayOf()
    @Volatile var frames = 0
    @Volatile var didCommit = false
    private var nextIndex = 0

    override suspend fun list(gatewayId: String, noteId: String): List<NoteRecording> =
      clips.filter { it.noteId == noteId }.sortedBy { it.clipIndex }

    override suspend fun createNoteForRecording(gatewayId: String, title: String): NoteDetail =
      NoteDetail("note-created", title, "", "inbox", "thought", 1_000L, false, emptyList(), 1L)

    override suspend fun start(
      gatewayId: String,
      noteId: String,
      language: String?,
      recordedAt: Long?,
    ): NoteRecording {
      val index = ++nextIndex
      val clip = NoteRecording(
        id = "rec-$index",
        noteId = noteId,
        clipIndex = index,
        status = "recording",
        recordedAt = recordedAt ?: 1_000L,
      )
      clips += clip
      return clip
    }

    override suspend fun streamTicket(
      gatewayId: String,
      noteId: String,
      recordingId: String,
      language: String?,
    ): NoteRecordingStreamTicket = NoteRecordingStreamTicket(
      ticket = "ticket-$recordingId",
      wsPath = NOTE_RECORDING_LIVE_WS_PATH,
      protocol = NOTE_RECORDING_LIVE_WS_PROTOCOL,
      capabilities = NoteRecordingStreamCapabilities(streaming = true, dualTrack = false, sampleRate = 16_000),
    )

    override fun openLiveStream(
      gatewayId: String,
      noteId: String,
      recordingId: String,
      language: String?,
    ): NoteRecordingLive = object : NoteRecordingLive {
      override val available = MutableStateFlow(false)
      override val reconnecting = MutableStateFlow(false)
      override val transcript = MutableStateFlow("")
      override val segments = MutableStateFlow<List<NoteRecordingSegment>>(emptyList())
      override val interrupted: Boolean = false

      override suspend fun connect() {
        available.value = true
        try { awaitCancellation() } finally { available.value = false }
      }

      override fun audio(pcm: ByteArray, audioOffsetMs: Double) {
        frames++
        if (available.value && transcript.value.isEmpty() && frames >= 3) {
          val phrase = if (recordingId == "rec-1") "Speaking clip one" else "Speaking clip two"
          transcript.value = phrase
          segments.value = listOf(NoteRecordingSegment(0, 0L, 1_500L, phrase))
        }
      }

      override fun pause() = Unit
      override fun resume(timelineOffsetMs: Double) = Unit
      override suspend fun commit() { didCommit = true }
      override fun close() { available.value = false }
    }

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
    ): NoteRecording {
      if (audioFile != null && audioFile.exists()) {
        lastUploadedAudio = audioFile.readBytes()
      }
      val existing = clips.first { it.id == recordingId }
      val resolvedText = transcriptText?.takeIf(String::isNotBlank) ?: "Clip ${existing.clipIndex} transcript"
      val resolvedSegments = segments?.takeIf { it.isNotEmpty() }
        ?: listOf(NoteRecordingSegment(0, 0L, durationMs.coerceAtLeast(1_000L), resolvedText))
      val finished = existing.copy(
        status = "ready",
        audioAttachmentId = "att-$recordingId",
        audioUrl = "/api/notes/$noteId/recordings/$recordingId/audio",
        mimeType = mimeType,
        durationMs = durationMs.coerceAtLeast(1_000L),
        transcriptText = resolvedText,
        segments = resolvedSegments,
      )
      clips[clips.indexOfFirst { it.id == recordingId }] = finished
      return finished
    }

    override suspend fun downloadAudio(gatewayId: String, noteId: String, recordingId: String, destination: File) {
      val fallback = noteRecordingWav(ByteArray(3_200))
      destination.writeBytes(if (lastUploadedAudio.isNotEmpty()) lastUploadedAudio else fallback)
    }

    override suspend fun delete(gatewayId: String, noteId: String, recordingId: String) {
      clips.removeAll { it.id == recordingId }
    }
  }
}
