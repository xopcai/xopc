import SwiftUI
import UIKit

struct SpaceRefineBar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let configuration: GatewayConfiguration
    let appName: String
    let dynamicSuggestions: [String]
    @Binding var instruction: String
    let annotatedThumbnail: UIImage?
    let isSubmitting: Bool
    let statusMessage: String?
    let onStartAnnotate: () -> Void
    let onClearAnnotation: () -> Void
    let onSubmit: () -> Void
    let onClose: () -> Void

    @State private var voiceRecorder = VoiceRecorder()
    @State private var holdingVoice = false
    @State private var cancellingVoice = false
    @State private var transcribingVoice = false
    @State private var voiceError: String?
    @State private var voiceTask: Task<Void, Never>?

    private var chips: [String] {
        dynamicSuggestions.isEmpty ? ["加一个筛选", "优化手机排版", "加7天统计"] : dynamicSuggestions
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("调整「\(appName)」", systemImage: "sparkles")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .lineLimit(1)
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.secondary)
                        .frame(width: 28, height: 28)
                        .background(mobileTheme.input, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("关闭微调条")
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(chips, id: \.self) { chip in
                        Button {
                            instruction = instruction.isEmpty ? chip : "\(instruction)，\(chip)"
                        } label: {
                            Text("+ \(chip)")
                                .font(.caption)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(mobileTheme.grouped, in: Capsule())
                                .foregroundStyle(mobileTheme.foreground)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }

            if let annotatedThumbnail {
                HStack(spacing: 10) {
                    ZStack(alignment: .topTrailing) {
                        Image(uiImage: annotatedThumbnail)
                            .resizable()
                            .scaledToFill()
                            .frame(width: 44, height: 44)
                            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                        Button(action: onClearAnnotation) {
                            Image(systemName: "xmark.circle.fill")
                                .font(.caption2)
                                .foregroundStyle(mobileTheme.panel)
                                .background(mobileTheme.foreground, in: Circle())
                        }
                        .buttonStyle(.plain)
                        .offset(x: 4, y: -4)
                    }
                    Text("已圈选当前屏幕区域，Ada 会优先修改标注位置")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                    Spacer()
                }
            }

            HStack(spacing: 8) {
                Button(action: onStartAnnotate) {
                    Image(systemName: "pencil.tip.crop.circle")
                        .font(.body.weight(.medium))
                        .foregroundStyle(annotatedThumbnail != nil ? mobileTheme.action : mobileTheme.foreground)
                        .frame(width: 40, height: 40)
                        .background(annotatedThumbnail != nil ? mobileTheme.accentSoft : mobileTheme.input, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("圈选画面")

                TextField(
                    transcribingVoice
                        ? "正在识别语音…"
                        : (holdingVoice
                            ? (cancellingVoice ? "松开取消录音" : String(format: "正在聆听 %.0fs…", voiceRecorder.duration))
                            : "说说怎么改，或按住右侧说话…"),
                    text: $instruction,
                    axis: .vertical
                )
                .lineLimit(1 ... 3)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                .font(.subheadline)

                Image(systemName: holdingVoice ? "waveform" : "mic.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(cancellingVoice ? mobileTheme.danger : (holdingVoice ? mobileTheme.onAction : mobileTheme.foreground))
                    .frame(width: 40, height: 40)
                    .background(
                        cancellingVoice ? mobileTheme.dangerSoft : (holdingVoice ? mobileTheme.action : mobileTheme.input),
                        in: Circle()
                    )
                    .contentShape(Circle())
                    .gesture(
                        DragGesture(minimumDistance: 0)
                            .onChanged { value in
                                if !holdingVoice {
                                    startVoice()
                                }
                                cancellingVoice = value.translation.height < -56
                            }
                            .onEnded { value in
                                finishVoice(cancelled: value.translation.height < -56)
                            }
                    )
                    .accessibilityLabel("按住语音微调")

                Button(action: onSubmit) {
                    Group {
                        if isSubmitting {
                            ProgressView().tint(mobileTheme.onAction)
                        } else {
                            Image(systemName: "arrow.up")
                                .font(.subheadline.weight(.bold))
                        }
                    }
                    .frame(width: 40, height: 40)
                    .foregroundStyle(mobileTheme.onAction)
                    .background(canSubmit ? mobileTheme.action : mobileTheme.input, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(isSubmitting || !canSubmit)
            }

            if let msg = voiceError ?? statusMessage {
                Text(msg)
                    .font(.caption)
                    .foregroundStyle(voiceError != nil ? mobileTheme.danger : mobileTheme.secondary)
            }
        }
        .padding(14)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusLg), style: .continuous))
        .padding(.horizontal, 12)
        .onDisappear {
            voiceTask?.cancel()
            voiceRecorder.cancel()
        }
    }

    private var canSubmit: Bool {
        !instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || annotatedThumbnail != nil
    }

    private func startVoice() {
        guard !holdingVoice, !transcribingVoice else { return }
        holdingVoice = true
        cancellingVoice = false
        voiceError = nil
        voiceTask?.cancel()
        voiceTask = Task {
            await voiceRecorder.start()
            if holdingVoice, let err = voiceRecorder.errorMessage {
                voiceError = err
            }
        }
    }

    private func finishVoice(cancelled: Bool) {
        guard holdingVoice else { return }
        holdingVoice = false
        cancellingVoice = false
        voiceTask?.cancel()
        guard !cancelled, voiceRecorder.isRecording else {
            voiceRecorder.cancel()
            return
        }
        let audio = voiceRecorder.finishRecording()
        voiceRecorder.cancel()
        guard let audio, audio.duration >= 0.35 else { return }
        transcribingVoice = true
        voiceTask = Task {
            defer { transcribingVoice = false }
            do {
                let text = try await GatewayClient(configuration: configuration)
                    .transcribeVoice(audio, language: locale.language.languageCode?.identifier)
                let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleaned.isEmpty {
                    instruction = instruction.isEmpty ? cleaned : "\(instruction) \(cleaned)"
                }
            } catch {
                voiceError = error.localizedDescription
            }
        }
    }
}
