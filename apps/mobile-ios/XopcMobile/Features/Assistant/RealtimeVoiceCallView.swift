import AVKit
import PhotosUI
import SwiftUI
import UIKit

struct RealtimeVoiceCallView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let call: RealtimeVoiceCall

    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showingWorkspaceDrawer = false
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
            Spacer(minLength: 24)
            RealtimeVoiceOrbView(
                tint: voiceOrbTint,
                muted: call.muted || call.held,
                activePulse: !reduceMotion && call.phase != .paused && !call.muted && !call.held,
                energetic: isOrbEnergetic
            )
            .accessibilityHidden(true)
            Text(call.name.isEmpty ? AppLocalization.string("语音通话", locale: locale) : call.name)
                .font(.title2.bold())
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .padding(.top, 20)
            Text(AppLocalization.string(status, locale: locale))
                .font(.subheadline)
                .foregroundStyle(call.errorCode == nil ? mobileTheme.secondary : mobileTheme.danger)
                .padding(.top, 8)
                .accessibilityIdentifier("voice-call-status")
            statusSubtitles
            if !call.activity.isEmpty {
                Text(call.activity).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            TimelineView(.periodic(from: call.connectedAt ?? call.startedAt, by: 1)) { context in
                Text(Self.formattedDuration(call.elapsedDuration(at: context.date)))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .contentTransition(.numericText())
            }
            if let errorCode = call.errorCode {
                Text(errorMessage(for: errorCode))
                    .font(.caption)
                    .foregroundStyle(mobileTheme.danger)
                    .multilineTextAlignment(.center)
                    .padding(.top, 6)
                    .accessibilityIdentifier("voice-call-error")
            }

            if let clarification = call.clarification {
                clarificationCard(clarification)
                    .padding(.top, 24)
            } else if let approval = call.approval {
                RealtimeVoiceApprovalCardView(
                    approval: approval,
                    isSubmitting: call.isResolvingApproval(approval.requestId),
                    onDecision: { approved in
                        Task { await call.respondToApproval(requestId: approval.requestId, approved: approved) }
                    }
                )
                .padding(.top, 20)
            } else if !call.assistantText.isEmpty || !call.userText.isEmpty {
                transcriptView
                    .padding(.top, 20)
            }

            Spacer(minLength: 24)
            if !call.responseID.isEmpty || !call.taskID.isEmpty {
                Button {
                    Task { if call.taskID.isEmpty { await call.stopReply() } else { await call.cancelTask() } }
                } label: {
                    Text(call.taskID.isEmpty ? LocalizedStringResource("插话打断") : LocalizedStringResource("取消任务"))
                }
                .buttonStyle(.bordered)
                .padding(.bottom, 24)
                .disabled(call.taskCancelling)
            }
            controlBar
        }
        .frame(maxWidth: 520)
        .padding(.horizontal, 18)
        .padding(.top, 18)
        .padding(.bottom, 30)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(mobileTheme.canvas)
        .sheet(isPresented: $showingWorkspaceDrawer) {
            RealtimeVoiceWorkspaceDrawer(call: call)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .onChange(of: showingWorkspaceDrawer) { _, isOpen in
            call.setWorkspaceDrawerOpen(isOpen)
        }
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
    var headerBar: some View {
        HStack(spacing: 10) {
            Button("收起浮窗", systemImage: "chevron.down") {
                MobileHaptics.selection()
                call.minimize()
            }
            .labelStyle(.iconOnly)
            .frame(width: 44, height: 44)
            .background(mobileTheme.panel, in: .circle)
            .accessibilityIdentifier("voice-call-minimize")
            Spacer()
            Text(call.mode.title)
                .font(.caption.weight(.medium))
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(mobileTheme.panel, in: .capsule)
            Button {
                MobileHaptics.selection()
                showingWorkspaceDrawer = true
            } label: {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: "rectangle.stack")
                        .font(.body.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(width: 44, height: 44)
                        .background(mobileTheme.panel, in: .circle)
                    if call.workspaceBadgeCount > 0 {
                        Text("\(min(call.workspaceBadgeCount, 99))")
                            .font(.system(size: 10, weight: .bold).monospacedDigit())
                            .foregroundStyle(Color.white)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(call.pendingApprovals.isEmpty ? mobileTheme.action : mobileTheme.danger, in: .capsule)
                            .offset(x: 4, y: -2)
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(AppLocalization.string("实时工作区", locale: locale))
            .accessibilityIdentifier("voice-call-workspace-drawer")
            VoiceAudioRoutePicker(tintColor: UIColor(mobileTheme.foreground))
                .frame(width: 44, height: 44)
                .background(mobileTheme.panel, in: .circle)
                .accessibilityLabel(AppLocalization.string("音频输出", locale: locale))
                .accessibilityIdentifier("voice-call-route-picker")
        }
    }

    @ViewBuilder
    var statusSubtitles: some View {
        if call.phase == .connected, call.held {
            Text(AppLocalization.string("来电处理中，通话已自动保持，结束后将自动恢复", locale: locale))
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, 4)
        } else if call.phase == .connected, call.muted {
            Text(AppLocalization.string("麦克风已静音，仍可听见回复", locale: locale))
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
                .padding(.top, 4)
        } else if call.phase == .paused {
            Text(AppLocalization.string("已聊内容已保留，不会自动开麦，点下方可重新连上", locale: locale))
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, 4)
        }
        if call.phase == .connected, call.networkQuality != "good" {
            Label(call.networkQuality == "critical" ? "网络较差，正在缓冲" : "网络波动",
                  systemImage: "wifi.exclamationmark")
                .font(.caption)
                .foregroundStyle(mobileTheme.warningForeground)
                .padding(.top, 5)
        }
        if call.phase == .connected, call.route != "system" {
            Text(routeTitle)
                .font(.caption)
                .foregroundStyle(.secondary)
                .padding(.top, 4)
        }
    }

    var controlBar: some View {
        HStack(spacing: 12) {
            control("静音", image: call.muted ? "mic.slash.fill" : "mic", active: call.muted) {
                MobileHaptics.selection()
                call.setMuted(!call.muted)
            }
            .disabled(call.phase != .connected)
            control("扬声器", image: call.speaker ? "speaker.wave.2.fill" : "speaker.wave.2", active: call.speaker) {
                MobileHaptics.selection()
                call.setSpeaker(!call.speaker)
            }
            .disabled(call.phase != .connected)
            photoControl
            if call.phase == .paused {
                control("重新连上", image: "arrow.clockwise", active: true) {
                    MobileHaptics.light()
                    Task { await call.resume() }
                }
            }
            control("结束", image: "phone.down.fill", active: true, destructive: true) {
                MobileHaptics.medium()
                Task { await call.end() }
            }
            .accessibilityIdentifier("voice-call-end")
        }
    }

    var photoControl: some View {
        let isSending = call.sendingAttachment
        let theme = mobileTheme
        return PhotosPicker(selection: $selectedPhotoItem, matching: .images, photoLibrary: .shared()) {
            VStack(spacing: 7) {
                Group {
                    if isSending {
                        ProgressView()
                            .tint(theme.action)
                    } else {
                        Image(systemName: "photo.badge.plus")
                            .font(.title3)
                    }
                }
                .frame(width: 56, height: 56)
                .background(theme.panel, in: .circle)
                .foregroundStyle(theme.foreground)
                Text(LocalizedStringResource("发图"))
                    .font(.caption)
                    .foregroundStyle(theme.secondary)
            }
            .frame(maxWidth: .infinity)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(call.phase != .connected || isSending)
        .accessibilityLabel(AppLocalization.string("发送图片", locale: locale))
        .accessibilityIdentifier("voice-call-send-image")
    }

    var voiceOrbTint: Color {
        if call.errorCode != nil { return mobileTheme.danger }
        if call.phase == .paused || call.muted || call.held { return mobileTheme.secondary }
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
        if call.held { return "通话已保持" }
        if call.muted { return "已静音" }
        if call.responseStage == "speaking" { return "正在说话" }
        if !call.activity.isEmpty { return "正在执行任务" }
        return call.responseID.isEmpty ? "正在聆听" : "正在思考"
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
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if !call.userText.isEmpty {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(AppLocalization.string("你", locale: locale))
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(mobileTheme.secondary)
                            Text(call.userText)
                                .font(.subheadline)
                                .foregroundStyle(mobileTheme.foreground)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    if !call.assistantText.isEmpty {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(call.name.isEmpty ? AppLocalization.string("助手", locale: locale) : call.name)
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(mobileTheme.action)
                            Text(call.assistantText)
                                .font(.subheadline)
                                .foregroundStyle(mobileTheme.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    Color.clear.frame(height: 1).id("voice-transcript-bottom")
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
            }
            .frame(maxHeight: 160)
            .background(mobileTheme.panel, in: .rect(cornerRadius: 16))
            .onTapGesture {
                showingWorkspaceDrawer = true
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

    func control(
        _ title: LocalizedStringResource,
        image: String,
        active: Bool,
        destructive: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: 7) {
                Image(systemName: image)
                    .font(.title3)
                    .frame(width: 56, height: 56)
                    .background(
                        destructive ? mobileTheme.danger : active ? mobileTheme.action : mobileTheme.panel,
                        in: .circle
                    )
                    .foregroundStyle(destructive ? Color.white : active ? mobileTheme.onAction : mobileTheme.foreground)
                Text(title).font(.caption.weight(active && !destructive ? .semibold : .regular))
                    .foregroundStyle(active && !destructive ? mobileTheme.action : mobileTheme.secondary)
            }
            .frame(maxWidth: .infinity)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(title))
        .accessibilityAddTraits(active && !destructive ? .isSelected : [])
    }

    func clarificationCard(_ clarification: ClarificationRequest) -> some View {
        ClarificationCard(clarification: clarification, isSubmitting: call.respondingToIntervention,
                          errorMessage: call.errorCode, onRespond: { action, submission in
                              Task { await call.submitClarification(action: action, submission: submission) }
                          }).id(clarification.id)
    }
}

struct RealtimeVoiceMiniBar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let call: RealtimeVoiceCall

    @Environment(\.locale) private var locale

    var body: some View {
        HStack(spacing: 10) {
            Button { call.expand() } label: {
                HStack(spacing: 10) {
                    Image(systemName: call.muted ? "mic.slash" : "waveform")
                        .foregroundStyle(call.muted ? mobileTheme.secondary : mobileTheme.action)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(call.name.isEmpty ? AppLocalization.string("语音通话", locale: locale) : call.name)
                                .font(.subheadline.weight(.medium))
                                .lineLimit(1)
                            TimelineView(.periodic(from: call.connectedAt ?? call.startedAt, by: 1)) { context in
                                Text(RealtimeVoiceCallView.formattedDuration(call.elapsedDuration(at: context.date)))
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(mobileTheme.secondary)
                                    .contentTransition(.numericText())
                            }
                        }
                        Text(AppLocalization.string(
                            call.phase == .paused ? "通话已暂停 · 点击重新连上"
                                : call.phase == .recovering ? "正在重新连接"
                                : call.phase == .connecting ? "正在连接"
                                : call.held ? "通话已保持"
                                : call.muted ? "已静音 · 仍可听见回复" : "通话进行中",
                            locale: locale
                        ))
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("返回语音通话")
            Button(call.muted ? "取消静音" : "静音", systemImage: call.muted ? "mic.slash.fill" : "mic") {
                MobileHaptics.selection()
                call.setMuted(!call.muted)
            }
            .labelStyle(.iconOnly)
            .foregroundStyle(call.muted ? mobileTheme.onAction : mobileTheme.foreground)
            .frame(width: 38, height: 38)
            .background(call.muted ? mobileTheme.action : mobileTheme.panel, in: .circle)
            .disabled(call.phase != .connected)
            .accessibilityIdentifier("voice-mini-bar-mute")
            Button("结束通话", systemImage: "phone.down.fill") { Task { await call.end() } }
                .labelStyle(.iconOnly)
                .foregroundStyle(.white)
                .frame(width: 38, height: 38)
                .background(mobileTheme.danger, in: .circle)
                .accessibilityIdentifier("voice-mini-bar-end")
        }
        .padding(.horizontal, 14)
        .frame(height: 62)
        .background(.regularMaterial, in: .rect(cornerRadius: 18))
        .padding(.horizontal, 16)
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
