import AVKit
import PhotosUI
import SwiftUI
import UIKit

struct RealtimeVoiceCallView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let call: RealtimeVoiceCall

    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pureVoice = false
    @State private var selectedPhotoItem: PhotosPickerItem?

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

    var dockControlBar: some View {
        HStack(spacing: 8) {
            photoControl

            dockControl(
                title: AppLocalization.string(call.muted ? "已静音" : "静音", locale: locale),
                image: call.muted ? "mic.slash.fill" : "mic",
                inverted: call.muted,
                enabled: call.phase == .connected
            ) {
                call.setMuted(!call.muted)
            }

            dockControl(
                title: AppLocalization.string("对话", locale: locale),
                image: "bubble.left.and.text.bubble.right",
                inverted: false,
                enabled: call.phase != .idle,
                badgeCount: call.workspaceBadgeCount,
                badgeUrgent: !call.pendingApprovals.isEmpty
            ) {
                call.minimize()
            }
            .accessibilityIdentifier("voice-call-chat")

            Button {
                Task { await call.end() }
            } label: {
                VStack(spacing: 6) {
                    Image(systemName: "phone.down.fill")
                        .font(.title3)
                        .foregroundStyle(Color.white)
                        .frame(width: 54, height: 54)
                        .background(mobileTheme.danger, in: .circle)
                    Text(AppLocalization.string("挂断", locale: locale))
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(mobileTheme.danger)
                }
                .frame(maxWidth: .infinity)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(AppLocalization.string("结束通话", locale: locale))
            .accessibilityIdentifier("voice-call-end")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(mobileTheme.panel, in: .rect(cornerRadius: 32))
    }

    var photoControl: some View {
        let isSending = call.sendingAttachment
        let theme = mobileTheme
        return PhotosPicker(selection: $selectedPhotoItem, matching: .images, photoLibrary: .shared()) {
            VStack(spacing: 6) {
                Group {
                    if isSending {
                        ProgressView()
                            .tint(theme.foreground)
                    } else {
                        Image(systemName: "photo.badge.plus")
                            .font(.title3)
                    }
                }
                .frame(width: 54, height: 54)
                .background(theme.input, in: .circle)
                .foregroundStyle(theme.foreground)
                Text(LocalizedStringResource("发图"))
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(theme.secondary)
            }
            .frame(maxWidth: .infinity)
            .opacity(call.phase == .connected && !isSending ? 1 : 0.42)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(call.phase != .connected || isSending)
        .accessibilityLabel(AppLocalization.string("发送图片", locale: locale))
        .accessibilityIdentifier("voice-call-send-image")
    }

    func dockControl(
        title: String,
        image: String,
        inverted: Bool,
        enabled: Bool,
        badgeCount: Int = 0,
        badgeUrgent: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: 6) {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: image)
                        .font(.title3)
                        .frame(width: 54, height: 54)
                        .background(
                            inverted ? mobileTheme.foreground : mobileTheme.input,
                            in: .circle
                        )
                        .foregroundStyle(inverted ? mobileTheme.panel : mobileTheme.foreground)

                    if badgeCount > 0 {
                        Text("\(min(badgeCount, 99))")
                            .font(.system(size: 10, weight: .bold).monospacedDigit())
                            .foregroundStyle(Color.white)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(badgeUrgent ? mobileTheme.danger : mobileTheme.action, in: .capsule)
                            .offset(x: 3, y: -2)
                    }
                }
                Text(title)
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
            }
            .frame(maxWidth: .infinity)
            .opacity(enabled ? 1 : 0.42)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .accessibilityLabel(title)
        .accessibilityAddTraits(inverted ? .isSelected : [])
    }

    var voiceOrbTint: Color {
        if call.errorCode != nil {
            return mobileTheme.danger
        }
        if call.phase == .paused || call.muted || call.held {
            return mobileTheme.secondary
        }
        return mobileTheme.action
    }

    var isOrbEnergetic: Bool {
        call.phase == .connected && !call.muted && !call.held && (call.responseStage == "speaking" || !call.activity.isEmpty || !call.responseID.isEmpty)
    }

    var status: String {
        switch call.phase {
        case .connecting: return "正在连接"
        case .recovering: return "正在重新连接"
        case .paused: return "通话已暂停"
        case .ending: return "正在结束"
        case .idle, .connected: break
        }
        if call.held {
            return "通话已保持"
        }
        if call.muted {
            return "已静音"
        }
        if call.responseStage == "speaking" {
            return "正在说话"
        }
        if !call.activity.isEmpty {
            return "正在执行任务"
        }
        return call.responseID.isEmpty ? "正在聆听" : "正在思考"
    }

    var statusHint: String? {
        if call.phase == .connected, call.held {
            return AppLocalization.string("来电处理中，通话已自动保持，结束后将自动恢复", locale: locale)
        }
        if call.phase == .connected, call.muted {
            return AppLocalization.string("麦克风已静音，仍可听见回复", locale: locale)
        }
        if call.phase == .paused {
            return AppLocalization.string("已聊内容已保留，不会自动开麦，点下方可重新连上", locale: locale)
        }
        if call.phase == .connected, call.responseStage == "speaking" {
            return AppLocalization.string("直接开口即可打断", locale: locale)
        }
        if call.phase == .connected {
            return AppLocalization.string("直接开口说话，随时可以打断", locale: locale)
        }
        return nil
    }

    var routeTitle: LocalizedStringResource {
        switch call.route {
        case "speaker": "扬声器"
        case "earpiece": "听筒"
        case "bluetooth": "蓝牙"
        case "headset": "耳机"
        default: "系统音频"
        }
    }

    func errorMessage(for code: String) -> String {
        Self.localizedErrorMessage(for: code, connected: call.phase == .connected, locale: locale)
    }

    var transcriptView: some View {
        ScrollViewReader { proxy in
            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: 10) {
                    if !call.userText.isEmpty {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(AppLocalization.string("你", locale: locale))
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(mobileTheme.tertiary)
                            Text(call.userText)
                                .font(.subheadline)
                                .foregroundStyle(mobileTheme.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    if !call.assistantText.isEmpty {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(call.name.isEmpty ? AppLocalization.string("助手", locale: locale) : call.name)
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(mobileTheme.action)
                            Text(call.assistantText)
                                .font(.body)
                                .foregroundStyle(mobileTheme.foreground)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    Color.clear.frame(height: 1).id("voice-transcript-bottom")
                }
                .padding(.horizontal, 4)
                .padding(.vertical, 8)
            }
            .frame(maxHeight: 164)
            .mask(
                LinearGradient(
                    stops: [
                        .init(color: .clear, location: 0.0),
                        .init(color: .black, location: 0.22),
                        .init(color: .black, location: 1.0)
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
            )
            .contentShape(.rect)
            .onTapGesture {
                call.minimize()
            }
            .accessibilityIdentifier("voice-call-transcript")
            .onChange(of: call.userText) {
                proxy.scrollTo("voice-transcript-bottom", anchor: .bottom)
            }
            .onChange(of: call.assistantText) {
                proxy.scrollTo("voice-transcript-bottom", anchor: .bottom)
            }
        }
    }

    func clarificationCard(_ clarification: ClarificationRequest) -> some View {
        ClarificationCard(clarification: clarification, isSubmitting: call.respondingToIntervention,
                          errorMessage: call.errorCode, onRespond: { action, submission in
                              Task { await call.submitClarification(action: action, submission: submission) }
                          }).id(clarification.id)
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
