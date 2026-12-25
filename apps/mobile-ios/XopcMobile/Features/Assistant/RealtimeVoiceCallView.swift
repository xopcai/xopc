import SwiftUI

struct RealtimeVoiceCallView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let call: RealtimeVoiceCall

    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var answer = ""

    var body: some View {
        VStack(spacing: 0) {
            HStack {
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
            }

            Spacer(minLength: 24)
            RealtimeVoiceOrbView(
                tint: voiceOrbTint,
                muted: call.muted,
                activePulse: !reduceMotion && call.phase != .paused && !call.muted,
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
            if call.phase == .connected, call.muted {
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
            if !call.activity.isEmpty {
                Text(call.activity).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            TimelineView(.periodic(from: call.startedAt, by: 1)) { context in
                Text(elapsed(context.date))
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
                approvalCard(approval)
                    .padding(.top, 24)
            } else if !call.assistantText.isEmpty || !call.userText.isEmpty {
                Text(call.assistantText.isEmpty ? call.userText : call.assistantText)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(4)
                    .multilineTextAlignment(.center)
                    .padding(.top, 24)
                    .accessibilityIdentifier("voice-call-transcript")
            }

            Spacer(minLength: 24)
            if !call.responseID.isEmpty || !call.taskID.isEmpty {
                Button {
                    Task {
                        if call.taskID.isEmpty {
                            await call.stopReply()
                        } else {
                            await call.cancelTask()
                        }
                    }
                } label: {
                    Text(call.taskID.isEmpty ? LocalizedStringResource("插话打断") : LocalizedStringResource("取消任务"))
                }
                .buttonStyle(.bordered)
                .padding(.bottom, 24)
                .disabled(call.taskCancelling)
            }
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
        .frame(maxWidth: 520)
        .padding(.horizontal, 18)
        .padding(.top, 18)
        .padding(.bottom, 30)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(mobileTheme.canvas)
    }

    private var voiceOrbTint: Color {
        if call.errorCode != nil {
            return mobileTheme.danger
        }
        if call.phase == .paused || call.muted {
            return mobileTheme.secondary
        }
        return mobileTheme.action
    }

    private var isOrbEnergetic: Bool {
        call.phase == .connected && !call.muted && (call.responseStage == "speaking" || !call.activity.isEmpty || !call.responseID.isEmpty)
    }

    private var status: String {
        if call.phase == .connecting {
            return "正在连接"
        }
        if call.phase == .recovering {
            return "正在重新连接"
        }
        if call.phase == .paused {
            return "通话已暂停"
        }
        if call.phase == .ending {
            return "正在结束"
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
        if !call.responseID.isEmpty {
            return "正在思考"
        }
        return "正在聆听"
    }

    private var routeTitle: LocalizedStringResource {
        switch call.route {
        case "speaker": "扬声器"
        case "earpiece": "听筒"
        case "bluetooth": "蓝牙"
        case "headset": "耳机"
        default: "系统音频"
        }
    }

    private func elapsed(_ date: Date) -> String {
        let seconds = max(0, Int(date.timeIntervalSince(call.startedAt)))
        return "\(seconds / 60):\(String(format: "%02d", seconds % 60))"
    }

    private func errorMessage(for code: String) -> String {
        let key: String = switch code {
        case "OMNI_CONNECTION_CLOSED", "PROVIDER_UNAVAILABLE", "SERVICE_UNAVAILABLE":
            "语音服务暂时不可用，请稍后重试"
        case "NETWORK", "CONNECT_TIMEOUT", "AUDIO_INTERRUPTED":
            "通话已中断，请重试"
        case "NO_RESPONSE_AUDIO":
            "这条回复只有文字。"
        case "RESPONSE_FAILED" where call.phase == .connected:
            "这条回复的语音已中断，你可以继续说。"
        case "INPUT_BACKPRESSURE", "EMPTY_UTTERANCE":
            "刚才那句话没收到，请再说一次。"
        case "INPUT_DROPPED" where call.phase == .connected:
            "刚才那句话没收到，请再说一次。"
        case "TIME_LIMIT":
            "本次通话已达到时长上限"
        case "ROUTE_CHANGE_FAILED", "PLAYBACK_FAILED", "UNSUPPORTED_FORMAT", "AUDIO_UNAVAILABLE":
            "音频设备暂时不可用，请重试"
        case "MICROPHONE_PERMISSION_DENIED":
            "请在系统设置中允许使用麦克风"
        default:
            code.range(of: "^[A-Z][A-Z0-9_]+$", options: .regularExpression) == nil
                ? code : "语音通话失败，请重试"
        }
        return AppLocalization.string(key, locale: locale)
    }

    private func control(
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
}

private extension RealtimeVoiceCallView {
    private func clarificationCard(_ clarification: ClarificationRequest) -> some View {
        ClarificationCard(clarification: clarification, isSubmitting: call.respondingToIntervention,
                          errorMessage: call.errorCode, onRespond: { action, submission in
                              Task { await call.submitClarification(action: action, submission: submission) }
                          }).id(clarification.id)
    }

    private func approvalCard(_ approval: RealtimeVoiceApproval) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(AppLocalization.string("需要你确认继续", locale: locale))
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
            Text(approval.actionId)
                .font(.subheadline.weight(.medium))
            HStack(spacing: 10) {
                Button(AppLocalization.string("允许继续", locale: locale)) { Task { await call.respondToApproval(approved: true) } }
                    .buttonStyle(.borderedProminent)
                    .tint(mobileTheme.action)
                    .disabled(call.respondingToIntervention)
                Button(AppLocalization.string("取消", locale: locale)) { Task { await call.respondToApproval(approved: false) } }
                    .buttonStyle(.bordered)
                    .disabled(call.respondingToIntervention)
                Spacer(minLength: 0)
            }
        }
        .padding(14)
        .background(mobileTheme.panel, in: .rect(cornerRadius: 18))
    }
}

struct RealtimeVoiceMiniBar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let call: RealtimeVoiceCall

    @Environment(\.locale) private var locale

    var body: some View {
        HStack(spacing: 12) {
            Button { call.expand() } label: {
                HStack(spacing: 12) {
                    Image(systemName: "waveform").foregroundStyle(mobileTheme.action)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(call.name.isEmpty ? AppLocalization.string("语音通话", locale: locale) : call.name)
                            .font(.subheadline.weight(.medium))
                            .lineLimit(1)
                        Text(AppLocalization.string(
                            call.phase == .paused ? "通话已暂停 · 点击重新连上"
                                : call.phase == .recovering ? "正在重新连接"
                                : call.phase == .connecting ? "正在连接"
                                : call.muted ? "已静音 · 仍可听见回复" : "通话进行中",
                            locale: locale
                        ))
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                    }
                    Spacer()
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel("返回语音通话")
            Button("结束通话", systemImage: "phone.down.fill") { Task { await call.end() } }
                .labelStyle(.iconOnly)
                .foregroundStyle(.white)
                .frame(width: 38, height: 38)
                .background(mobileTheme.danger, in: .circle)
        }
        .padding(.horizontal, 14)
        .frame(height: 62)
        .background(.regularMaterial, in: .rect(cornerRadius: 18))
        .padding(.horizontal, 16)
    }
}

private struct RealtimeVoiceOrbView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let tint: Color
    let muted: Bool
    let activePulse: Bool
    let energetic: Bool

    var body: some View {
        TimelineView(.animation(paused: !activePulse)) { timeline in
            let period = energetic ? 1.05 : 1.7
            let angle = (timeline.date.timeIntervalSinceReferenceDate / period) * (.pi * 2)
            let wave = activePulse ? CGFloat((sin(angle) + 1) * 0.5) : 0
            let outerScale: CGFloat = activePulse ? (0.96 + wave * (energetic ? 0.22 : 0.12)) : 1.0
            let middleScale: CGFloat = activePulse ? (0.98 + wave * (energetic ? 0.13 : 0.07)) : 1.0

            ZStack {
                Circle()
                    .fill(tint.opacity(energetic ? 0.14 : 0.08))
                    .frame(width: 212, height: 212)
                    .scaleEffect(outerScale)
                Circle()
                    .fill(tint.opacity(energetic ? 0.22 : 0.14))
                    .frame(width: 184, height: 184)
                    .scaleEffect(middleScale)
                Circle()
                    .fill(mobileTheme.accentSoft)
                    .frame(width: 156, height: 156)
                Image(systemName: muted ? "mic.slash" : "waveform")
                    .font(.system(size: 56, weight: .light))
                    .foregroundStyle(tint)
                    .symbolEffect(.variableColor.iterative, isActive: activePulse && energetic)
            }
        }
    }
}
