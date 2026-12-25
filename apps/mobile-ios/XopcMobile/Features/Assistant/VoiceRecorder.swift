import AVFoundation
import Observation
import SwiftUI
import UIKit

@MainActor
@Observable
final class VoiceRecorder: NSObject, AVAudioRecorderDelegate {
    private(set) var isRecording = false
    private(set) var isPaused = false
    private(set) var isMicrophonePermissionDenied = false
    private(set) var hasRecoverableInterruption = false
    private(set) var duration = 0.0
    private(set) var normalizedPower: Float = 0
    private(set) var powerSamples: [Float] = []
    private(set) var errorMessage: String?

    private var recorder: AVAudioRecorder?
    private var timer: Timer?
    private var fileURL: URL?
    private var generation = 0

    var activeRecordingFileURL: URL? {
        fileURL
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

    func start(
        maxDuration: TimeInterval = 120,
        requestPermission: () async -> Bool = { await AVAudioApplication.requestRecordPermission() }
    ) async {
        generation += 1
        let current = generation
        errorMessage = nil
        let allowed = await requestPermission()
        guard current == generation, !Task.isCancelled else { return }
        guard allowed else {
            isMicrophonePermissionDenied = true
            errorMessage = "未获得麦克风权限，请在系统设置中允许访问。"
            return
        }
        isMicrophonePermissionDenied = false
        hasRecoverableInterruption = false
        do {
            GeneratedMusicPlayback.shared.yieldAudioSession()
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .default)
            try session.setActive(true)
            let url = FileManager.default.temporaryDirectory
                .appending(path: "xopc-voice-\(UUID().uuidString).wav")
            let recorder = try AVAudioRecorder(url: url, settings: [
                AVFormatIDKey: Int(kAudioFormatLinearPCM),
                AVSampleRateKey: 16000,
                AVNumberOfChannelsKey: 1,
                AVLinearPCMBitDepthKey: 16,
                AVLinearPCMIsBigEndianKey: false,
                AVLinearPCMIsFloatKey: false
            ])
            recorder.delegate = self
            recorder.isMeteringEnabled = true
            guard recorder.record() else { throw GatewayClientError.invalidResponse }
            self.recorder = recorder
            fileURL = url
            isRecording = true
            isPaused = false
            duration = 0
            normalizedPower = 0
            powerSamples = []
            errorMessage = nil
            startDurationTimer(for: recorder, maxDuration: maxDuration)
            scheduleInterruptionForUITest()
        } catch {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            errorMessage = error.localizedDescription
        }
    }

    private func startDurationTimer(for recorder: AVAudioRecorder, maxDuration: TimeInterval) {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 0.06, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.recorder === recorder, self.isRecording, !self.isPaused else { return }
                self.duration = recorder.currentTime
                recorder.updateMeters()
                let decibels = recorder.averagePower(forChannel: 0)
                let normalized = max(0.08, min(1.0, (decibels + 52.0) / 48.0))
                self.normalizedPower = normalized
                self.powerSamples.append(normalized)
                if self.powerSamples.count > 24 {
                    self.powerSamples.removeFirst(self.powerSamples.count - 24)
                }
                if recorder.currentTime >= maxDuration {
                    recorder.pause()
                    self.isPaused = true
                    self.errorMessage = maxDuration <= 120
                        ? AppLocalization.resolve("录音最长 120 秒，请完成录制")
                        : AppLocalization.resolve("单段录音已达上限，请完成当前片段后继续录制下一段")
                    self.timer?.invalidate()
                    self.timer = nil
                }
            }
        }
    }

    func togglePause() {
        dismissError()
        guard let recorder else { return }
        if isPaused {
            recorder.record()
            hasRecoverableInterruption = false
        } else {
            recorder.pause()
        }
        isPaused.toggle()
    }

    func finishRecording(retainSource: Bool = false) -> RecordedAudio? {
        stopCapture()
        guard let fileURL, let recordedData = try? Data(contentsOf: fileURL) else {
            errorMessage = "无法读取录音文件"
            return nil
        }
        let data = spokenAudioForUITest()
            ?? CanonicalWav.normalizedPCM16Mono(recordedData)
            ?? syntheticAudioForUITest()
        guard let data else {
            errorMessage = "录音未包含可用音频"
            return nil
        }
        if !retainSource {
            try? FileManager.default.removeItem(at: fileURL)
            self.fileURL = nil
        }
        return RecordedAudio(
            data: data,
            fileName: "语音消息.wav",
            mimeType: "audio/wav",
            duration: Double(data.count - CanonicalWav.headerSize) / 32000
        )
    }

    func dismissError() {
        errorMessage = nil
    }

    func cancel() {
        generation += 1
        dismissError()
        isMicrophonePermissionDenied = false
        stopCapture()
        if let fileURL {
            try? FileManager.default.removeItem(at: fileURL)
            self.fileURL = nil
        }
        isRecording = false
        isPaused = false
        hasRecoverableInterruption = false
    }

    private func stopCapture() {
        let hadRecorder = recorder != nil
        recorder?.stop()
        recorder = nil
        timer?.invalidate()
        timer = nil
        isRecording = false
        normalizedPower = 0
        powerSamples = []
        if hadRecorder {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    func handleAudioInterruption(_ notification: Notification) {
        guard isRecording, !isPaused,
              let rawType = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              rawType == AVAudioSession.InterruptionType.began.rawValue
        else { return }
        recorder?.pause()
        isPaused = true
        hasRecoverableInterruption = true
    }

    private func syntheticAudioForUITest() -> Data? {
        guard ProcessInfo.processInfo.environment["XOPC_UI_TEST_SYNTHETIC_AUDIO"] == "1" else { return nil }
        return CanonicalWav.silence(duration: max(duration, 1.2))
    }

    private func spokenAudioForUITest() -> Data? {
        guard let encoded = ProcessInfo.processInfo.environment["XOPC_UI_TEST_SPOKEN_AUDIO_BASE64"],
              let source = Data(base64Encoded: encoded)
        else { return nil }
        return CanonicalWav.normalizedPCM16Mono(source)
    }

    private func scheduleInterruptionForUITest() {
        guard ProcessInfo.processInfo.environment["XOPC_UI_TEST_AUDIO_INTERRUPTION"] == "1" else { return }
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(500))
            guard self?.isRecording == true else { return }
            NotificationCenter.default.post(
                name: AVAudioSession.interruptionNotification,
                object: AVAudioSession.sharedInstance(),
                userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue]
            )
        }
    }
}

struct MicrophonePermissionSettingsButton: View {
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button {
            guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
            openURL(url)
        } label: {
            Label("打开设置", systemImage: "gearshape")
        }
        .buttonStyle(.bordered)
        .accessibilityIdentifier("voice-open-settings")
    }
}

struct RecordedAudio: Sendable {
    let data: Data
    let fileName: String
    let mimeType: String
    let duration: Double
}

enum CanonicalWav {
    static let headerSize = 44

    static func normalizedPCM16Mono(_ source: Data) -> Data? {
        guard source.ascii(at: 0, count: 4) == "RIFF",
              source.ascii(at: 8, count: 4) == "WAVE"
        else { return nil }

        var offset = 12
        var validFormat = false
        var samples: Data?
        while offset + 8 <= source.count {
            guard let chunkSize = source.uint32LE(at: offset + 4) else { return nil }
            let size = Int(chunkSize)
            let contentOffset = offset + 8
            guard contentOffset + size <= source.count else { return nil }
            switch source.ascii(at: offset, count: 4) {
            case "fmt ":
                validFormat = source.uint16LE(at: contentOffset) == 1
                    && source.uint16LE(at: contentOffset + 2) == 1
                    && source.uint32LE(at: contentOffset + 4) == 16000
                    && source.uint16LE(at: contentOffset + 14) == 16
            case "data":
                samples = source.subdata(in: contentOffset ..< contentOffset + size)
            default:
                break
            }
            offset = contentOffset + size + size % 2
        }
        guard validFormat, let samples, !samples.isEmpty, samples.count.isMultiple(of: 2) else { return nil }

        return data(samples: samples)
    }

    static func silence(duration: TimeInterval) -> Data {
        let safeDuration = duration.isFinite ? max(0, min(duration, 600)) : 0
        return data(samples: Data(repeating: 0, count: Int(safeDuration * 16000) * 2))
    }

    private static func data(samples: Data) -> Data {
        var output = Data("RIFF".utf8)
        output.appendUInt32LE(UInt32(36 + samples.count))
        output.append(Data("WAVEfmt ".utf8))
        output.appendUInt32LE(16)
        output.appendUInt16LE(1)
        output.appendUInt16LE(1)
        output.appendUInt32LE(16000)
        output.appendUInt32LE(32000)
        output.appendUInt16LE(2)
        output.appendUInt16LE(16)
        output.append(Data("data".utf8))
        output.appendUInt32LE(UInt32(samples.count))
        output.append(samples)
        return output
    }
}

private extension Data {
    func ascii(at offset: Int, count: Int) -> String? {
        guard offset >= 0, offset + count <= self.count else { return nil }
        return String(data: subdata(in: offset ..< offset + count), encoding: .ascii)
    }

    func uint16LE(at offset: Int) -> UInt16? {
        guard offset >= 0, offset + 2 <= count else { return nil }
        return UInt16(self[offset]) | UInt16(self[offset + 1]) << 8
    }

    func uint32LE(at offset: Int) -> UInt32? {
        guard offset >= 0, offset + 4 <= count else { return nil }
        return UInt32(self[offset])
            | UInt32(self[offset + 1]) << 8
            | UInt32(self[offset + 2]) << 16
            | UInt32(self[offset + 3]) << 24
    }

    mutating func appendUInt16LE(_ value: UInt16) {
        append(UInt8(value & 0xFF))
        append(UInt8(value >> 8))
    }

    mutating func appendUInt32LE(_ value: UInt32) {
        append(UInt8(value & 0xFF))
        append(UInt8(value >> 8 & 0xFF))
        append(UInt8(value >> 16 & 0xFF))
        append(UInt8(value >> 24))
    }
}
