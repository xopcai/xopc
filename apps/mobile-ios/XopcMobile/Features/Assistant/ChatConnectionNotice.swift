import SwiftUI

struct ChatConnectionNotice: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let phase: TransportPhase
    let stage: Int
    let syncFailed: Bool
    var isCloud = false
    let onRetry: () -> Void

    private struct Labels {
        let title: String
        var detail: String?
        var action: String?
    }

    private var labels: Labels? {
        if isCloud,
           CloudRuntimeStatus.shared.isWaking
           || CloudRuntimeStatus.shared.insufficientCredits
           || CloudRuntimeStatus.shared.inviteRequired
        {
            return nil
        }
        if phase.isConnected {
            return syncFailed ? Labels(title: "会话同步中断", detail: "会继续自动重试", action: "重试同步") : nil
        }
        if case .blocked = phase {
            return Labels(title: "暂时连不上网关", detail: "请检查连接凭据或版本", action: "立即重连")
        }
        guard stage > 0 else { return nil }
        if phase.isOffline {
            return Labels(title: "手机网络已断开", detail: "网络恢复后会自动重连")
        }
        return stage == 2
            ? Labels(title: "暂时连不上网关", detail: "会继续自动重试", action: "立即重连")
            : Labels(title: "正在重连…")
    }

    private var isCompactProgress: Bool {
        phase.isRecovering && !phase.isBlocked && stage == 1 && !syncFailed
    }

    var body: some View {
        if let labels {
            if isCompactProgress {
                HStack(spacing: 6) {
                    ProgressView()
                        .controlSize(.mini)
                        .tint(mobileTheme.secondary)
                        .accessibilityHidden(true)
                    Text(AppLocalization.string(labels.title, locale: locale))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(mobileTheme.card, in: Capsule())
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.bottom, 4)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("chat-network-notice")
            } else {
                HStack(spacing: 8) {
                    Image(systemName: phase.isOffline ? "wifi.slash" : "arrow.clockwise")
                        .font(.subheadline)
                        .foregroundStyle(mobileTheme.secondary)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(AppLocalization.string(labels.title, locale: locale))
                            .font(.subheadline.weight(.medium))
                        if let detail = labels.detail {
                            Text(AppLocalization.string(detail, locale: locale))
                                .font(.caption)
                                .foregroundStyle(mobileTheme.secondary)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, 8)
                    .accessibilityElement(children: .combine)
                    if let action = labels.action {
                        Button(action: onRetry) {
                            Text(AppLocalization.string(action, locale: locale))
                                .font(.subheadline.weight(.medium))
                                .padding(.horizontal, 8)
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(mobileTheme.action)
                        .accessibilityIdentifier("chat-network-retry")
                    }
                }
                .padding(.leading, 12)
                .padding(.trailing, 4)
                .frame(minHeight: 44)
                .background(mobileTheme.card, in: .rect(cornerRadius: mobileTheme.corner(14)))
                .padding(.bottom, 4)
                .accessibilityIdentifier("chat-network-notice")
            }
        }
    }
}
