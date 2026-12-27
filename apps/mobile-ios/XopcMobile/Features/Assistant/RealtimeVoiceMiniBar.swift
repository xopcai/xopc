import AVKit
import PhotosUI
import SwiftUI
import UIKit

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
