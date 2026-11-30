import AVFAudio
import SwiftUI
import UIKit
import VisionKit

/// Bridges VisionKit's native document scanner so users can scan pages directly into the active note block.
struct NoteDocumentScannerView: UIViewControllerRepresentable {
    let onScanData: ([Data]) -> Void
    let onCancel: () -> Void

    static var isSupported: Bool {
        VNDocumentCameraViewController.isSupported
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(onScanData: onScanData, onCancel: onCancel)
    }

    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let controller = VNDocumentCameraViewController()
        controller.delegate = context.coordinator
        return controller
    }

    func updateUIViewController(_: VNDocumentCameraViewController, context _: Context) {}

    @MainActor
    final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
        let onScanData: ([Data]) -> Void
        let onCancel: () -> Void

        init(onScanData: @escaping ([Data]) -> Void, onCancel: @escaping () -> Void) {
            self.onScanData = onScanData
            self.onCancel = onCancel
        }

        nonisolated func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
            MainActor.assumeIsolated {
                controller.dismiss(animated: true)
                onCancel()
            }
        }

        nonisolated func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError _: Error) {
            MainActor.assumeIsolated {
                controller.dismiss(animated: true)
                onCancel()
            }
        }

        nonisolated func documentCameraViewController(
            _ controller: VNDocumentCameraViewController,
            didFinishWith scan: VNDocumentCameraScan
        ) {
            var pages: [Data] = []
            for idx in 0 ..< scan.pageCount {
                let image = scan.imageOfPage(at: idx)
                if let jpeg = image.jpegData(compressionQuality: 0.85) {
                    pages.append(jpeg)
                }
            }
            let capturedPages = pages
            MainActor.assumeIsolated {
                controller.dismiss(animated: true)
                onScanData(capturedPages)
            }
        }
    }
}

/// Compact sheet for recording a short inline voice clip and inserting it right after the active block.
struct NoteInlineVoiceClipSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss

    let onRecorded: (Data, String, Double) -> Void

    @State private var recorder: AVAudioRecorder?
    @State private var fileURL: URL?
    @State private var isRecording = false
    @State private var elapsed: Double = 0
    @State private var errorMessage: String?
    @State private var timerTask: Task<Void, Never>?

    var body: some View {
        VStack(spacing: 18) {
            HStack {
                Text("插入语音片段")
                    .font(.headline)
                    .foregroundStyle(mobileTheme.foreground)
                Spacer()
                Button("取消") {
                    cleanup()
                    dismiss()
                }
                .foregroundStyle(mobileTheme.secondary)
            }

            Text(voiceNoteTime(elapsed))
                .font(.largeTitle.weight(.semibold).monospacedDigit())
                .foregroundStyle(isRecording ? mobileTheme.action : mobileTheme.foreground)

            if let errorMessage {
                Text(errorMessage)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.danger)
            }

            HStack(spacing: 16) {
                if isRecording {
                    Button {
                        finishRecording()
                    } label: {
                        Label("完成并插入", systemImage: "stop.circle.fill")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .padding(.horizontal, 22)
                            .frame(minHeight: 46)
                            .background(mobileTheme.action, in: .capsule)
                    }
                    .buttonStyle(.plain)
                } else {
                    Button {
                        Task { await startRecording() }
                    } label: {
                        Label("开始录音", systemImage: "mic.fill")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .padding(.horizontal, 22)
                            .frame(minHeight: 46)
                            .background(mobileTheme.action, in: .capsule)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(mobileTheme.panel)
        .onDisappear { cleanup() }
    }

    @MainActor
    private func startRecording() async {
        errorMessage = nil
        let granted = await AVAudioApplication.requestRecordPermission()
        guard granted else {
            errorMessage = "请在系统设置中允许麦克风权限"
            return
        }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            try session.setActive(true)
            let url = FileManager.default.temporaryDirectory
                .appendingPathComponent("note-clip-\(UUID().uuidString.lowercased()).m4a")
            let settings: [String: Any] = [
                AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                AVSampleRateKey: 24_000,
                AVNumberOfChannelsKey: 1,
                AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue
            ]
            let audioRecorder = try AVAudioRecorder(url: url, settings: settings)
            audioRecorder.record()
            recorder = audioRecorder
            fileURL = url
            isRecording = true
            elapsed = 0
            timerTask?.cancel()
            timerTask = Task {
                while !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(250))
                    if let current = recorder?.currentTime {
                        elapsed = current
                    }
                }
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func finishRecording() {
        timerTask?.cancel()
        let recordedDuration = max(1, recorder?.currentTime ?? elapsed)
        recorder?.stop()
        recorder = nil
        isRecording = false
        guard let url = fileURL else {
            dismiss()
            return
        }
        do {
            let data = try Data(contentsOf: url)
            try? FileManager.default.removeItem(at: url)
            fileURL = nil
            let formatter = DateFormatter()
            formatter.dateFormat = "HHmmss"
            let name = "语音片段-\(formatter.string(from: Date())).m4a"
            onRecorded(data, name, recordedDuration)
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func cleanup() {
        timerTask?.cancel()
        recorder?.stop()
        recorder = nil
        if let url = fileURL {
            try? FileManager.default.removeItem(at: url)
            fileURL = nil
        }
        isRecording = false
    }
}
