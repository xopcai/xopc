import Foundation
import Testing
@testable import XopcMobile

@MainActor
struct NoteRecordingsTests {
    private static let multiClipPayload = """
    {
      "noteId": "note-1",
      "recordings": [
        {
          "id": "rec-1",
          "noteId": "note-1",
          "clipIndex": 1,
          "status": "ready",
          "audioAttachmentId": "att-1",
          "audioUrl": "/api/notes/note-1/recordings/rec-1/audio",
          "mimeType": "audio/wav",
          "durationMs": 34000,
          "transcriptText": "First clip transcript",
          "language": "zh",
          "source": "mobile",
          "recordedAt": 1700000000000,
          "finishedAt": 1700000034000,
          "createdAt": 1700000000000,
          "updatedAt": 1700000034000,
          "segments": [
            {"sequence": 0, "startedAtMs": 0, "endedAtMs": 12000, "text": "Hello team", "speakerLabel": "Me"},
            {"sequence": 1, "startedAtMs": 12000, "endedAtMs": 34000, "text": "Next steps"}
          ]
        },
        {
          "id": "rec-2",
          "noteId": "note-1",
          "clipIndex": 2,
          "status": "recording",
          "durationMs": 0,
          "transcriptText": "",
          "source": "mobile",
          "recordedAt": 1700000100000,
          "createdAt": 1700000100000,
          "updatedAt": 1700000100000,
          "segments": []
        }
      ]
    }
    """

    @Test func decodesMultiClipNoteRecordingsListResponse() throws {
        let payload = Self.multiClipPayload

        let response = try JSONDecoder().decode(NoteRecordingsListResponse.self, from: Data(payload.utf8))

        #expect(response.noteId == "note-1")
        #expect(response.recordings.count == 2)
        let first = try #require(response.recordings.first)
        #expect(first.clipIndex == 1)
        #expect(first.isReady)
        #expect(first.durationSeconds == 34.0)
        #expect(first.audioAttachmentId == "att-1")
        #expect(first.segments.count == 2)
        #expect(first.segments[0].speakerLabel == "Me")
        #expect(first.segments[1].speakerLabel == nil)

        let second = response.recordings[1]
        #expect(second.clipIndex == 2)
        #expect(!second.isReady)
        #expect(!second.hasTranscript)
    }

    @Test func decodesStreamTicketContract() throws {
        let payload = """
        {
          "ticket": "abc123_def456",
          "wsPath": "/api/notes/recordings/live/v1/ws",
          "protocol": "xopc-note-recording-live-v1",
          "capabilities": {
            "streaming": true,
            "dualTrack": false,
            "sampleRate": 16000
          }
        }
        """

        let ticket = try JSONDecoder().decode(NoteRecordingStreamTicket.self, from: Data(payload.utf8))

        #expect(ticket.ticket == "abc123_def456")
        #expect(ticket.wsPath == "/api/notes/recordings/live/v1/ws")
        #expect(ticket.protocolName == "xopc-note-recording-live-v1")
        #expect(ticket.capabilities.streaming)
        #expect(!ticket.capabilities.dualTrack)
        #expect(ticket.capabilities.sampleRate == 16000)
    }

    @Test func encodesLiveBinaryAudioFrameMatchingGatewayLayout() {
        let pcm = Data([0x01, 0x02, 0x03, 0x04])
        let frame = NoteRecordingLiveFrameCodec.encodePCM16Frame(track: 0, audioOffsetMs: 1250.5, pcm16: pcm)

        #expect(frame.count == 14)
        #expect(frame[0] == 0) // mix track
        #expect(frame[1] == 1) // pcm_s16le
        let offsetBits = frame.withUnsafeBytes { raw in
            raw.loadUnaligned(fromByteOffset: 2, as: UInt64.self)
        }
        let decodedOffset = Double(bitPattern: UInt64(littleEndian: offsetBits))
        #expect(decodedOffset == 1250.5)
        #expect(frame.subdata(in: 10 ..< 14) == pcm)
    }

    @Test func playbackControllerCyclesSupportedRates() {
        let controller = NoteRecordingPlaybackController()
        #expect(controller.formattedRate == "1x")

        controller.cyclePlaybackRate()
        #expect(controller.playbackRate == 1.25)
        #expect(controller.formattedRate == "1.25x")

        controller.cyclePlaybackRate()
        #expect(controller.playbackRate == 1.5)
        #expect(controller.formattedRate == "1.5x")

        controller.cyclePlaybackRate()
        #expect(controller.playbackRate == 2.0)
        #expect(controller.formattedRate == "2x")

        controller.cyclePlaybackRate()
        #expect(controller.playbackRate == 1.0)
        #expect(controller.formattedRate == "1x")
    }

    @Test func filtersOutRecordingOwnedAttachmentsFromGenericAttachmentsList() {
        let recording = NoteRecording(
            id: "rec-1",
            noteId: "note-1",
            clipIndex: 1,
            status: "ready",
            audioAttachmentId: "att-rec-1",
            audioUrl: "/api/notes/note-1/recordings/rec-1/audio",
            mimeType: "audio/wav",
            durationMs: 5000,
            transcriptText: "hello",
            language: "zh",
            source: "mobile",
            recordedAt: 1,
            finishedAt: 2,
            createdAt: 1,
            updatedAt: 2,
            segments: []
        )
        let attachments = [
            NoteAttachment(id: "att-rec-1", type: "audio", mimeType: "audio/wav", fileName: "clip1.wav", size: 100, duration: 5, transcript: nil),
            NoteAttachment(id: "att-img-1", type: "image", mimeType: "image/jpeg", fileName: "photo.jpg", size: 200, duration: nil, transcript: nil),
            NoteAttachment(id: "att-pdf-1", type: "file", mimeType: "application/pdf", fileName: "spec.pdf", size: 300, duration: nil, transcript: nil)
        ]
        let markdown = "![photo](xopc-attachment://notes/note-1/att-img-1)"

        let remaining = NoteDetailView.filterNonRecordingAttachments(
            attachments: attachments,
            noteID: "note-1",
            markdown: markdown,
            recordings: [recording]
        )

        #expect(remaining.map(\.id) == ["att-pdf-1"])
    }

    @Test func suggestionActionsMatchLockedProductPrompts() {
        let chineseLocale = Locale(identifier: "zh-Hans")
        #expect(AppLocalization.resolve(NoteRecordingSuggestionAction.synthesizeWithNotes.title, locale: chineseLocale) == "结合手记整理成笔记")
        #expect(AppLocalization.resolve(NoteRecordingSuggestionAction.extractKeyPointsAndTodos.title, locale: chineseLocale) == "提炼要点与待办")
        #expect(AppLocalization.resolve(NoteRecordingSuggestionAction.openDirectChat.title, locale: chineseLocale) == "直接对话梳理")

        #expect(NoteRecordingSuggestionAction.synthesizeWithNotes.initialPrompt(locale: chineseLocale) != nil)
        #expect(NoteRecordingSuggestionAction.extractKeyPointsAndTodos.initialPrompt(locale: chineseLocale) != nil)
        #expect(NoteRecordingSuggestionAction.openDirectChat.initialPrompt(locale: chineseLocale) == nil)
    }

    @Test func supportsMultiHourRecordingLimitAndClockFormatting() {
        #expect(NoteRecordingCaptureController.maxDurationSeconds >= 4 * 60 * 60)
        #expect(voiceNoteTime(65) == "01:05")
        #expect(voiceNoteTime(3600) == "01:00:00")
        #expect(voiceNoteTime(2 * 3600 + 15 * 60 + 9) == "02:15:09")
    }

    @Test func playbackControllerPreservesSeekOffsetWhileLoadingAndResetsOnStop() throws {
        let controller = NoteRecordingPlaybackController()
        let baseURL = try #require(URL(string: "http://127.0.0.1:18791"))
        let config = GatewayConfiguration(baseURL: baseURL, token: "")
        let clip = NoteRecording(
            id: "rec-seek-1",
            noteId: "note-1",
            clipIndex: 1,
            status: "ready",
            audioAttachmentId: "att-1",
            audioUrl: "/api/notes/note-1/recordings/rec-seek-1/audio",
            mimeType: "audio/wav",
            durationMs: 120_000,
            transcriptText: "",
            language: "zh",
            source: "mobile",
            recordedAt: 1,
            finishedAt: 2,
            createdAt: 1,
            updatedAt: 2,
            segments: []
        )

        controller.seekAndPlay(configuration: config, noteID: "note-1", recording: clip, seconds: 42)
        #expect(controller.activeRecordingID == "rec-seek-1")
        #expect(controller.isLoading)
        #expect(controller.currentTime == 42)

        // Updating seek target while download is still in flight updates target cleanly
        controller.seekAndPlay(configuration: config, noteID: "note-1", recording: clip, seconds: 84)
        #expect(controller.activeRecordingID == "rec-seek-1")
        #expect(controller.isLoading)
        #expect(controller.currentTime == 84)

        // Scrubber fraction seek while loading also updates currentTime
        controller.seek(to: 0.5)
        #expect(controller.currentTime == 60)

        controller.stop()
        #expect(controller.activeRecordingID == nil)
        #expect(!controller.isLoading)
        #expect(!controller.isPlaying)
        #expect(controller.currentTime == 0)
    }
}
