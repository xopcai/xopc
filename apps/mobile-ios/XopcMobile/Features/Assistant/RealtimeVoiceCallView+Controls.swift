import PhotosUI
import SwiftUI

extension RealtimeVoiceCallView {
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
