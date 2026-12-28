import AVFAudio
import Foundation
import Observation
import SwiftUI
import UIKit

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

    var id: String {
        rawValue
    }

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

struct CapturedNoteRecordingFile: Sendable {
    let fileURL: URL
    let fileName: String
    let mimeType: String
    let duration: Double
}

/// Long-form streaming audio recorder built on `AVAudioEngine` + compressed AAC `.m4a` disk output.
///
/// Captures up to 4 hours in O(1) memory (~21.6 MB/hour at 48 kbps AAC-LC), simultaneously
/// converting live mic buffers to 16 kHz mono PCM16 frames for low-latency streaming STT and
/// smooth audio metering without polling the output file on disk.
private final class LongFormNoteAudioEngine: @unchecked Sendable {
    static let targetSampleRate: Double = 16_000
    /// 32 kbps AAC-LC at 16 kHz mono is universally supported by Apple's hardware AAC encoder
    /// (~14.4 MB/hour, ~57.6 MB for 4 hours) with crisp speech intelligibility.
    static let targetBitRate: Int = 32_000
    static let liveFrameMinBytes: Int = 6_400 // 200ms at 16 kHz PCM16 mono

    private let audioQueue = DispatchQueue(label: "ai.xopc.mobile.note-recording.engine", qos: .userInitiated)
    private let targetFormat: AVAudioFormat

    private var engine: AVAudioEngine?
    private var converter: AVAudioConverter?
    private var outputFile: AVAudioFile?
    private var outputURL: URL?
    private var outputMimeType: String = "audio/mp4"
    private var isRunning = false
    private var isPaused = false
    private var totalFramesWritten: Int64 = 0
    private var pendingLivePCM = Data()
    private var pendingLiveStartFrame: Int64 = 0
    private var lastMeterEmitUptime: TimeInterval = 0

    private var onLivePCM: (@Sendable (Data, Double) -> Void)?
    private var onProgress: (@Sendable (Double, Float) -> Void)?
    private var onRouteInterrupted: (@Sendable (String) -> Void)?
    private var onError: (@Sendable (String) -> Void)?

    init() {
        self.targetFormat = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: Self.targetSampleRate,
            channels: 1,
            interleaved: false
        )!
    }

    func start(
        directoryURL: URL,
        onLivePCM: @escaping @Sendable (Data, Double) -> Void,
        onProgress: @escaping @Sendable (Double, Float) -> Void,
        onRouteInterrupted: @escaping @Sendable (String) -> Void,
        onError: @escaping @Sendable (String) -> Void
    ) throws {
        try audioQueue.sync {
            try teardownLocked(removeFile: false)
            try Self.configureAudioSession()

            try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
            let (file, resolvedURL, resolvedMime) = try Self.createOutputFile(in: directoryURL)

            self.outputURL = resolvedURL
            self.outputMimeType = resolvedMime
            self.outputFile = file
            self.onLivePCM = onLivePCM
            self.onProgress = onProgress
            self.onRouteInterrupted = onRouteInterrupted
            self.onError = onError
            self.totalFramesWritten = 0
            self.pendingLivePCM.removeAll(keepingCapacity: true)
            self.pendingLiveStartFrame = 0
            self.isPaused = false
            self.isRunning = true

            do {
                try startEngineGraphLocked()
            } catch {
                try? teardownLocked(removeFile: true)
                throw error
            }
        }
    }

    private static func createOutputFile(in directoryURL: URL) throws -> (AVAudioFile, URL, String) {
        let baseName = "xopc-note-\(UUID().uuidString)"
        let m4aURL = directoryURL.appending(path: "\(baseName).m4a")
        let aacCandidates: [[String: Any]] = [
            [
                AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                AVSampleRateKey: targetSampleRate,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: targetBitRate,
                AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue
            ],
            [
                AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                AVSampleRateKey: 24_000,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 48_000,
                AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue
            ]
        ]
        for settings in aacCandidates {
            try? FileManager.default.removeItem(at: m4aURL)
            if let file = try? AVAudioFile(
                forWriting: m4aURL,
                settings: settings,
                commonFormat: .pcmFormatFloat32,
                interleaved: false
            ) {
                return (file, m4aURL, "audio/mp4")
            }
        }
        try? FileManager.default.removeItem(at: m4aURL)
        let wavURL = directoryURL.appending(path: "\(baseName).wav")
        let wavSettings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatLinearPCM),
            AVSampleRateKey: targetSampleRate,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsFloatKey: false
        ]
        let wavFile = try AVAudioFile(
            forWriting: wavURL,
            settings: wavSettings,
            commonFormat: .pcmFormatFloat32,
            interleaved: false
        )
        return (wavFile, wavURL, "audio/wav")
    }

    func pause() {
        audioQueue.sync {
            guard isRunning, !isPaused else { return }
            isPaused = true
            flushPendingLivePCMLocked()
            engine?.pause()
        }
    }

    func resume() throws {
        try audioQueue.sync {
            guard isRunning, isPaused else { return }
            try Self.configureAudioSession()
            isPaused = false
            if let engine {
                if !engine.isRunning {
                    do {
                        try engine.start()
                    } catch {
                        try rebuildEngineGraphLocked()
                    }
                }
            } else {
                try rebuildEngineGraphLocked()
            }
        }
    }

    func handleRouteChange() {
        audioQueue.async { [weak self] in
            guard let self, self.isRunning, !self.isPaused else { return }
            do {
                try Self.configureAudioSession()
                try self.rebuildEngineGraphLocked()
            } catch {
                self.isPaused = true
                self.flushPendingLivePCMLocked()
                self.engine?.pause()
                self.onRouteInterrupted?(error.localizedDescription)
            }
        }
    }

    func finish() -> (url: URL, mimeType: String, duration: Double)? {
        audioQueue.sync {
            guard let url = outputURL else { return nil }
            flushPendingLivePCMLocked()
            let duration = Double(totalFramesWritten) / Self.targetSampleRate
            let mimeType = outputMimeType
            try? teardownLocked(removeFile: false)
            return (url, mimeType, duration)
        }
    }

    func cancel() {
        audioQueue.sync {
            try? teardownLocked(removeFile: true)
        }
    }

    private static func configureAudioSession() throws {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(
                .playAndRecord,
                mode: .default,
                options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP]
            )
        } catch {
            try session.setCategory(.record, mode: .default)
        }
        try session.setActive(true)
    }

    private func startEngineGraphLocked() throws {
        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        let inputFormat = inputNode.outputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
            throw GatewayClientError.server("音频输入设备暂不可用，请重试")
        }
        guard let converter = AVAudioConverter(from: inputFormat, to: targetFormat) else {
            throw GatewayClientError.server("无法初始化音频格式转换器")
        }
        self.engine = engine
        self.converter = converter

        inputNode.installTap(onBus: 0, bufferSize: 4096, format: inputFormat) { [weak self] buffer, _ in
            guard let self else { return }
            // Copy input buffer immediately before returning to CoreAudio real-time thread.
            guard let copied = Self.copyPCMBuffer(buffer) else { return }
            self.audioQueue.async { [weak self] in
                self?.processInputBufferLocked(copied)
            }
        }

        engine.prepare()
        try engine.start()
    }

    private func rebuildEngineGraphLocked() throws {
        if let existing = engine {
            existing.inputNode.removeTap(onBus: 0)
            existing.stop()
            engine = nil
        }
        converter = nil
        try startEngineGraphLocked()
    }

    private func teardownLocked(removeFile: Bool) throws {
        isRunning = false
        isPaused = false
        if let existing = engine {
            existing.inputNode.removeTap(onBus: 0)
            existing.stop()
            engine = nil
        }
        converter = nil
        // Closing AVAudioFile finalizes the M4A container atom cleanly.
        outputFile = nil
        let existingURL = outputURL
        outputURL = nil
        pendingLivePCM.removeAll(keepingCapacity: false)
        onLivePCM = nil
        onProgress = nil
        onRouteInterrupted = nil
        onError = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        if removeFile, let existingURL {
            try? FileManager.default.removeItem(at: existingURL)
        }
    }

    private func processInputBufferLocked(_ inputBuffer: AVAudioPCMBuffer) {
        guard isRunning, !isPaused, let converter, let outputFile else { return }
        let ratio = targetFormat.sampleRate / max(1, inputBuffer.format.sampleRate)
        let capacity = max(256, AVAudioFrameCount(ceil(Double(inputBuffer.frameLength) * ratio)) + 64)
        guard let converted = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }

        var conversionError: NSError?
        var supplied = false
        let status = converter.convert(to: converted, error: &conversionError) { _, outStatus in
            if supplied {
                outStatus.pointee = .noDataNow
                return nil
            }
            supplied = true
            outStatus.pointee = .haveData
            return inputBuffer
        }
        if status == .error || conversionError != nil {
            return
        }
        let frameCount = Int(converted.frameLength)
        guard frameCount > 0, let channelData = converted.floatChannelData?[0] else { return }

        do {
            try outputFile.write(from: converted)
        } catch {
            onError?(error.localizedDescription)
            return
        }

        let startFrame = totalFramesWritten
        totalFramesWritten += Int64(frameCount)

        if pendingLivePCM.isEmpty {
            pendingLiveStartFrame = startFrame
        }

        var sumSquares: Double = 0
        var pcmBytes = Data(capacity: frameCount * 2)
        for index in 0 ..< frameCount {
            let sample = max(-1.0, min(1.0, channelData[index]))
            sumSquares += Double(sample * sample)
            let scaled = sample < 0 ? sample * 32768.0 : sample * 32767.0
            let int16Sample = Int16(max(-32768.0, min(32767.0, scaled.rounded())))
            var le = int16Sample.littleEndian
            withUnsafeBytes(of: &le) { pcmBytes.append(contentsOf: $0) }
        }

        pendingLivePCM.append(pcmBytes)
        if pendingLivePCM.count >= Self.liveFrameMinBytes {
            flushPendingLivePCMLocked()
        }

        let now = ProcessInfo.processInfo.systemUptime
        if now - lastMeterEmitUptime >= 0.08 {
            lastMeterEmitUptime = now
            let rms = sqrt(sumSquares / Double(frameCount))
            let db = rms > 1e-6 ? 20.0 * log10(rms) : -60.0
            let normalized = Float(max(0.08, min(1.0, (db + 52.0) / 48.0)))
            let duration = Double(totalFramesWritten) / Self.targetSampleRate
            onProgress?(duration, normalized)
        }
    }

    private func flushPendingLivePCMLocked() {
        guard !pendingLivePCM.isEmpty else { return }
        let chunk = pendingLivePCM
        let offsetMs = (Double(pendingLiveStartFrame) / Self.targetSampleRate) * 1000.0
        pendingLivePCM.removeAll(keepingCapacity: true)
        pendingLiveStartFrame = totalFramesWritten
        onLivePCM?(chunk, offsetMs)
    }

    private static func copyPCMBuffer(_ source: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let copy = AVAudioPCMBuffer(pcmFormat: source.format, frameCapacity: source.frameLength) else {
            return nil
        }
        copy.frameLength = source.frameLength
        let srcList = UnsafeMutableAudioBufferListPointer(source.mutableAudioBufferList)
        let dstList = UnsafeMutableAudioBufferListPointer(copy.mutableAudioBufferList)
        for idx in 0 ..< min(srcList.count, dstList.count) {
            if let srcData = srcList[idx].mData, let dstData = dstList[idx].mData {
                memcpy(dstData, srcData, Int(min(srcList[idx].mDataByteSize, dstList[idx].mDataByteSize)))
            }
        }
        return copy
    }
}

@MainActor
@Observable
final class NoteRecordingCaptureController {
    /// Max single-clip recording duration: 4 hours (~86 MB at 48 kbps AAC).
    static let maxDurationSeconds: TimeInterval = 4 * 60 * 60
    private static let maxBufferedLiveBytes: Int = 16_000 * 2 * 4 // 4s ring buffer during WS reconnect

    private let audioEngine = LongFormNoteAudioEngine()

    private(set) var activeNoteID: String?
    private(set) var activeRecording: NoteRecording?
    private(set) var isStarting = false
    private(set) var isRecording = false
    private(set) var isPaused = false
    private(set) var isFinishing = false
    private(set) var isMicrophonePermissionDenied = false
    private(set) var hasRecoverableInterruption = false
    private(set) var duration: Double = 0
    private(set) var normalizedPower: Float = 0
    private(set) var powerSamples: [Float] = []
    private(set) var liveInterimText = ""
    private(set) var liveSegments: [NoteRecordingSegment] = []
    private(set) var liveStreamingActive = false
    private(set) var liveReconnecting = false
    private(set) var errorMessage: String?

    private var activeConfiguration: GatewayConfiguration?
    private var activeLanguage: String?
    private var pendingFinishFile: CapturedNoteRecordingFile?
    private var pendingFinishDurationMs: Int64?
    private var liveInterrupted = false
    private var liveDisabledByServer = false
    private var reachedMaxDuration = false
    private var lastConfirmedAudioMs: Double = 0

    private var liveSocket: URLSessionWebSocketTask?
    private var liveReceiveTask: Task<Void, Never>?
    private var liveSendTask: Task<Void, Never>?
    private var liveHeartbeatTask: Task<Void, Never>?
    private var liveReconnectTask: Task<Void, Never>?
    private var liveReconnectAttempt = 0
    private var liveBufferedFrames: [(audioOffsetMs: Double, pcm: Data)] = []
    private var liveBufferedBytes = 0
    private var liveCommittedContinuation: CheckedContinuation<Void, Never>?
    private var uiTestTimer: Timer?
    private var syntheticModeActive = false
    private var previousIdleTimerDisabled = false
    private var generation = 0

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
        generation += 1
        let currentGen = generation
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
                            guard let self, self.generation == currentGen, self.isRecording else { return }
                            self.isPaused = true
                            self.normalizedPower = 0
                            self.hasRecoverableInterruption = true
                            self.sendControlPayload("{\"type\":\"stream.pause\"}")
                        }
                    },
                    onError: { [weak self] message in
                        Task { @MainActor [weak self] in
                            guard let self, self.generation == currentGen else { return }
                            self.errorMessage = message
                        }
                    }
                )
            }
            isRecording = true
            isPaused = false
            previousIdleTimerDisabled = UIApplication.shared.isIdleTimerDisabled
            UIApplication.shared.isIdleTimerDisabled = true
            scheduleInterruptionForUITestIfNeeded(generation: currentGen)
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
            startLiveStreaming(configuration: configuration, noteID: noteID, recordingID: created.id, language: language, generation: currentGen)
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
        let transcriptText = segments.isEmpty
            ? nil
            : segments.map(\.text).joined(separator: "\n")

        do {
            let finished = try await GatewayClient(configuration: configuration).finishNoteRecording(
                noteID: noteID,
                recordingID: recording.id,
                audioFileURL: capturedFile?.fileURL,
                fileName: capturedFile?.fileName,
                mimeType: capturedFile?.mimeType,
                durationMs: durationMs,
                transcriptText: transcriptText,
                language: activeLanguage,
                segments: segments.isEmpty ? nil : segments,
                liveInterrupted: liveInterrupted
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

    private func handleProgressUpdate(seconds: Double, power: Float, generation currentGen: Int) {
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

    private func finalizeLocalCapture() -> CapturedNoteRecordingFile? {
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

    private func stopLocalCapture(deleteFile: Bool) {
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

    private func resetState(preservingError: Bool = false) {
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

    private static func recordingsDirectoryURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appending(path: "xopc-note-recordings", directoryHint: .isDirectory)
    }

    private static func recordingFileURL(extension ext: String) -> URL {
        recordingsDirectoryURL().appending(path: "xopc-note-\(UUID().uuidString).\(ext)")
    }

    private nonisolated static func pruneStaleRecordingFiles(in directoryURL: URL) {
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

    private static var isUITestAudioMode: Bool {
        let env = ProcessInfo.processInfo.environment
        return env["XOPC_UI_TEST_SYNTHETIC_AUDIO"] == "1" || env["XOPC_UI_TEST_SPOKEN_AUDIO_BASE64"] != nil
    }

    private static func spokenAudioForUITest() -> Data? {
        guard let encoded = ProcessInfo.processInfo.environment["XOPC_UI_TEST_SPOKEN_AUDIO_BASE64"],
              let source = Data(base64Encoded: encoded)
        else { return nil }
        return CanonicalWav.normalizedPCM16Mono(source)
    }

    private func startUITestSyntheticRecording() {
        uiTestTimer?.invalidate()
        let startedAt = Date()
        uiTestTimer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.isRecording, !self.isPaused else { return }
                self.duration = Date().timeIntervalSince(startedAt)
                self.normalizedPower = 0.35
            }
        }
    }

    private func scheduleInterruptionForUITestIfNeeded(generation currentGen: Int) {
        guard ProcessInfo.processInfo.environment["XOPC_UI_TEST_AUDIO_INTERRUPTION"] == "1" else { return }
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(500))
            guard let self, self.generation == currentGen, self.isRecording else { return }
            NotificationCenter.default.post(
                name: AVAudioSession.interruptionNotification,
                object: AVAudioSession.sharedInstance(),
                userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue]
            )
        }
    }
}

extension NoteRecordingCaptureController {
    private func handleLivePCMFrame(_ pcm: Data, audioOffsetMs: Double, generation currentGen: Int) {
        guard currentGen == generation, isRecording, !isPaused, !liveDisabledByServer else { return }
        // Enqueue into a bounded FIFO ring buffer and drain serially on a single Task to guarantee
        // strict chronological frame order and bounded memory under slow networks.
        liveBufferedFrames.append((audioOffsetMs: audioOffsetMs, pcm: pcm))
        liveBufferedBytes += pcm.count
        while liveBufferedBytes > Self.maxBufferedLiveBytes, liveBufferedFrames.count > 1 {
            let dropped = liveBufferedFrames.removeFirst()
            liveBufferedBytes -= dropped.pcm.count
        }
        drainLiveSendQueue(generation: currentGen)
    }

    private func drainLiveSendQueue(generation currentGen: Int) {
        guard liveSendTask == nil,
              liveStreamingActive,
              let socket = liveSocket,
              !liveBufferedFrames.isEmpty
        else { return }
        liveSendTask = Task { [weak self] in
            defer { self?.liveSendTask = nil }
            while !Task.isCancelled {
                guard let self,
                      currentGen == self.generation,
                      self.liveStreamingActive,
                      self.liveSocket === socket,
                      !self.liveBufferedFrames.isEmpty
                else { return }
                let item = self.liveBufferedFrames.removeFirst()
                self.liveBufferedBytes = max(0, self.liveBufferedBytes - item.pcm.count)
                let frame = NoteRecordingLiveFrameCodec.encodePCM16Frame(
                    audioOffsetMs: item.audioOffsetMs,
                    pcm16: item.pcm
                )
                do {
                    try await socket.send(.data(frame))
                } catch {
                    self.liveBufferedFrames.insert(item, at: 0)
                    self.liveBufferedBytes += item.pcm.count
                    self.handleLiveSocketFailure(socket: socket, generation: currentGen)
                    return
                }
            }
        }
    }

    private func startLiveStreaming(
        configuration: GatewayConfiguration,
        noteID: String,
        recordingID: String,
        language: String?,
        generation currentGen: Int
    ) {
        teardownSocketOnly()
        liveReceiveTask = Task { [weak self] in
            guard let self else { return }
            do {
                let client = GatewayClient(configuration: configuration)
                let ticket = try await client.issueNoteRecordingStreamTicket(
                    noteID: noteID,
                    recordingID: recordingID,
                    language: language
                )
                guard !Task.isCancelled, currentGen == self.generation, self.activeRecording?.id == recordingID else { return }
                guard ticket.capabilities.streaming else {
                    self.liveDisabledByServer = true
                    self.liveStreamingActive = false
                    self.liveReconnecting = false
                    return
                }
                let request = try await client.makeNoteRecordingLiveWebSocketRequest(ticket: ticket)
                let socket = client.session.webSocketTask(with: request)
                self.liveSocket = socket
                socket.resume()

                let nextSequence = (self.liveSegments.map(\.sequence).max() ?? -1) + 1
                var startPayload: [String: Any] = [
                    "type": "session.start",
                    "tracks": ["mix"],
                    "nextSequence": nextSequence,
                    "resumeFromAudioMs": Int64(max(0, self.lastConfirmedAudioMs))
                ]
                if let language, !language.isEmpty {
                    startPayload["language"] = language
                }
                let startData = try JSONSerialization.data(withJSONObject: startPayload)
                if let startText = String(data: startData, encoding: .utf8) {
                    try await socket.send(.string(startText))
                }

                self.startLiveHeartbeat(socket: socket, generation: currentGen)

                while !Task.isCancelled, self.liveSocket === socket, currentGen == self.generation {
                    let message = try await socket.receive()
                    if case let .string(text) = message {
                        self.handleLiveServerMessage(text, socket: socket, generation: currentGen)
                    }
                }
            } catch {
                self.handleLiveSocketFailure(socket: self.liveSocket, generation: currentGen)
            }
            self.resumeCommitWaiterIfNeeded()
        }
    }

    private func startLiveHeartbeat(socket: URLSessionWebSocketTask, generation currentGen: Int) {
        liveHeartbeatTask?.cancel()
        liveHeartbeatTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                guard let self, currentGen == self.generation, self.liveSocket === socket else { return }
                let ts = Int64(Date().timeIntervalSince1970 * 1000)
                do {
                    try await socket.send(.string("{\"type\":\"ping\",\"ts\":\(ts)}"))
                } catch {
                    self.handleLiveSocketFailure(socket: socket, generation: currentGen)
                    return
                }
            }
        }
    }

    private func handleLiveServerMessage(_ text: String, socket: URLSessionWebSocketTask, generation currentGen: Int) {
        guard let data = text.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = json["type"] as? String
        else { return }
        switch type {
        case "ready":
            liveStreamingActive = true
            liveReconnecting = false
            liveReconnectAttempt = 0
            if isPaused {
                sendControlPayload("{\"type\":\"stream.pause\"}")
            } else {
                drainLiveSendQueue(generation: currentGen)
            }
        case "pong":
            if let confirmed = json["confirmedAudioMs"] as? Double, confirmed.isFinite {
                lastConfirmedAudioMs = max(lastConfirmedAudioMs, confirmed)
            }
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
                lastConfirmedAudioMs = max(lastConfirmedAudioMs, Double(segment.endedAtMs))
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
            liveInterrupted = true
            handleLiveSocketFailure(socket: socket, generation: currentGen)
        default:
            break
        }
    }

    private func handleLiveSocketFailure(socket: URLSessionWebSocketTask?, generation currentGen: Int) {
        guard currentGen == generation else { return }
        if let socket, let current = liveSocket, current !== socket {
            return
        }
        teardownSocketOnly()
        liveStreamingActive = false
        guard isRecording, !isFinishing, !liveDisabledByServer else {
            liveReconnecting = false
            return
        }
        liveInterrupted = true
        scheduleLiveReconnect(generation: currentGen)
    }

    private func scheduleLiveReconnect(generation currentGen: Int) {
        guard liveReconnectTask == nil,
              let config = activeConfiguration,
              let noteID = activeNoteID,
              let recordingID = activeRecording?.id
        else { return }
        let language = activeLanguage
        liveReconnectAttempt += 1
        let delaySeconds = min(15.0, pow(2.0, Double(min(liveReconnectAttempt - 1, 4))))
        liveReconnecting = true
        liveReconnectTask = Task { [weak self] in
            defer { self?.liveReconnectTask = nil }
            try? await Task.sleep(for: .seconds(delaySeconds))
            guard !Task.isCancelled, let self,
                  currentGen == self.generation,
                  self.isRecording, !self.isFinishing, !self.liveDisabledByServer
            else { return }
            self.startLiveStreaming(
                configuration: config,
                noteID: noteID,
                recordingID: recordingID,
                language: language,
                generation: currentGen
            )
        }
    }

    private func sendControlPayload(_ payload: String) {
        guard let socket = liveSocket, liveStreamingActive else { return }
        Task {
            try? await socket.send(.string(payload))
        }
    }

    private func commitAndCloseLiveStream() async {
        liveReconnectTask?.cancel()
        liveReconnectTask = nil
        liveReconnecting = false
        guard let socket = liveSocket, liveStreamingActive else {
            teardownLiveStream()
            return
        }
        try? await socket.send(.string("{\"type\":\"session.commit\"}"))
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            liveCommittedContinuation = continuation
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(1500))
                self?.resumeCommitWaiterIfNeeded()
            }
        }
        teardownLiveStream()
    }

    private func resumeCommitWaiterIfNeeded() {
        liveCommittedContinuation?.resume()
        liveCommittedContinuation = nil
    }

    private func teardownSocketOnly() {
        liveSendTask?.cancel()
        liveSendTask = nil
        liveHeartbeatTask?.cancel()
        liveHeartbeatTask = nil
        liveReceiveTask?.cancel()
        liveReceiveTask = nil
        liveSocket?.cancel(with: .normalClosure, reason: nil)
        liveSocket = nil
    }

    private func teardownLiveStream() {
        resumeCommitWaiterIfNeeded()
        liveReconnectTask?.cancel()
        liveReconnectTask = nil
        teardownSocketOnly()
        liveStreamingActive = false
        liveReconnecting = false
        liveBufferedFrames.removeAll()
        liveBufferedBytes = 0
    }
}
