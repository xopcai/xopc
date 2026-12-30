import AVKit
import PhotosUI
import SwiftUI
import UIKit

struct RealtimeVoiceCallView: View {
    @Environment(\.mobileTheme) var mobileTheme
    let call: RealtimeVoiceCall

    @Environment(\.locale) var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pureVoice = false
    @State var selectedPhotoItem: PhotosPickerItem?

    private nonisolated static let errorMessageKeys: [String: String] = [
        "VOICE_DISABLED": "实时语音未开启，请先在设置中启用",
        "OMNI_CONNECTION_CLOSED": "语音服务暂时不可用，请稍后重试",
        "OMNI_CONNECTION_FAILED": "语音服务暂时不可用，请稍后重试",
        "PROVIDER_UNAVAILABLE": "语音服务暂时不可用，请稍后重试",
        "SERVICE_UNAVAILABLE": "语音服务暂时不可用，请稍后重试",
        "SESSION_PREPARING": "会话环境正在准备中，请稍后重试",
        "SESSION_CONFLICT": "当前会话已有进行中的语音通话或回复，请稍后重试",
        "AUDIO_INTERRUPTED": "通话被其他音频中断，点击下方可重新连上",
        "NETWORK": "通话已中断，请重试",
        "network": "通话已中断，请重试",
        "CONNECT_TIMEOUT": "通话已中断，请重试",
        "PLAYBACK_STALLED": "通话已中断，请重试",
        "route_lost": "通话已中断，请重试",
        "NO_RESPONSE_AUDIO": "这条回复只有文字。",
        "INPUT_BACKPRESSURE": "刚才那句话没收到，请再说一次。",
        "EMPTY_UTTERANCE": "刚才那句话没收到，请再说一次。",
        "INPUT_DROPPED": "刚才那句话没收到，请再说一次。",
        "TIME_LIMIT": "本次通话已达到时长上限",
        "ROUTE_CHANGE_FAILED": "音频设备暂时不可用，请重试",
        "PLAYBACK_FAILED": "音频设备暂时不可用，请重试",
        "UNSUPPORTED_FORMAT": "音频设备暂时不可用，请重试",
        "AUDIO_UNAVAILABLE": "音频设备暂时不可用，请重试",
        "CAPTURE_FAILED": "音频设备暂时不可用，请重试",
        "CAPTURE_INTERRUPTED": "音频设备暂时不可用，请重试",
        "MICROPHONE_PERMISSION_DENIED": "请在系统设置中允许使用麦克风",
        "ATTACHMENT_FAILED": "图片发送失败，请重试",
        "MULTIMODAL_UNAVAILABLE": "图片发送失败，请重试",
        "VOICE_CONFIRM_NOT_ALLOWED": "此操作需要点击屏幕按钮确认"
    ]

    var body: some View {
        VStack(spacing: 0) {
            headerBar

            AigcBadgePill(variant: .voice)
                .padding(.top, 6)

            if call.phase == .connected, call.networkQuality != "good" {
                networkBanner
                    .padding(.top, 10)
            }

            if hasHighPriorityOverlay {
                compactLiveHeader
                    .padding(.top, 14)

                ScrollView(showsIndicators: false) {
                    VStack(spacing: 12) {
                        if let errorCode = call.errorCode {
                            errorBanner(errorCode)
                        }
                        if let clarification = call.clarification {
                            clarificationCard(clarification)
                        } else if let approval = call.approval {
                            RealtimeVoiceApprovalCardView(
                                approval: approval,
                                isSubmitting: call.isResolvingApproval(approval.requestId),
                                onDecision: { approved in
                                    Task { await call.respondToApproval(requestId: approval.requestId, approved: approved) }
                                }
                            )
                        } else if let artifact = call.artifacts.last {
                            VStack(spacing: 8) {
                                RealtimeVoiceArtifactCardView(artifact: artifact)
                                Button {
                                    call.minimize()
                                } label: {
                                    HStack(spacing: 4) {
                                        Text(AppLocalization.string("在对话流中查看", locale: locale))
                                            .font(.caption.weight(.semibold))
                                        Image(systemName: "arrow.right")
                                            .font(.caption2.weight(.semibold))
                                    }
                                    .foregroundStyle(mobileTheme.action)
                                    .frame(maxWidth: .infinity, alignment: .trailing)
                                    .padding(.horizontal, 4)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    .padding(.top, 12)
                    .padding(.bottom, 8)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                Spacer(minLength: pureVoice ? 24 : 14)

                RealtimeVoiceOrbView(
                    tint: voiceOrbTint,
                    muted: call.muted || call.held,
                    activePulse: !reduceMotion && call.phase != .paused && !call.muted && !call.held,
                    energetic: isOrbEnergetic,
                    diameter: pureVoice ? 232 : 196
                )
                .accessibilityHidden(true)

                Text(AppLocalization.string(status, locale: locale))
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(call.errorCode == nil ? mobileTheme.foreground : mobileTheme.danger)
                    .padding(.top, 14)
                    .accessibilityIdentifier("voice-call-status")

                if let hint = statusHint {
                    Text(hint)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.tertiary)
                        .multilineTextAlignment(.center)
                        .padding(.top, 4)
                }

                if !call.activity.isEmpty {
                    HStack(spacing: 6) {
                        Image(systemName: "bolt.fill")
                            .font(.caption2)
                            .foregroundStyle(mobileTheme.action)
                        Text(call.activity)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(mobileTheme.action)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(mobileTheme.accentSoft, in: .capsule)
                    .padding(.top, 10)
                }

                if let errorCode = call.errorCode {
                    errorBanner(errorCode)
                        .padding(.top, 10)
                }

                Spacer(minLength: 16)

                if !pureVoice, !call.assistantText.isEmpty || !call.userText.isEmpty {
                    transcriptView
                        .padding(.bottom, 10)
                }
            }

            contextualActionSlot

            dockControlBar
        }
        .frame(maxWidth: 520)
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 22)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(mobileTheme.canvas)
        .onChange(of: selectedPhotoItem) { _, item in
            guard let item else { return }
            selectedPhotoItem = nil
            Task {
                if let data = try? await item.loadTransferable(type: Data.self) {
                    _ = await call.sendImageAttachment(data)
                }
            }
        }
    }

    nonisolated static func formattedDuration(_ interval: TimeInterval) -> String {
        let seconds = max(0, Int(interval))
        return "\(seconds / 60):\(String(format: "%02d", seconds % 60))"
    }

    nonisolated static func localizedErrorMessage(for code: String, connected: Bool, locale: Locale) -> String {
        if code == "RESPONSE_FAILED", connected {
            return AppLocalization.string("这条回复的语音已中断，你可以继续说。", locale: locale)
        }
        let key = errorMessageKeys[code] ?? "语音通话失败，请重试"
        return AppLocalization.string(key, locale: locale)
    }
}

private extension RealtimeVoiceCallView {
    var hasHighPriorityOverlay: Bool {
        call.clarification != nil || call.approval != nil || !call.artifacts.isEmpty
    }

    var headerBar: some View {
        HStack(spacing: 0) {
            HStack(spacing: 0) {
                Button {
                    call.minimize()
                } label: {
                    Image(systemName: "chevron.down")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(width: 40, height: 40)
                        .background(mobileTheme.panel, in: .circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(AppLocalization.string("收起浮窗", locale: locale))
                .accessibilityIdentifier("voice-call-minimize")
                Spacer(minLength: 0)
            }
            .frame(width: 88)

            VStack(spacing: 2) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(call.errorCode != nil ? mobileTheme.danger : (call.muted || call.held || call.phase == .paused ? mobileTheme.tertiary : mobileTheme.action))
                        .frame(width: 6, height: 6)
                    Text(call.name.isEmpty ? AppLocalization.string("语音通话", locale: locale) : call.name)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                }
                HStack(spacing: 5) {
                    TimelineView(.periodic(from: call.connectedAt ?? call.startedAt, by: 1)) { context in
                        Text(Self.formattedDuration(call.elapsedDuration(at: context.date)))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(mobileTheme.tertiary)
                            .contentTransition(.numericText())
                    }
                    Text("·")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.tertiary)
                    Text(routeTitle)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.tertiary)
                        .lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 6)

            HStack(spacing: 8) {
                Button {
                    MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                        pureVoice.toggle()
                    }
                } label: {
                    Image(systemName: pureVoice ? "captions.bubble" : "captions.bubble.fill")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(pureVoice ? mobileTheme.secondary : mobileTheme.action)
                        .frame(width: 40, height: 40)
                        .background(pureVoice ? mobileTheme.panel : mobileTheme.accentSoft, in: .circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(AppLocalization.string("切换实时字幕", locale: locale))
                .accessibilityIdentifier("voice-call-caption-toggle")

                VoiceAudioRoutePicker(tintColor: UIColor(mobileTheme.foreground))
                    .frame(width: 40, height: 40)
                    .background(mobileTheme.panel, in: .circle)
                    .accessibilityLabel(AppLocalization.string("音频输出", locale: locale))
                    .accessibilityIdentifier("voice-call-route-picker")
            }
            .frame(width: 88, alignment: .trailing)
        }
    }

    var compactLiveHeader: some View {
        HStack(spacing: 12) {
            RealtimeVoiceOrbView(
                tint: voiceOrbTint,
                muted: call.muted || call.held,
                activePulse: !reduceMotion && call.phase != .paused && !call.muted && !call.held,
                energetic: isOrbEnergetic,
                diameter: 48,
                showRipple: false,
                showMuteGlyph: true
            )
            .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                Text(AppLocalization.string(status, locale: locale))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(call.errorCode == nil ? mobileTheme.foreground : mobileTheme.danger)
                    .accessibilityIdentifier("voice-call-status")
                if !call.activity.isEmpty {
                    Text(call.activity)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.action)
                        .lineLimit(1)
                } else if let hint = statusHint {
                    Text(hint)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.tertiary)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(20)))
    }

    var networkBanner: some View {
        Label(
            call.networkQuality == "critical" ? "网络较差，正在缓冲" : "网络波动",
            systemImage: "wifi.exclamationmark"
        )
        .font(.caption.weight(.medium))
        .foregroundStyle(call.networkQuality == "critical" ? mobileTheme.danger : mobileTheme.warningForeground)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(call.networkQuality == "critical" ? mobileTheme.dangerSoft : mobileTheme.warningFill, in: .capsule)
    }

    func errorBanner(_ code: String) -> some View {
        Text(errorMessage(for: code))
            .font(.caption)
            .foregroundStyle(mobileTheme.danger)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .background(mobileTheme.dangerSoft, in: .rect(cornerRadius: mobileTheme.corner(12)))
            .accessibilityIdentifier("voice-call-error")
    }

    @ViewBuilder
    var contextualActionSlot: some View {
        if call.phase == .paused {
            Button {
                Task { await call.resume() }
            } label: {
                Label(AppLocalization.string("重新连上", locale: locale), systemImage: "arrow.clockwise")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.onAction)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 9)
                    .background(mobileTheme.action, in: .capsule)
            }
            .buttonStyle(.plain)
            .padding(.bottom, 12)
        } else if !call.responseID.isEmpty || !call.taskID.isEmpty {
            Button {
                Task {
                    if call.taskID.isEmpty {
                        await call.stopReply()
                    } else {
                        await call.cancelTask()
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "stop.fill")
                        .font(.caption2)
                    Text(call.taskID.isEmpty
                        ? AppLocalization.string("停止回复", locale: locale)
                        : AppLocalization.string("取消任务", locale: locale))
                        .font(.subheadline.weight(.medium))
                }
                .foregroundStyle(mobileTheme.foreground)
                .padding(.horizontal, 16)
                .padding(.vertical, 9)
                .background(mobileTheme.panel, in: .capsule)
            }
            .buttonStyle(.plain)
            .disabled(call.taskCancelling)
            .padding(.bottom, 12)
        }
    }
}

private struct VoiceAudioRoutePicker: UIViewRepresentable {
    let tintColor: UIColor

    func makeUIView(context _: Context) -> AVRoutePickerView {
        let picker = AVRoutePickerView()
        picker.prioritizesVideoDevices = false
        picker.tintColor = tintColor
        picker.activeTintColor = tintColor
        return picker
    }

    func updateUIView(_ uiView: AVRoutePickerView, context _: Context) {
        uiView.tintColor = tintColor
        uiView.activeTintColor = tintColor
    }
}
