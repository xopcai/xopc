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
        .accessibilityLabel(needsUser ? String(localized: "浏览器等待接管") : String(localized: "查看实时浏览器"))
        .accessibilityIdentifier("chat-header-browser-live")
    }
}

private struct BrowserActivityPresentation {
    let status: BrowserPreviewStatus
    let mobileTheme: MobileTheme

    var waiting: Bool {
        status.resolvedStatus == .needsUser
    }

    var needsSourceDevice: Bool {
        waiting && status.mode == .extension
    }

    var canOpen: Bool {
        status.available && !needsSourceDevice && !status.isPrivacyPaused
    }

    var canStop: Bool {
        status.available && status.isManaged && status.resolvedStatus != .ended
    }

    var headerTitle: String {
        switch status.outcome {
        case "stopped": return String(localized: "已停止")
        case "completed": return String(localized: "已完成")
        case "incomplete": return String(localized: "未完成")
        default: break
        }
        if waiting {
            return String(localized: "需要操作")
        }
        if status.resolvedStatus == .human {
            return String(localized: "已接管")
        }
        return String(localized: "运行中")
    }

    var detailText: String {
        if status.handoffBrowser == "embedded" {
            return String(localized: "请在桌面内置浏览器完成操作后交还。")
        }
        if needsSourceDevice {
            return String(localized: "请在电脑 Chrome 中完成并点击交还。")
        }
        let domain = status.displayDomain.trimmingCharacters(in: .whitespacesAndNewlines)
        let reason = status.reason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if waiting, !domain.isEmpty {
            return String(localized: "等待你的操作 · \(domain)")
        }
        if !domain.isEmpty {
            return domain
        }
        if !reason.isEmpty {
            return reason
        }
        return waiting ? String(localized: "等待你在浏览器中完成登录或验证") : ""
    }

    var dotColor: Color {
        if waiting {
            return mobileTheme.onAttention
        }
        if status.resolvedStatus == .human {
            return mobileTheme.action
        }
        return mobileTheme.success
    }
}

struct ChatBrowserActivityCard: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let status: BrowserPreviewStatus
    let isBusy: Bool
    var thumbnail: UIImage?
    let onOpen: () -> Void
    let onTakeover: () -> Void
    let onStop: () -> Void

    private var presentation: BrowserActivityPresentation {
        BrowserActivityPresentation(status: status, mobileTheme: mobileTheme)
    }

    private var hasInlineThumbnail: Bool {
        status.available && status.isManaged && !status.isPrivacyPaused && thumbnail != nil
    }

    private var headerIdentity: some View {
        HStack(spacing: 10) {
            Image(systemName: "globe")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(presentation.waiting ? mobileTheme.onAttention : mobileTheme.action)
                .frame(width: 32, height: 32)
                .background((presentation.waiting ? mobileTheme.onAttention : mobileTheme.action).opacity(0.14), in: Circle())
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(String(localized: "浏览器"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    if status.available, status.resolvedStatus != .ended {
                        Circle()
                            .fill(presentation.dotColor)
                            .frame(width: 6, height: 6)
                            .accessibilityHidden(true)
                    }
                    Text(verbatim: presentation.headerTitle)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(presentation.waiting ? mobileTheme.onAttention : mobileTheme.secondary)
                        .lineLimit(1)
                }
                if !presentation.detailText.isEmpty {
                    Text(verbatim: presentation.detailText)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }

            Spacer(minLength: 0)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                headerIdentity

                if presentation.canStop {
                    Button(action: onStop) {
                        HStack(spacing: 4) {
                            Image(systemName: "record.circle")
                                .font(.caption2.weight(.semibold))
                                .accessibilityHidden(true)
                            Text("停止")
                                .font(.caption.weight(.semibold))
                        }
                        .foregroundStyle(mobileTheme.danger)
                        .padding(.horizontal, 10)
                        .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                        .background(mobileTheme.danger.opacity(0.12), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy || status.browserSessionId?.isEmpty != false)
                    .accessibilityIdentifier("browser-banner-stop")
                }
            }

            if status.available, status.isManaged, !status.isPrivacyPaused,
               let thumbnail
            {
                Button(action: presentation.waiting ? onTakeover : onOpen) {
                    Image(uiImage: thumbnail)
                        .resizable()
                        .scaledToFill()
                        .frame(maxWidth: .infinity)
                        .frame(height: status.resolvedPreset == .mobile ? 210 : 172, alignment: .top)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .strokeBorder(Color.primary.opacity(0.08), lineWidth: 1)
                        )
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
                .accessibilityLabel("打开浏览器视图")
            }

            if presentation.canOpen {
                Button(action: presentation.waiting ? onTakeover : onOpen) {
                    Text(presentation.waiting ? String(localized: "接管浏览器") : String(localized: "打开标签页"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(presentation.waiting ? mobileTheme.onAction : mobileTheme.foreground)
                        .frame(maxWidth: .infinity, minHeight: 38)
                        .background(
                            presentation.waiting ? mobileTheme.action : Color.primary.opacity(0.08),
                            in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                        )
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
                .accessibilityIdentifier(presentation.waiting ? "browser-banner-takeover" : "browser-banner-open")
            }
        }
        .padding(12)
        .background(
            presentation.waiting ? mobileTheme.attention : mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
        .clipShape(RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(presentation.waiting ? "browser-takeover-banner" : "browser-activity-card")
    }
}

struct ChatFloatingBrowserBar: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let status: BrowserPreviewStatus
    let isBusy: Bool
    let onOpen: () -> Void
    let onTakeover: () -> Void
    let onStop: () -> Void

    private var presentation: BrowserActivityPresentation {
        BrowserActivityPresentation(status: status, mobileTheme: mobileTheme)
    }

    var body: some View {
        HStack(spacing: 8) {
            Button(action: presentation.waiting ? onTakeover : onOpen) {
                HStack(spacing: 10) {
                    Image(systemName: "globe")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(presentation.waiting ? mobileTheme.onAttention : mobileTheme.action)
                        .frame(width: 28, height: 28)
                        .background((presentation.waiting ? mobileTheme.onAttention : mobileTheme.action).opacity(0.14), in: Circle())
                        .accessibilityHidden(true)

                    VStack(alignment: .leading, spacing: 1) {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(presentation.dotColor)
                                .frame(width: 6, height: 6)
                                .accessibilityHidden(true)
                            Text(verbatim: presentation.headerTitle)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(mobileTheme.foreground)
                                .lineLimit(1)
                        }
                        if !presentation.detailText.isEmpty {
                            Text(verbatim: presentation.detailText)
                                .font(.caption2)
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(1)
                        }
                    }

                    Spacer(minLength: 0)
                }
            }
            .buttonStyle(.plain)
            .disabled(isBusy || !presentation.canOpen)
            .accessibilityLabel(presentation.waiting ? String(localized: "接管浏览器") : String(localized: "打开标签页"))

            if presentation.canOpen {
                Button(action: presentation.waiting ? onTakeover : onOpen) {
                    Text(presentation.waiting ? String(localized: "接管") : String(localized: "打开"))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(presentation.waiting ? mobileTheme.onAction : mobileTheme.foreground)
                        .padding(.horizontal, 10)
                        .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                        .background(
                            presentation.waiting ? mobileTheme.action : Color.primary.opacity(0.08),
                            in: Capsule()
                        )
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
            }

            if presentation.canStop {
                Button(action: onStop) {
                    HStack(spacing: 4) {
                        Image(systemName: "record.circle")
                            .font(.caption2.weight(.semibold))
                            .accessibilityHidden(true)
                        Text("停止")
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(mobileTheme.danger)
                    .padding(.horizontal, 10)
                    .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                    .background(mobileTheme.danger.opacity(0.12), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(isBusy || status.browserSessionId?.isEmpty != false)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(
            presentation.waiting ? mobileTheme.attention : mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-floating-browser-bar")
    }
}
