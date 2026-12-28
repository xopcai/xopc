package ai.xopc.mobile.gateway

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NoteRecordingsProtocolTest {
  @Test
  fun encodesLiveAudioBinaryFrameMatchingServerLayout() {
    val pcm = byteArrayOf(1, 2, 3, 4, 5, 6)
    val frame = encodeNoteRecordingAudioFrame(pcm = pcm, audioOffsetMs = 1234.5, track = 0)
    assertEquals(16, frame.size)
    val buf = ByteBuffer.wrap(frame).order(ByteOrder.LITTLE_ENDIAN)
    assertEquals(0, buf.get().toInt())
    assertEquals(1, buf.get().toInt())
    assertEquals(1234.5, buf.double, 0.0001)
    val payload = ByteArray(6)
    buf.get(payload)
    assertArrayEquals(pcm, payload)
  }

  @Test
  fun buildsValid16kMonoPcm16WavHeader() {
    val pcm = ByteArray(320) { it.toByte() }
    val wav = noteRecordingWav(pcm)
    assertEquals(364, wav.size)
    assertEquals("RIFF", wav.copyOfRange(0, 4).decodeToString())
    assertEquals("WAVEfmt ", wav.copyOfRange(8, 16).decodeToString())
    assertEquals("data", wav.copyOfRange(36, 40).decodeToString())
    val buf = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN)
    assertEquals(356, buf.getInt(4))
    assertEquals(16_000, buf.getInt(24))
    assertEquals(32_000, buf.getInt(28))
    assertEquals(320, buf.getInt(40))
  }

  @Test
  fun parsesMultiClipRecordingsListAndSortsByClipIndex() {
    val json = JSONObject()
      .put("noteId", "note-42")
      .put(
        "recordings",
        JSONArray()
          .put(
            JSONObject()
              .put("id", "rec-2")
              .put("noteId", "note-42")
              .put("clipIndex", 2)
              .put("status", "ready")
              .put("audioUrl", "/api/notes/note-42/recordings/rec-2/audio")
              .put("durationMs", 8500)
              .put("transcriptText", "Second clip")
              .put("source", "mobile")
              .put("recordedAt", 2000)
              .put("createdAt", 2000)
              .put("updatedAt", 2500)
              .put(
                "segments",
                JSONArray().put(
                  JSONObject()
                    .put("sequence", 0)
                    .put("startedAtMs", 1000)
                    .put("endedAtMs", 4000)
                    .put("text", "Second clip")
                    .put("speakerLabel", "Me"),
                ),
              ),
          )
          .put(
            JSONObject()
              .put("id", "rec-1")
              .put("noteId", "note-42")
              .put("clipIndex", 1)
              .put("status", "recording")
              .put("durationMs", 0)
              .put("transcriptText", "")
              .put("source", "mobile")
              .put("recordedAt", 1000)
              .put("createdAt", 1000)
              .put("updatedAt", 1000)
              .put("segments", JSONArray()),
          ),
      )

    val parsed = parseNoteRecordingsList(json, expectedNoteId = "note-42")
    assertEquals(listOf(1, 2), parsed.map { it.clipIndex })
    assertFalse(parsed[0].hasAudio)
    assertTrue(parsed[1].hasAudio)
    assertEquals("Second clip", parsed[1].segments.single().text)
    assertEquals("Me", parsed[1].segments.single().speakerLabel)
    assertNull(parsed[0].finishedAt)
  }

  @Test
  fun parsesStreamTicketAndValidatesProtocol() {
    val ticket = parseNoteRecordingStreamTicket(
      JSONObject()
        .put("ticket", "tok_123")
        .put("wsPath", NOTE_RECORDING_LIVE_WS_PATH)
        .put("protocol", NOTE_RECORDING_LIVE_WS_PROTOCOL)
        .put("capabilities", JSONObject().put("streaming", true).put("dualTrack", false).put("sampleRate", 16000)),
    )
    assertEquals("tok_123", ticket.ticket)
    assertEquals(NOTE_RECORDING_LIVE_WS_PATH, ticket.wsPath)
    assertEquals(NOTE_RECORDING_LIVE_WS_PROTOCOL, ticket.protocol)
    assertTrue(ticket.capabilities.streaming)
    assertEquals(16000, ticket.capabilities.sampleRate)
  }

  @Test
  fun buildsFinishMultipartWithDurationTranscriptAndSegmentsJson() {
    val audio = byteArrayOf(9, 8, 7, 6)
    val (contentType, parts) = buildRecordingFinishMultipart(
      audioBytes = audio,
      fileName = "clip.wav",
      mimeType = "audio/wav",
      durationMs = 4500L,
      transcriptText = "Hello world",
      language = "en",
      segments = listOf(NoteRecordingSegment(0, 0L, 4500L, "Hello world")),
      boundary = "test-boundary",
    )
    assertEquals("multipart/form-data; boundary=test-boundary", contentType)
    assertEquals(3, parts.size)
    val prefix = parts[0].decodeToString()
    assertTrue(prefix.contains("name=\"durationMs\"\r\n\r\n4500"))
    assertTrue(prefix.contains("name=\"transcriptText\"\r\n\r\nHello world"))
    assertTrue(prefix.contains("name=\"language\"\r\n\r\nen"))
    assertTrue(prefix.contains("name=\"segmentsJson\""))
    assertTrue(prefix.contains("filename=\"clip.wav\""))
    assertArrayEquals(audio, parts[1])
  }

  @Test
  fun supportsMultiHourDurationCeilingAndLiveInterruptedMultipartField() {
    assertTrue(NOTE_RECORDING_MAX_DURATION_MS >= 4L * 60 * 60 * 1000)
    val (_, prefix, _) = buildRecordingFinishMultipartEnvelope(
      fileName = "meeting.m4a",
      mimeType = "audio/mp4",
      durationMs = 2L * 3600 * 1000 + 15_000L,
      liveInterrupted = true,
      boundary = "b1",
    )
    val text = prefix.decodeToString()
    assertTrue(text.contains("name=\"liveInterrupted\"\r\n\r\ntrue"))
    assertTrue(text.contains("Content-Type: audio/mp4"))
  }
}
