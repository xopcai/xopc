import SwiftUI

struct RealtimeVoiceMiniBar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let call: RealtimeVoiceCall

    private var orbTint: Color {
        if call.errorCode != nil {
            return mobileTheme.danger
        }
        if call.phase == .paused || call.muted || call.held {
            return mobileTheme.secondary
        }
        return mobileTheme.action
    }

    private var isEnergetic: Bool {
        call.phase == .connected && !call.muted && !call.held && (call.responseStage == "speaking" || !call.activity.isEmpty)
    }

    var body: some View {
        HStack(spacing: 10) {
            Button { call.expand() } label: {
                HStack(spacing: 10) {
                    RealtimeVoiceOrbView(
                        tint: orbTint,
                        muted: call.muted || call.held,
                        activePulse: !reduceMotion && call.phase == .connected && !call.muted && !call.held,
                        energetic: isEnergetic,
                        diameter: 38,
                        showRipple: false,
                        showMuteGlyph: true
                    )
                    .accessibilityHidden(true)

                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(call.name.isEmpty ? AppLocalization.string("语音通话", locale: locale) : call.name)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(mobileTheme.foreground)
                                .lineLimit(1)
                            TimelineView(.periodic(from: call.connectedAt ?? call.startedAt, by: 1)) { context in
                                Text(RealtimeVoiceCallView.formattedDuration(call.elapsedDuration(at: context.date)))
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(mobileTheme.tertiary)
                                    .contentTransition(.numericText())
                            }
                            AigcBadgePill(variant: .tag)
                        }
                        Text(AppLocalization.string(
                            call.phase == .paused ? "通话已暂停 · 点击重新连上"
                                : call.phase == .recovering ? "正在重新连接"
                                : call.phase == .connecting ? "正在连接"
                                : call.held ? "通话已保持"
                                : call.muted ? "已静音 · 仍可听见回复"
                                : call.responseStage == "speaking" ? "正在说话"
                                : "点击返回声场",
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
            .accessibilityLabel(AppLocalization.string("返回语音通话", locale: locale))

            Button {
                call.setMuted(!call.muted)
            } label: {
                Image(systemName: call.muted ? "mic.slash.fill" : "mic")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(call.muted ? mobileTheme.panel : mobileTheme.foreground)
                    .frame(width: 38, height: 38)
                    .background(call.muted ? mobileTheme.foreground : mobileTheme.input, in: .circle)
            }
            .buttonStyle(.plain)
            .disabled(call.phase != .connected)
            .accessibilityLabel(AppLocalization.string(call.muted ? "取消静音" : "静音", locale: locale))
            .accessibilityIdentifier("voice-mini-bar-mute")

            Button {
                Task { await call.end() }
            } label: {
                Image(systemName: "phone.down.fill")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Color.white)
                    .frame(width: 38, height: 38)
                    .background(mobileTheme.danger, in: .circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(AppLocalization.string("结束通话", locale: locale))
            .accessibilityIdentifier("voice-mini-bar-end")
        }
        .padding(.horizontal, 11)
        .frame(height: 60)
        .background(mobileTheme.panel, in: .capsule)
        .padding(.horizontal, 16)
    }
}
