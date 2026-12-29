import AVFAudio
import Foundation

/// Long-form streaming audio recorder built on `AVAudioEngine` + compressed AAC `.m4a` disk output.
///
/// Captures up to 4 hours in O(1) memory (~21.6 MB/hour at 48 kbps AAC-LC), simultaneously
/// converting live mic buffers to 16 kHz mono PCM16 frames for low-latency streaming STT and
/// smooth audio metering without polling the output file on disk.
final class LongFormNoteAudioEngine: @unchecked Sendable {
    struct OutputFileDescriptor {
        let file: AVAudioFile
        let url: URL
        let mimeType: String
    }

    struct FinishedAudioCapture: Sendable {
        let url: URL
        let mimeType: String
        let duration: Double
    }

    static let targetSampleRate: Double = 16000
    /// 32 kbps AAC-LC at 16 kHz mono is universally supported by Apple's hardware AAC encoder
    /// (~14.4 MB/hour, ~57.6 MB for 4 hours) with crisp speech intelligibility.
    static let targetBitRate: Int = 32000
    static let liveFrameMinBytes: Int = 6400 // 200ms at 16 kHz PCM16 mono

    let audioQueue = DispatchQueue(label: "ai.xopc.mobile.note-recording.engine", qos: .userInitiated)
    let targetFormat: AVAudioFormat

    var engine: AVAudioEngine?
    var converter: AVAudioConverter?
    var outputFile: AVAudioFile?
    var outputURL: URL?
    var outputMimeType: String = "audio/mp4"
    var isRunning = false
    var isPaused = false
    var totalFramesWritten: Int64 = 0
    var pendingLivePCM = Data()
    var pendingLiveStartFrame: Int64 = 0
    var lastMeterEmitUptime: TimeInterval = 0

    var onLivePCM: (@Sendable (Data, Double) -> Void)?
    var onProgress: (@Sendable (Double, Float) -> Void)?
    var onRouteInterrupted: (@Sendable (String) -> Void)?
    var onError: (@Sendable (String) -> Void)?

    init() {
        targetFormat = AVAudioFormat(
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
            let descriptor = try Self.createOutputFile(in: directoryURL)

            outputURL = descriptor.url
            outputMimeType = descriptor.mimeType
            outputFile = descriptor.file
            self.onLivePCM = onLivePCM
            self.onProgress = onProgress
            self.onRouteInterrupted = onRouteInterrupted
            self.onError = onError
            totalFramesWritten = 0
            pendingLivePCM.removeAll(keepingCapacity: true)
            pendingLiveStartFrame = 0
            isPaused = false
            isRunning = true

            do {
                try startEngineGraphLocked()
            } catch {
                try? teardownLocked(removeFile: true)
                throw error
            }
        }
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
            guard let self, isRunning, !isPaused else { return }
            do {
                try Self.configureAudioSession()
                try rebuildEngineGraphLocked()
            } catch {
                isPaused = true
                flushPendingLivePCMLocked()
                engine?.pause()
                onRouteInterrupted?(error.localizedDescription)
            }
        }
    }

    func finish() -> FinishedAudioCapture? {
        audioQueue.sync {
            guard let url = outputURL else { return nil }
            flushPendingLivePCMLocked()
            let duration = Double(totalFramesWritten) / Self.targetSampleRate
            let mimeType = outputMimeType
            try? teardownLocked(removeFile: false)
            return FinishedAudioCapture(url: url, mimeType: mimeType, duration: duration)
        }
    }

    func cancel() {
        audioQueue.sync {
            try? teardownLocked(removeFile: true)
        }
    }
}

extension LongFormNoteAudioEngine {
    static func createOutputFile(in directoryURL: URL) throws -> OutputFileDescriptor {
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
                AVSampleRateKey: 24000,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 48000,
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
                return OutputFileDescriptor(file: file, url: m4aURL, mimeType: "audio/mp4")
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
        return OutputFileDescriptor(file: wavFile, url: wavURL, mimeType: "audio/wav")
    }

    static func configureAudioSession() throws {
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

    func startEngineGraphLocked() throws {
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
            audioQueue.async { [weak self] in
                self?.processInputBufferLocked(copied)
            }
        }

        engine.prepare()
        try engine.start()
    }

    func rebuildEngineGraphLocked() throws {
        if let existing = engine {
            existing.inputNode.removeTap(onBus: 0)
            existing.stop()
            engine = nil
        }
        converter = nil
        try startEngineGraphLocked()
    }

    func teardownLocked(removeFile: Bool) throws {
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

    func processInputBufferLocked(_ inputBuffer: AVAudioPCMBuffer) {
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
        guard status != .error, conversionError == nil else { return }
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

        let (pcmBytes, sumSquares) = Self.convertFloatSamplesToPCM16(channelData, frameCount: frameCount)
        pendingLivePCM.append(pcmBytes)
        if pendingLivePCM.count >= Self.liveFrameMinBytes {
            flushPendingLivePCMLocked()
        }
        emitMeterProgressIfDueLocked(sumSquares: sumSquares, frameCount: frameCount)
    }

    private static func convertFloatSamplesToPCM16(
        _ channelData: UnsafeMutablePointer<Float>,
        frameCount: Int
    ) -> (Data, Double) {
        var sumSquares: Double = 0
        var pcmBytes = Data(capacity: frameCount * 2)
        for index in 0 ..< frameCount {
            let sample = max(-1.0, min(1.0, channelData[index]))
            sumSquares += Double(sample * sample)
            let scaled = sample < 0 ? sample * 32768.0 : sample * 32767.0
            let int16Sample = Int16(max(-32768.0, min(32767.0, scaled.rounded())))
            var littleEndian = int16Sample.littleEndian
            withUnsafeBytes(of: &littleEndian) { pcmBytes.append(contentsOf: $0) }
        }
        return (pcmBytes, sumSquares)
    }

    private func emitMeterProgressIfDueLocked(sumSquares: Double, frameCount: Int) {
        let now = ProcessInfo.processInfo.systemUptime
        guard now - lastMeterEmitUptime >= 0.08 else { return }
        lastMeterEmitUptime = now
        let rms = sqrt(sumSquares / Double(frameCount))
        let decibels = rms > 1e-6 ? 20.0 * log10(rms) : -60.0
        let normalized = Float(max(0.08, min(1.0, (decibels + 52.0) / 48.0)))
        let duration = Double(totalFramesWritten) / Self.targetSampleRate
        onProgress?(duration, normalized)
    }

    func flushPendingLivePCMLocked() {
        guard !pendingLivePCM.isEmpty else { return }
        let chunk = pendingLivePCM
        let offsetMs = (Double(pendingLiveStartFrame) / Self.targetSampleRate) * 1000.0
        pendingLivePCM.removeAll(keepingCapacity: true)
        pendingLiveStartFrame = totalFramesWritten
        onLivePCM?(chunk, offsetMs)
    }

    static func copyPCMBuffer(_ source: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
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
