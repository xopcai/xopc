import AVFAudio
import Foundation
import Observation
import SwiftUI
import UIKit

@MainActor
@Observable
final class NoteRecordingCaptureController {
    /// Max single-clip recording duration: 4 hours (~86 MB at 48 kbps AAC).
    static let maxDurationSeconds: TimeInterval = 4 * 60 * 60
    static let maxBufferedLiveBytes: Int = 16000 * 2 * 4 // 4s ring buffer during WS reconnect

    let audioEngine = LongFormNoteAudioEngine()

    private(set) var activeNoteID: String?
    private(set) var activeRecording: NoteRecording?
    private(set) var isStarting = false
    var isRecording = false
    var isPaused = false
    var isFinishing = false
    private(set) var isMicrophonePermissionDenied = false
    private(set) var hasRecoverableInterruption = false
    var duration: Double = 0
    var normalizedPower: Float = 0
    var powerSamples: [Float] = []
    var liveInterimText = ""
    var liveSegments: [NoteRecordingSegment] = []
    var liveStreamingActive = false
    var liveReconnecting = false
    var errorMessage: String?

    var activeConfiguration: GatewayConfiguration?
    var activeLanguage: String?
    var pendingFinishFile: CapturedNoteRecordingFile?
    var pendingFinishDurationMs: Int64?
    var liveInterrupted = false
    var liveDisabledByServer = false
    var reachedMaxDuration = false
    var lastConfirmedAudioMs: Double = 0

    var liveSocket: URLSessionWebSocketTask?
    var liveReceiveTask: Task<Void, Never>?
    var liveSendTask: Task<Void, Never>?
    var liveHeartbeatTask: Task<Void, Never>?
    var liveReconnectTask: Task<Void, Never>?
    var liveReconnectAttempt = 0
    var liveBufferedFrames: [(audioOffsetMs: Double, pcm: Data)] = []
    var liveBufferedBytes = 0
    var liveCommittedContinuation: CheckedContinuation<Void, Never>?
    var uiTestTimer: Timer?
    var syntheticModeActive = false
    var previousIdleTimerDisabled = false
    var generation = 0

    var isActive: Bool {
        isStarting || isRecording || isFinishing || activeRecording != nil
    }

    var hasPendingRetryUpload: Bool {
        !isRecording && !isFinishing && activeRecording != nil && pendingFinishFile != nil
    }

    var displayError: String? {
        errorMessage
    }

    var statusText: LocalizedStringResource {
        if isPaused {
            return "录音已暂停"
        }
        if isRecording {
            return "正在录音"
        }
        return "准备录音"
    }

    func start(configuration: GatewayConfiguration, noteID: String, language: String? = nil) async -> Bool {
        guard !isActive else { return false }
        let currentGen = prepareForNewCapture(configuration: configuration, language: language)
        defer { isStarting = false }

        let allowed = await AVAudioApplication.requestRecordPermission()
        guard currentGen == generation, !Task.isCancelled else { return false }
        guard allowed else {
            isMicrophonePermissionDenied = true
            errorMessage = "未获得麦克风权限，请在系统设置中允许访问。"
            return false
        }
        isMicrophonePermissionDenied = false

        let directoryURL = Self.recordingsDirectoryURL()
        Task.detached(priority: .background) {
            Self.pruneStaleRecordingFiles(in: directoryURL)
        }
        do {
            try beginLocalCapture(directoryURL: directoryURL, generation: currentGen)
        } catch {
            errorMessage = error.localizedDescription
            return false
        }

        do {
            let recordedAt = Int64(Date().timeIntervalSince1970 * 1000)
            let created = try await GatewayClient(configuration: configuration).startNoteRecording(
                noteID: noteID,
                language: language,
                recordedAt: recordedAt
            )
            guard currentGen == generation else {
                stopLocalCapture(deleteFile: true)
                return false
            }
            activeNoteID = noteID
            activeRecording = created
            startLiveStreaming(
                configuration: configuration,
                noteID: noteID,
                recordingID: created.id,
                language: language,
                generation: currentGen
            )
            return true
        } catch {
            stopLocalCapture(deleteFile: true)
            liveBufferedFrames.removeAll()
            liveBufferedBytes = 0
            errorMessage = error.localizedDescription
            return false
        }
    }

    func togglePause() {
        guard isRecording else { return }
        if isPaused, reachedMaxDuration {
            errorMessage = AppLocalization.resolve("单段录音已达 4 小时上限，请完成当前片段后继续录制下一段")
            return
        }
        errorMessage = nil
        let wasPaused = isPaused
        if wasPaused {
            do {
                if !syntheticModeActive {
                    try audioEngine.resume()
                }
                isPaused = false
                hasRecoverableInterruption = false
            } catch {
                errorMessage = error.localizedDescription
                return
            }
        } else {
            if !syntheticModeActive {
                audioEngine.pause()
            }
            isPaused = true
            normalizedPower = 0
        }
        sendControlPayload(
            wasPaused
                ? "{\"type\":\"stream.resume\",\"timelineOffsetMs\":\(Int64(duration * 1000))}"
                : "{\"type\":\"stream.pause\"}"
        )
    }

    func handleAudioInterruption(_ notification: Notification) {
        guard isRecording,
              let rawType = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        else { return }
        if rawType == AVAudioSession.InterruptionType.began.rawValue, !isPaused {
            if !syntheticModeActive {
                audioEngine.pause()
            }
            isPaused = true
            normalizedPower = 0
            hasRecoverableInterruption = true
            sendControlPayload("{\"type\":\"stream.pause\"}")
        }
    }

    func handleAudioRouteChange(_ notification: Notification) {
        guard isRecording, !isPaused, !syntheticModeActive,
              let rawReason = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason)
        else { return }
        switch reason {
        case .newDeviceAvailable, .oldDeviceUnavailable, .categoryChange, .override:
            audioEngine.handleRouteChange()
        default:
            break
        }
    }

    func finish(configuration: GatewayConfiguration) async -> NoteRecording? {
        guard !isFinishing, let noteID = activeNoteID, let recording = activeRecording else { return nil }
        isFinishing = true
        errorMessage = nil
        defer { isFinishing = false }

        let capturedFile: CapturedNoteRecordingFile?
        let durationMs: Int64
        if let retained = pendingFinishFile {
            capturedFile = retained
            durationMs = pendingFinishDurationMs ?? max(1000, Int64(retained.duration * 1000))
        } else {
            await commitAndCloseLiveStream()
            let finished = finalizeLocalCapture()
            let computedDurationMs = max(1000, Int64((finished?.duration ?? duration) * 1000))
            pendingFinishFile = finished
            pendingFinishDurationMs = computedDurationMs
            capturedFile = finished
            durationMs = computedDurationMs
        }

        let segments = liveSegments
        let transcriptText = segments.isEmpty ? nil : segments.map(\.text).joined(separator: "\n")

        do {
            let finishRequest = GatewayClient.NoteRecordingFinishRequest(
                audioFileURL: capturedFile?.fileURL,
                fileName: capturedFile?.fileName,
                mimeType: capturedFile?.mimeType,
                durationMs: durationMs,
                transcriptText: transcriptText,
                language: activeLanguage,
                segments: segments.isEmpty ? nil : segments,
                liveInterrupted: liveInterrupted
            )
            let finished = try await GatewayClient(configuration: configuration).finishNoteRecording(
                noteID: noteID,
                recordingID: recording.id,
                request: finishRequest
            )
            if let fileURL = capturedFile?.fileURL {
                try? FileManager.default.removeItem(at: fileURL)
            }
            resetState()
            return finished
        } catch {
            // Preserve local file & metadata in Application Support so user can safely retry upload.
            errorMessage = FileUploadFailureMessage.resolve(error)
            return nil
        }
    }

    func cancel(configuration: GatewayConfiguration) async {
        generation += 1
        let noteID = activeNoteID
        let recordingID = activeRecording?.id
        teardownLiveStream()
        stopLocalCapture(deleteFile: true)
        if let retainedURL = pendingFinishFile?.fileURL {
            try? FileManager.default.removeItem(at: retainedURL)
        }
        resetState()
        if let noteID, let recordingID {
            try? await GatewayClient(configuration: configuration).deleteNoteRecording(
                noteID: noteID,
                recordingID: recordingID
            )
        }
    }

    func stopImmediately() {
        generation += 1
        teardownLiveStream()
        stopLocalCapture(deleteFile: true)
        if let retainedURL = pendingFinishFile?.fileURL {
            try? FileManager.default.removeItem(at: retainedURL)
        }
        resetState()
    }
}

private extension NoteRecordingCaptureController {
    func prepareForNewCapture(configuration: GatewayConfiguration, language: String?) -> Int {
        generation += 1
        isStarting = true
        errorMessage = nil
        liveInterimText = ""
        liveSegments = []
        liveStreamingActive = false
        liveReconnecting = false
        liveInterrupted = false
        liveDisabledByServer = false
        reachedMaxDuration = false
        lastConfirmedAudioMs = 0
        liveReconnectAttempt = 0
        liveBufferedFrames.removeAll()
        liveBufferedBytes = 0
        hasRecoverableInterruption = false
        duration = 0
        normalizedPower = 0
        powerSamples = []
        activeLanguage = language
        activeConfiguration = configuration
        return generation
    }

    func beginLocalCapture(directoryURL: URL, generation currentGen: Int) throws {
        if Self.isUITestAudioMode {
            syntheticModeActive = true
            startUITestSyntheticRecording()
        } else {
            syntheticModeActive = false
            GeneratedMusicPlayback.shared.yieldAudioSession()
            try audioEngine.start(
                directoryURL: directoryURL,
                onLivePCM: { [weak self] pcm, offsetMs in
                    Task { @MainActor [weak self] in
                        self?.handleLivePCMFrame(pcm, audioOffsetMs: offsetMs, generation: currentGen)
                    }
                },
                onProgress: { [weak self] seconds, power in
                    Task { @MainActor [weak self] in
                        self?.handleProgressUpdate(seconds: seconds, power: power, generation: currentGen)
                    }
                },
                onRouteInterrupted: { [weak self] _ in
                    Task { @MainActor [weak self] in
                        guard let self, generation == currentGen, isRecording else { return }
                        isPaused = true
                        normalizedPower = 0
                        hasRecoverableInterruption = true
                        sendControlPayload("{\"type\":\"stream.pause\"}")
                    }
                },
                onError: { [weak self] message in
                    Task { @MainActor [weak self] in
                        guard let self, generation == currentGen else { return }
                        errorMessage = message
                    }
                }
            )
        }
        isRecording = true
        isPaused = false
        previousIdleTimerDisabled = UIApplication.shared.isIdleTimerDisabled
        UIApplication.shared.isIdleTimerDisabled = true
        scheduleInterruptionForUITestIfNeeded(generation: currentGen)
    }

    func handleProgressUpdate(seconds: Double, power: Float, generation currentGen: Int) {
        guard currentGen == generation, isRecording, !isPaused else { return }
        duration = seconds
        normalizedPower = power
        powerSamples.append(power)
        if powerSamples.count > 24 {
            powerSamples.removeFirst(powerSamples.count - 24)
        }
        if seconds >= Self.maxDurationSeconds {
            reachedMaxDuration = true
            if !syntheticModeActive {
                audioEngine.pause()
            }
            isPaused = true
            normalizedPower = 0
            sendControlPayload("{\"type\":\"stream.pause\"}")
            errorMessage = AppLocalization.resolve("单段录音已达 4 小时上限，请完成当前片段后继续录制下一段")
        }
    }

    func finalizeLocalCapture() -> CapturedNoteRecordingFile? {
        uiTestTimer?.invalidate()
        uiTestTimer = nil
        UIApplication.shared.isIdleTimerDisabled = previousIdleTimerDisabled
        isRecording = false
        isPaused = false
        normalizedPower = 0
        powerSamples = []

        if syntheticModeActive {
            syntheticModeActive = false
            let data = Self.spokenAudioForUITest() ?? CanonicalWav.silence(duration: max(duration, 1.2))
            let url = Self.recordingFileURL(extension: "wav")
            try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: url, options: .atomic)
            let secs = Double(max(0, data.count - CanonicalWav.headerSize)) / 32000.0
            return CapturedNoteRecordingFile(fileURL: url, fileName: "recording.wav", mimeType: "audio/wav", duration: secs)
        }

        guard let finished = audioEngine.finish() else { return nil }
        let fileName = finished.mimeType == "audio/mp4" ? "recording.m4a" : "recording.wav"
        return CapturedNoteRecordingFile(
            fileURL: finished.url,
            fileName: fileName,
            mimeType: finished.mimeType,
            duration: finished.duration
        )
    }

    func stopLocalCapture(deleteFile: Bool) {
        uiTestTimer?.invalidate()
        uiTestTimer = nil
        UIApplication.shared.isIdleTimerDisabled = previousIdleTimerDisabled
        if syntheticModeActive {
            syntheticModeActive = false
        } else if deleteFile {
            audioEngine.cancel()
        } else {
            _ = audioEngine.finish()
        }
        isRecording = false
        isPaused = false
        normalizedPower = 0
        powerSamples = []
        hasRecoverableInterruption = false
    }

    func resetState(preservingError: Bool = false) {
        activeNoteID = nil
        activeRecording = nil
        activeConfiguration = nil
        activeLanguage = nil
        pendingFinishFile = nil
        pendingFinishDurationMs = nil
        liveInterimText = ""
        liveSegments = []
        liveStreamingActive = false
        liveReconnecting = false
        liveInterrupted = false
        liveDisabledByServer = false
        reachedMaxDuration = false
        lastConfirmedAudioMs = 0
        liveReconnectAttempt = 0
        liveBufferedFrames.removeAll()
        liveBufferedBytes = 0
        duration = 0
        normalizedPower = 0
        powerSamples = []
        hasRecoverableInterruption = false
        if !preservingError {
            errorMessage = nil
        }
    }

    static func recordingsDirectoryURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appending(path: "xopc-note-recordings", directoryHint: .isDirectory)
    }

    static func recordingFileURL(extension ext: String) -> URL {
        recordingsDirectoryURL().appending(path: "xopc-note-\(UUID().uuidString).\(ext)")
    }

    nonisolated static func pruneStaleRecordingFiles(in directoryURL: URL) {
        let cutoff = Date().addingTimeInterval(-24 * 60 * 60)
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: directoryURL,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else { return }
        for url in entries {
            let modified = (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantFuture
            if modified < cutoff {
                try? FileManager.default.removeItem(at: url)
            }
        }
    }

    static var isUITestAudioMode: Bool {
        let env = ProcessInfo.processInfo.environment
        return env["XOPC_UI_TEST_SYNTHETIC_AUDIO"] == "1" || env["XOPC_UI_TEST_SPOKEN_AUDIO_BASE64"] != nil
    }

    static func spokenAudioForUITest() -> Data? {
        guard let encoded = ProcessInfo.processInfo.environment["XOPC_UI_TEST_SPOKEN_AUDIO_BASE64"],
              let source = Data(base64Encoded: encoded)
        else { return nil }
        return CanonicalWav.normalizedPCM16Mono(source)
    }

    func startUITestSyntheticRecording() {
        uiTestTimer?.invalidate()
        let startedAt = Date()
        uiTestTimer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, isRecording, !isPaused else { return }
                duration = Date().timeIntervalSince(startedAt)
                normalizedPower = 0.35
            }
        }
    }

    func scheduleInterruptionForUITestIfNeeded(generation currentGen: Int) {
        guard ProcessInfo.processInfo.environment["XOPC_UI_TEST_AUDIO_INTERRUPTION"] == "1" else { return }
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(500))
            guard let self, generation == currentGen, isRecording else { return }
            NotificationCenter.default.post(
                name: AVAudioSession.interruptionNotification,
                object: AVAudioSession.sharedInstance(),
                userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue]
            )
        }
    }
}
