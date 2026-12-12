import AVFAudio
import Foundation
import Observation
import SwiftUI

enum NoteRecordingLiveFrameCodec {
    static let trackMix: UInt8 = 0
    static let codecPCM16LE: UInt8 = 1

    /// Encodes a binary audio frame matching `parseLiveAudioBinaryFrame` on the gateway:
    /// `[0] uint8 track`, `[1] uint8 codec`, `[2..9] f64 LE audioOffsetMs`, `[10..] PCM16 16kHz mono`.
    static func encodePCM16Frame(track: UInt8 = trackMix, audioOffsetMs: Double, pcm16: Data) -> Data {
        var frame = Data(capacity: 10 + pcm16.count)
        frame.append(track)
        frame.append(codecPCM16LE)
        var bits = max(0, audioOffsetMs).bitPattern.littleEndian
        withUnsafeBytes(of: &bits) { frame.append(contentsOf: $0) }
        frame.append(pcm16)
        return frame
    }

    /// Finds the byte offset where raw PCM16 sample bytes begin in a WAV file.
    static func wavDataOffset(in headerPrefix: Data) -> Int? {
        guard headerPrefix.count >= 12,
              String(bytes: headerPrefix[0 ..< 4], encoding: .ascii) == "RIFF",
              String(bytes: headerPrefix[8 ..< 12], encoding: .ascii) == "WAVE"
        else { return nil }
        var offset = 12
        while offset + 8 <= headerPrefix.count {
            let chunkID = String(bytes: headerPrefix[offset ..< (offset + 4)], encoding: .ascii)
            let size = headerPrefix.withUnsafeBytes { raw -> Int in
                let value = raw.loadUnaligned(fromByteOffset: offset + 4, as: UInt32.self)
                return Int(UInt32(littleEndian: value))
            }
            let contentOffset = offset + 8
            if chunkID == "data" {
                return contentOffset
            }
            offset = contentOffset + size + (size % 2)
        }
        return nil
    }
}

enum NoteRecordingSuggestionAction: String, CaseIterable, Identifiable, Sendable {
    case synthesizeWithNotes
    case extractKeyPointsAndTodos
    case openDirectChat

    var id: String { rawValue }

    var title: LocalizedStringResource {
        switch self {
        case .synthesizeWithNotes: "结合手记整理成笔记"
        case .extractKeyPointsAndTodos: "提炼要点与待办"
        case .openDirectChat: "直接对话梳理"
        }
    }

    var systemImage: String {
        switch self {
        case .synthesizeWithNotes: "sparkles"
        case .extractKeyPointsAndTodos: "checklist"
        case .openDirectChat: "bubble.left.and.bubble.right"
        }
    }

    func initialPrompt(locale: Locale = AppLocalization.selectedLocale) -> String? {
        let isEnglish = locale.language.languageCode?.identifier == "en"
        switch self {
        case .synthesizeWithNotes:
            return isEnglish
                ? "Combine my handwritten notes with the attached voice recordings into a clean, structured note. Preserve my own points and fold in key details from the recordings."
                : "请结合我在这篇笔记中的手记和附带的语音录音，整理成一份结构清晰的笔记。保留我的原始观点，并补充录音中的关键细节。"
        case .extractKeyPointsAndTodos:
            return isEnglish
                ? "Extract the core takeaways, key decisions, and an actionable to-do list from this note and its attached voice recordings."
                : "请从这篇笔记及附带的语音录音中提炼核心要点、关键结论与可执行待办清单。"
        case .openDirectChat:
            return nil
        }
    }
}

@MainActor
@Observable
final class NoteRecordingCaptureController {
    let recorder = VoiceRecorder()

    private(set) var activeNoteID: String?
    private(set) var activeRecording: NoteRecording?
    private(set) var isStarting = false
    private(set) var isFinishing = false
    private(set) var liveInterimText = ""
    private(set) var liveSegments: [NoteRecordingSegment] = []
    private(set) var errorMessage: String?

    private var activeLanguage: String?
    private var pendingFinishAudio: RecordedAudio?
    private var pendingFinishDurationMs: Int64?
    private var liveSocket: URLSessionWebSocketTask?
    private var liveReceiveTask: Task<Void, Never>?
    private var liveFeedTask: Task<Void, Never>?
    private var liveCommittedContinuation: CheckedContinuation<Void, Never>?

    var isActive: Bool {
        isStarting || recorder.isRecording || isFinishing || activeRecording != nil
    }

    var hasPendingRetryUpload: Bool {
        !recorder.isRecording && !isFinishing && activeRecording != nil && pendingFinishAudio != nil
    }

    var isRecording: Bool {
        recorder.isRecording
    }

    var isPaused: Bool {
        recorder.isPaused
    }

    var duration: Double {
        recorder.duration
    }

    var isMicrophonePermissionDenied: Bool {
        recorder.isMicrophonePermissionDenied
    }

    var hasRecoverableInterruption: Bool {
        recorder.hasRecoverableInterruption
    }

    var displayError: String? {
        errorMessage ?? recorder.errorMessage
    }

    func start(configuration: GatewayConfiguration, noteID: String, language: String? = nil) async -> Bool {
        guard !isActive else { return false }
        isStarting = true
        errorMessage = nil
        liveInterimText = ""
        liveSegments = []
        activeLanguage = language
        defer { isStarting = false }

        await recorder.start(maxDuration: 900)
        guard recorder.isRecording else {
            errorMessage = recorder.errorMessage
            return false
        }

        do {
            let recordedAt = Int64(Date().timeIntervalSince1970 * 1000)
            let created = try await GatewayClient(configuration: configuration).startNoteRecording(
                noteID: noteID,
                language: language,
                recordedAt: recordedAt
            )
            activeNoteID = noteID
            activeRecording = created
            startLiveStreamingIfSupported(configuration: configuration, noteID: noteID, recordingID: created.id, language: language)
            return true
        } catch {
            recorder.cancel()
            errorMessage = error.localizedDescription
            return false
        }
    }

    func togglePause() {
        guard recorder.isRecording else { return }
        let wasPaused = recorder.isPaused
        recorder.togglePause()
        guard let socket = liveSocket else { return }
        let payload: String = wasPaused
            ? "{\"type\":\"stream.resume\",\"timelineOffsetMs\":\(Int64(recorder.duration * 1000))}"
            : "{\"type\":\"stream.pause\"}"
        Task {
            try? await socket.send(.string(payload))
        }
    }

    func handleAudioInterruption(_ notification: Notification) {
        let wasPaused = recorder.isPaused
        recorder.handleAudioInterruption(notification)
        if !wasPaused, recorder.isPaused, let socket = liveSocket {
            Task {
                try? await socket.send(.string("{\"type\":\"stream.pause\"}"))
            }
        }
    }

    func finish(configuration: GatewayConfiguration) async -> NoteRecording? {
        guard !isFinishing, let noteID = activeNoteID, let recording = activeRecording else { return nil }
        isFinishing = true
        errorMessage = nil
        defer { isFinishing = false }

        let audio: RecordedAudio?
        let durationMs: Int64
        if let retainedAudio = pendingFinishAudio {
            audio = retainedAudio
            durationMs = pendingFinishDurationMs ?? max(1_000, Int64(retainedAudio.duration * 1000))
        } else {
            await commitAndCloseLiveStream()
            let captured = recorder.finishRecording(retainSource: false)
            let computedDurationMs = max(1_000, Int64((captured?.duration ?? recorder.duration) * 1000))
            pendingFinishAudio = captured
            pendingFinishDurationMs = computedDurationMs
            audio = captured
            durationMs = computedDurationMs
        }

        let segments = liveSegments
        let transcriptText = segments.isEmpty
            ? nil
            : segments.map(\.text).joined(separator: "\n")

        do {
            let finished = try await GatewayClient(configuration: configuration).finishNoteRecording(
                noteID: noteID,
                recordingID: recording.id,
                audio: audio,
                durationMs: durationMs,
                transcriptText: transcriptText,
                language: activeLanguage,
                segments: segments.isEmpty ? nil : segments
            )
            resetState()
            return finished
        } catch {
            // Preserve captured audio & recording metadata so the user can retry without losing the recording.
            errorMessage = FileUploadFailureMessage.resolve(error)
            return nil
        }
    }

    func cancel(configuration: GatewayConfiguration) async {
        let noteID = activeNoteID
        let recordingID = activeRecording?.id
        teardownLiveStream()
        recorder.cancel()
        resetState()
        if let noteID, let recordingID {
            try? await GatewayClient(configuration: configuration).deleteNoteRecording(
                noteID: noteID,
                recordingID: recordingID
            )
        }
    }

    func stopImmediately() {
        teardownLiveStream()
        recorder.cancel()
        resetState()
    }

    private func resetState(preservingError: Bool = false) {
        activeNoteID = nil
        activeRecording = nil
        activeLanguage = nil
        pendingFinishAudio = nil
        pendingFinishDurationMs = nil
        liveInterimText = ""
        liveSegments = []
        if !preservingError {
            errorMessage = nil
        }
    }

    // MARK: - Progressive Live Transcription Stream (Optional / Best-Effort)

    private func startLiveStreamingIfSupported(
        configuration: GatewayConfiguration,
        noteID: String,
        recordingID: String,
        language: String?
    ) {
        teardownLiveStream()
        liveReceiveTask = Task { [weak self] in
            guard let self else { return }
            do {
                let client = GatewayClient(configuration: configuration)
                let ticket = try await client.issueNoteRecordingStreamTicket(
                    noteID: noteID,
                    recordingID: recordingID,
                    language: language
                )
                guard !Task.isCancelled, ticket.capabilities.streaming, activeRecording?.id == recordingID else { return }
                let request = try await client.makeNoteRecordingLiveWebSocketRequest(ticket: ticket)
                let socket = client.session.webSocketTask(with: request)
                liveSocket = socket
                socket.resume()

                var startPayload: [String: Any] = ["type": "session.start", "tracks": ["mix"]]
                if let language, !language.isEmpty {
                    startPayload["language"] = language
                }
                let startData = try JSONSerialization.data(withJSONObject: startPayload)
                if let startText = String(data: startData, encoding: .utf8) {
                    try await socket.send(.string(startText))
                }

                startLiveAudioFeeder(socket: socket, recordingID: recordingID)

                while !Task.isCancelled, liveSocket === socket {
                    let message = try await socket.receive()
                    if case let .string(text) = message {
                        handleLiveServerMessage(text)
                    }
                }
            } catch {
                // Live streaming is progressive; local audio capture + /finish fallback remain authoritative.
            }
            resumeCommitWaiterIfNeeded()
        }
    }

    private nonisolated static func readNextPCMChunk(
        fileURL: URL,
        pcmDataOffset: Int?,
        bytesReadFromPCM: Int
    ) -> (dataOffset: Int, chunk: Data, audioOffsetMs: Double)? {
        guard let handle = try? FileHandle(forReadingFrom: fileURL) else { return nil }
        defer { try? handle.close() }
        let fileSize = Int((try? handle.seekToEnd()) ?? 0)
        guard fileSize > 44 else { return nil }

        let resolvedOffset: Int
        if let existing = pcmDataOffset {
            resolvedOffset = existing
        } else {
            // CoreAudio AVAudioRecorder often writes a ~4044-byte FLLR padding chunk aligning `data` to offset 4096.
            // Scan up to 64 KiB of WAV header chunks to locate the `data` chunk reliably.
            let headerReadSize = min(fileSize, 65_536)
            try? handle.seek(toOffset: 0)
            guard let headerData = try? handle.read(upToCount: headerReadSize),
                  let found = NoteRecordingLiveFrameCodec.wavDataOffset(in: headerData)
            else { return nil }
            resolvedOffset = found
        }

        let startByte = resolvedOffset + bytesReadFromPCM
        let availableBytes = fileSize - startByte
        let alignedBytes = availableBytes - (availableBytes % 2)
        guard alignedBytes >= 3_200 else { return nil } // >= 100ms at 16kHz PCM16 mono
        let chunkSize = min(alignedBytes, 16_000) // cap per frame ~0.5s
        do {
            try handle.seek(toOffset: UInt64(startByte))
            guard let chunk = try handle.read(upToCount: chunkSize), chunk.count >= 2 else { return nil }
            let evenLength = chunk.count - (chunk.count % 2)
            let alignedChunk = evenLength == chunk.count ? chunk : chunk.prefix(evenLength)
            let audioOffsetMs = (Double(bytesReadFromPCM) / 32_000.0) * 1000.0
            return (resolvedOffset, alignedChunk, audioOffsetMs)
        } catch {
            return nil
        }
    }

    private func startLiveAudioFeeder(socket: URLSessionWebSocketTask, recordingID: String) {
        liveFeedTask?.cancel()
        liveFeedTask = Task { [weak self] in
            var pcmDataOffset: Int?
            var bytesReadFromPCM = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(250))
                guard let self, activeRecording?.id == recordingID, liveSocket === socket else { return }
                guard recorder.isRecording, !recorder.isPaused, let fileURL = recorder.activeRecordingFileURL else { continue }
                let offsetSnapshot = pcmDataOffset
                let bytesSnapshot = bytesReadFromPCM
                let result = await Task.detached(priority: .utility) {
                    Self.readNextPCMChunk(fileURL: fileURL, pcmDataOffset: offsetSnapshot, bytesReadFromPCM: bytesSnapshot)
                }.value
                guard !Task.isCancelled, activeRecording?.id == recordingID, liveSocket === socket else { return }
                guard let result else { continue }
                pcmDataOffset = result.dataOffset
                bytesReadFromPCM += result.chunk.count
                let frame = NoteRecordingLiveFrameCodec.encodePCM16Frame(audioOffsetMs: result.audioOffsetMs, pcm16: result.chunk)
                do {
                    try await socket.send(.data(frame))
                } catch {
                    return
                }
            }
        }
    }

    private func handleLiveServerMessage(_ text: String) {
        guard let data = text.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = json["type"] as? String
        else { return }
        switch type {
        case "transcript.interim":
            if let interim = json["text"] as? String {
                liveInterimText = interim
            }
        case "transcript.final":
            liveInterimText = ""
            if let segObj = json["segment"],
               let segData = try? JSONSerialization.data(withJSONObject: segObj),
               let segment = try? JSONDecoder().decode(NoteRecordingSegment.self, from: segData)
            {
                if let idx = liveSegments.firstIndex(where: { $0.sequence == segment.sequence }) {
                    liveSegments[idx] = segment
                } else {
                    liveSegments.append(segment)
                    liveSegments.sort { $0.sequence < $1.sequence }
                }
            }
        case "session.committed":
            resumeCommitWaiterIfNeeded()
        case "degraded":
            liveFeedTask?.cancel()
            liveFeedTask = nil
        default:
            break
        }
    }

    private func commitAndCloseLiveStream() async {
        liveFeedTask?.cancel()
        liveFeedTask = nil
        guard let socket = liveSocket else {
            teardownLiveStream()
            return
        }
        try? await socket.send(.string("{\"type\":\"session.commit\"}"))
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            liveCommittedContinuation = continuation
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(1200))
                self?.resumeCommitWaiterIfNeeded()
            }
        }
        teardownLiveStream()
    }

    private func resumeCommitWaiterIfNeeded() {
        liveCommittedContinuation?.resume()
        liveCommittedContinuation = nil
    }

    private func teardownLiveStream() {
        resumeCommitWaiterIfNeeded()
        liveFeedTask?.cancel()
        liveFeedTask = nil
        liveReceiveTask?.cancel()
        liveReceiveTask = nil
        liveSocket?.cancel(with: .normalClosure, reason: nil)
        liveSocket = nil
    }
}

@MainActor
@Observable
final class NoteRecordingPlaybackController {
    static let supportedRates: [Float] = [1.0, 1.25, 1.5, 2.0]

    var activeRecordingID: String?
    var isPlaying = false
    var isLoading = false
    var currentTime: TimeInterval = 0
    var duration: TimeInterval = 0
    var playbackRate: Float = 1.0
    var errorMessage: String?

    private var player: AVAudioPlayer?
    private var progressTask: Task<Void, Never>?
    private var loadTask: Task<Void, Never>?
    private var cachedAudio: [String: Data] = [:]

    var formattedRate: String {
        switch playbackRate {
        case 1.0: "1x"
        case 1.25: "1.25x"
        case 1.5: "1.5x"
        case 2.0: "2x"
        default: String(format: "%.2gx", playbackRate)
        }
    }

    func cyclePlaybackRate() {
        let rates = Self.supportedRates
        if let idx = rates.firstIndex(of: playbackRate) {
            playbackRate = rates[(idx + 1) % rates.count]
        } else {
            playbackRate = 1.0
        }
        player?.rate = playbackRate
    }

    func toggle(configuration: GatewayConfiguration, noteID: String, recording: NoteRecording) {
        if activeRecordingID == recording.id, let player {
            if player.isPlaying {
                player.pause()
                isPlaying = false
                progressTask?.cancel()
            } else {
                start(player)
            }
            return
        }
        loadAndPlay(configuration: configuration, noteID: noteID, recording: recording, seekTo: nil)
    }

    func seekAndPlay(configuration: GatewayConfiguration, noteID: String, recording: NoteRecording, seconds: TimeInterval) {
        if activeRecordingID == recording.id, let player {
            let clamped = max(0, min(seconds, player.duration))
            player.currentTime = clamped
            currentTime = clamped
            if !player.isPlaying {
                start(player)
            }
            return
        }
        loadAndPlay(configuration: configuration, noteID: noteID, recording: recording, seekTo: seconds)
    }

    func seek(to fraction: Double) {
        guard let player, player.duration > 0 else { return }
        let clampedFraction = max(0, min(1, fraction))
        let target = clampedFraction * player.duration
        player.currentTime = target
        currentTime = target
    }

    func invalidateCache(recordingID: String) {
        cachedAudio.removeValue(forKey: recordingID)
        if activeRecordingID == recordingID {
            stop()
        }
    }

    func stop() {
        loadTask?.cancel()
        progressTask?.cancel()
        player?.stop()
        player = nil
        activeRecordingID = nil
        isPlaying = false
        isLoading = false
        currentTime = 0
        duration = 0
        errorMessage = nil
    }

    private func loadAndPlay(
        configuration: GatewayConfiguration,
        noteID: String,
        recording: NoteRecording,
        seekTo: TimeInterval?
    ) {
        loadTask?.cancel()
        progressTask?.cancel()
        player?.stop()
        player = nil

        activeRecordingID = recording.id
        duration = recording.durationSeconds
        currentTime = seekTo ?? 0
        errorMessage = nil
        isLoading = true

        loadTask = Task { [weak self] in
            guard let self else { return }
            defer { self.isLoading = false }
            do {
                let data: Data
                if let cached = cachedAudio[recording.id] {
                    data = cached
                } else {
                    data = try await GatewayClient(configuration: configuration).fetchNoteRecordingAudio(
                        noteID: noteID,
                        recordingID: recording.id
                    )
                    try Task.checkCancellation()
                    cachedAudio[recording.id] = data
                }
                let session = AVAudioSession.sharedInstance()
                try? session.setCategory(.playback, mode: .default)
                try? session.setActive(true)
                let nextPlayer = try AVAudioPlayer(data: data)
                nextPlayer.enableRate = true
                nextPlayer.rate = playbackRate
                nextPlayer.prepareToPlay()
                player = nextPlayer
                duration = nextPlayer.duration > 0 ? nextPlayer.duration : recording.durationSeconds
                if let seekTo {
                    let clamped = max(0, min(seekTo, nextPlayer.duration))
                    nextPlayer.currentTime = clamped
                    currentTime = clamped
                }
                start(nextPlayer)
            } catch is CancellationError {
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }

    private func start(_ player: AVAudioPlayer) {
        GeneratedMusicPlayback.shared.yieldAudioSession()
        player.rate = playbackRate
        isPlaying = player.play()
        errorMessage = isPlaying ? nil : AppLocalization.string("无法播放录音", locale: AppLocalization.selectedLocale)
        if isPlaying {
            startProgressPolling()
        }
    }

    private func startProgressPolling() {
        progressTask?.cancel()
        progressTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let player else { return }
                currentTime = player.currentTime
                if !player.isPlaying {
                    isPlaying = false
                    if duration > 0, currentTime >= duration - 0.15 {
                        currentTime = 0
                    }
                    return
                }
                do {
                    try await Task.sleep(for: .milliseconds(200))
                } catch {
                    return
                }
            }
        }
    }
}
