import AVFoundation
import SwiftUI

struct HoldToSpeakBar: View {
    let configuration: GatewayConfiguration
    let onStart: () -> Void
    let onAttachment: (MessageAttachment) -> Void
    let onText: (String) -> Void
    let onError: (String) -> Void
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.locale) private var locale
    @Environment(\.scenePhase) private var scenePhase
    @State private var recorder = VoiceRecorder()
    @State private var held = false
    @State private var destination = VoiceReleaseAction.send
    @State private var pending: Task<Void, Never>?
    @State private var converting = false
    @State private var retryAudio: RecordedAudio?

    var body: some View {
        VStack(spacing: 8) {
            if held {
                HoldToSpeakFeedbackRibbon(
                    destination: destination,
                    samples: recorder.powerSamples,
                    formattedDuration: formattedDuration
                )
                .transition(
                    reduceMotion
                        ? .opacity
                        : .asymmetric(
                            insertion: .move(edge: .bottom).combined(with: .opacity),
                            removal: .opacity
                        )
                )
            }
            if let retryAudio {
                HStack(spacing: 12) {
                    Button("重试") {
                        MobileHaptics.light()
                        transcribe(retryAudio)
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    Button("取消") {
                        MobileHaptics.selection()
                        self.retryAudio = nil
                        onError("")
                    }
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.secondary)
                }
                .frame(maxWidth: .infinity, minHeight: 44)
                .disabled(converting)
            } else {
                holdTouchSurface
            }
        }
        .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: held)
        .animation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion), value: destination)
        .onChange(of: scenePhase) {
            if scenePhase != .active {
                reset()
            }
        }
        .onDisappear { reset() }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { notification in
            recorder.handleAudioInterruption(notification)
            if recorder.hasRecoverableInterruption {
                finish(.cancel)
            }
        }
    }

    private var holdTouchSurface: some View {
        HStack(spacing: 6) {
            if converting {
                ProgressView()
                    .controlSize(.small)
            } else {
                Image(systemName: held ? "waveform" : "mic.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(held && destination == .cancel ? mobileTheme.danger : (held ? mobileTheme.action : mobileTheme.secondary))
                    .symbolEffect(.variableColor.iterative, isActive: held && !reduceMotion)
            }
            Text(hint)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(held && destination == .cancel ? mobileTheme.danger : Color.primary)
                .lineLimit(1)
                .minimumScaleFactor(0.65)
        }
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(
            held
                ? (destination == .cancel ? mobileTheme.dangerSoft : mobileTheme.accentSoft)
                : mobileTheme.input.opacity(0.65),
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous)
        )
        .scaleEffect(held ? 0.985 : 1.0)
        .contentShape(.rect)
        .gesture(DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .onChanged { drag in
                guard !converting else { return }
                if !held {
                    begin()
                }
                guard held else { return }
                let resolved = VoiceReleaseAction.resolve(drag.translation, current: destination)
                if resolved != destination {
                    destination = resolved
                    MobileHaptics.selection()
                }
            }
            .onEnded { drag in finish(VoiceReleaseAction.resolve(drag.translation, current: destination)) })
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(hint))
        .accessibilityAddTraits(.isButton)
        .accessibilityAction {
            if held {
                finish(.send)
            } else {
                begin()
            }
        }
        .accessibilityIdentifier("chat-hold-to-speak")
    }

    private var formattedDuration: String {
        let total = max(0, Int(recorder.duration.rounded(.down)))
        return "\(total / 60):\(String(format: "%02d", total % 60))"
    }

    private var hint: LocalizedStringKey {
        if converting {
            return "正在转为文字…"
        }
        if !held {
            return "按住说话"
        }
        switch destination {
        case .send: return "松开发送 · 上滑取消/转文字"
        case .text: return "松开转文字"
        case .cancel: return "松开取消"
        }
    }

    private func begin() {
        guard !held, !converting else { return }
        held = true
        MobileHaptics.medium()
        onStart()
        pending?.cancel()
        pending = Task {
            await recorder.start()
            if held, let error = recorder.errorMessage {
                onError(error)
            }
        }
    }

    private func finish(_ action: VoiceReleaseAction) {
        guard held else { return }
        held = false
        destination = .send
        pending?.cancel()
        guard action != .cancel, recorder.isRecording else {
            MobileHaptics.warning()
            recorder.cancel()
            return
        }
        let audio = recorder.finishRecording()
        recorder.cancel()
        guard let audio, audio.duration >= 0.35 else {
            MobileHaptics.warning()
            return
        }
        MobileHaptics.light()
        if action == .text {
            transcribe(audio)
        } else {
            onAttachment(MessageAttachment(type: "audio", name: audio.fileName, mimeType: audio.mimeType,
                                           size: audio.data.count, data: audio.data.base64EncodedString()))
        }
    }

    private func transcribe(_ audio: RecordedAudio) {
        converting = true
        retryAudio = nil
        pending = Task {
            defer { converting = false }
            do {
                let text = try await GatewayClient(configuration: configuration)
                    .transcribeVoice(audio, language: locale.language.languageCode?.identifier)
                try Task.checkCancellation()
                MobileHaptics.success()
                onText(text)
            } catch is CancellationError {} catch {
                if !Task.isCancelled {
                    retryAudio = audio
                    onError(error.localizedDescription)
                }
            }
        }
    }

    private func reset() {
        held = false
        destination = .send
        pending?.cancel()
        recorder.cancel()
    }
}

enum VoiceReleaseAction {
    case send, cancel, text

    static func resolve(_ movement: CGSize, current: Self = .send) -> Self {
        if current == .cancel, movement.height < -52, movement.width < -24 {
            return .cancel
        }
        if current == .text, movement.height < -52, movement.width > 24 {
            return .text
        }
        if movement.height < -72, movement.width < -40 {
            return .cancel
        }
        if movement.height < -72, movement.width > 40 {
            return .text
        }
        return .send
    }
}

private struct HoldToSpeakFeedbackRibbon: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let destination: VoiceReleaseAction
    let samples: [Float]
    let formattedDuration: String

    private static let waveformCount = 18

    var body: some View {
        HStack(spacing: 10) {
            zoneBadge(
                symbol: "xmark",
                active: destination == .cancel,
                dimmed: destination == .text,
                tint: mobileTheme.danger,
                fill: mobileTheme.dangerSoft
            )

            VStack(spacing: 4) {
                waveformBars
                Text(formattedDuration)
                    .font(.caption2.monospacedDigit().weight(.semibold))
                    .foregroundStyle(destination == .cancel ? mobileTheme.danger : mobileTheme.action)
                    .contentTransition(.numericText())
            }
            .frame(maxWidth: .infinity)

            zoneBadge(
                symbol: "text.alignleft",
                active: destination == .text,
                dimmed: destination == .cancel,
                tint: mobileTheme.action,
                fill: mobileTheme.accentSoft
            )
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(
            destination == .cancel ? mobileTheme.dangerSoft.opacity(0.65) : mobileTheme.input,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous)
        )
        .accessibilityHidden(true)
    }

    private func zoneBadge(
        symbol: String,
        active: Bool,
        dimmed: Bool,
        tint: Color,
        fill: Color
    ) -> some View {
        Image(systemName: symbol)
            .font(.footnote.weight(.bold))
            .foregroundStyle(active ? tint : mobileTheme.secondary)
            .frame(width: 34, height: 34)
            .background(active ? fill : mobileTheme.panel, in: Circle())
            .scaleEffect(active ? 1.12 : 1.0)
            .opacity(dimmed ? 0.38 : 1.0)
    }

    private var waveformBars: some View {
        HStack(spacing: 2.5) {
            ForEach(0 ..< Self.waveformCount, id: \.self) { index in
                let offset = samples.count - Self.waveformCount + index
                let level: CGFloat = if offset >= 0, offset < samples.count {
                    CGFloat(samples[offset])
                } else {
                    0.16
                }
                let barHeight = max(5, min(22, 5 + level * 17))
                Capsule()
                    .fill(destination == .cancel ? mobileTheme.danger : mobileTheme.action)
                    .frame(width: 2.5, height: barHeight)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.08), value: barHeight)
            }
        }
        .frame(height: 22)
    }
}
