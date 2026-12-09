import SwiftUI

/// Compact circular chat-header entry button for an active managed/extension browser session,
/// featuring an amber attention badge when `status == .needsUser`.
struct BrowserLiveHeaderButton: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let status: BrowserPreviewStatus
    let action: () -> Void

    private var needsUser: Bool {
        status.resolvedStatus == .needsUser
    }

    private var badgeColor: Color {
        switch status.resolvedStatus {
        case .needsUser: mobileTheme.onAttention
        case .human: mobileTheme.success
        case .running: mobileTheme.action
        case .ended: mobileTheme.secondary
        }
    }

    var body: some View {
        Button(action: action) {
            ZStack(alignment: .topTrailing) {
                Image(systemName: "globe")
                    .font(.title3)
                    .foregroundStyle(needsUser ? mobileTheme.onAttention : mobileTheme.foreground)
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())

                Circle()
                    .fill(badgeColor)
                    .frame(width: 9, height: 9)
                    .padding(.top, 8)
                    .padding(.trailing, 8)
                    .accessibilityHidden(true)
            }
        }
        .buttonStyle(MobilePressStyle(
            radius: 22,
            restingBackground: needsUser ? mobileTheme.attention : mobileTheme.panel
        ))
        .accessibilityLabel(needsUser ? "浏览器等待接管" : "查看实时浏览器")
        .accessibilityIdentifier("chat-header-browser-live")
    }
}

struct ChatBrowserActivityCard: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let status: BrowserPreviewStatus
    let isBusy: Bool
    let onOpen: () -> Void
    let onTakeover: () -> Void
    let onStop: () -> Void

    private var waiting: Bool {
        status.resolvedStatus == .needsUser
    }

    private var needsSourceDevice: Bool {
        waiting && status.mode == .extension
    }

    private var title: LocalizedStringKey {
        switch status.outcome {
        case "stopped": return "Browser task stopped"
        case "completed": return "Browser task finished"
        case "incomplete": return "Browser task incomplete"
        default: break
        }
        if waiting {
            return "浏览器需要你接管"
        }
        if status.resolvedStatus == .human {
            return "人工操作中"
        }
        if status.assistanceId != nil {
            return "正在恢复浏览器操作"
        }
        return "正在使用浏览器"
    }

    private var detailText: String {
        if status.handoffBrowser == "embedded" {
            return "请在源电脑 xopc 内置浏览器的原标签完成操作，再交还给 Agent。"
        }
        if needsSourceDevice {
            return "需要在电脑的 Chrome 中完成，完成后在扩展里选择「交还给 Agent」"
        }
        let reason = status.reason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let domain = status.displayDomain.trimmingCharacters(in: .whitespacesAndNewlines)
        if !reason.isEmpty, !domain.isEmpty {
            return "\(domain) · \(reason)"
        }
        if !reason.isEmpty {
            return reason
        }
        if !domain.isEmpty {
            return domain
        }
        return waiting ? "需要你在浏览器中完成登录或验证操作" : ""
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Image(systemName: waiting ? "hand.raised" : "globe")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.onAttention)
                    .frame(width: 32, height: 32)
                    .background(mobileTheme.onAttention.opacity(0.14), in: Circle())
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    if !detailText.isEmpty {
                        Text(verbatim: detailText)
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(2)
                    }
                }
                Spacer(minLength: 0)
            }

            if status.available, !needsSourceDevice, !status.isPrivacyPaused {
                HStack(spacing: 8) {
                    Button(action: waiting ? onTakeover : onOpen) {
                        Text(waiting ? "接管浏览器" : "查看实时浏览器")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .padding(.horizontal, 14)
                            .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                            .background(mobileTheme.action, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy)
                    .accessibilityIdentifier("browser-banner-takeover")

                    if status.isManaged {
                        Button(action: onStop) {
                            Text("终止任务")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(mobileTheme.onAttention)
                                .padding(.horizontal, 12)
                                .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                                .background(mobileTheme.onAttention.opacity(0.14), in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .disabled(isBusy)
                        .accessibilityIdentifier("browser-banner-stop")
                    }

                    Spacer(minLength: 0)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(
            mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(waiting ? "browser-takeover-banner" : "browser-activity-card")
    }
}
