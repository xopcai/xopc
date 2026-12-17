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
        case "stopped": return String(localized: "Browser task stopped")
        case "completed": return String(localized: "Browser task finished")
        case "incomplete": return String(localized: "Browser task incomplete")
        default: break
        }
        if waiting {
            return String(localized: "需要你操作网页")
        }
        if status.resolvedStatus == .human {
            return String(localized: "人工操作中")
        }
        if status.assistanceId != nil {
            return String(localized: "正在恢复浏览器操作")
        }
        if let label = status.actionLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
            return label
        }
        return String(localized: "正在浏览网页")
    }

    var detailText: String {
        if status.handoffBrowser == "embedded" {
            return String(localized: "请在源电脑 xopc 内置浏览器的原标签完成操作，再交还给 Agent。")
        }
        if needsSourceDevice {
            return String(localized: "需要在电脑的 Chrome 中完成，完成后在扩展里选择「交还给 Agent」")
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
        return waiting ? String(localized: "需要你在浏览器中完成登录或验证操作") : ""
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
    @State private var confirmingStop = false

    private var presentation: BrowserActivityPresentation {
        BrowserActivityPresentation(status: status, mobileTheme: mobileTheme)
    }

    private var hasInlineThumbnail: Bool {
        status.available && status.isManaged && !status.isPrivacyPaused && thumbnail != nil
    }

    @ViewBuilder
    private var headerIdentity: some View {
        HStack(spacing: 10) {
            Image(systemName: presentation.waiting ? "hand.raised" : "globe")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(presentation.waiting ? mobileTheme.onAttention : mobileTheme.secondary)
                .frame(width: 30, height: 30)
                .background((presentation.waiting ? mobileTheme.onAttention : mobileTheme.secondary).opacity(0.14), in: Circle())
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    if status.available, status.resolvedStatus != .ended {
                        Circle()
                            .fill(presentation.dotColor)
                            .frame(width: 7, height: 7)
                            .accessibilityHidden(true)
                    }
                    Text(verbatim: presentation.headerTitle)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                }
                if !presentation.detailText.isEmpty {
                    Text(verbatim: presentation.detailText)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(2)
                }
            }

            Spacer(minLength: 0)

            if !hasInlineThumbnail, presentation.canOpen, !presentation.waiting {
                Image(systemName: "arrow.up.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .accessibilityHidden(true)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                if !hasInlineThumbnail, presentation.canOpen, !presentation.waiting {
                    Button(action: onOpen) {
                        headerIdentity
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy)
                    .accessibilityLabel(String(localized: "打开浏览器"))
                } else {
                    headerIdentity
                }

                if presentation.canStop {
                    Button { confirmingStop = true } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "stop.fill")
                                .font(.system(size: 8, weight: .bold))
                                .accessibilityHidden(true)
                            Text("停止任务")
                                .font(.caption.weight(.semibold))
                        }
                        .foregroundStyle(mobileTheme.onAttention)
                        .padding(.horizontal, 10)
                        .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                        .background(mobileTheme.onAttention.opacity(0.12), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy || status.browserSessionId?.isEmpty != false)
                    .onChange(of: [status.browserSessionId, status.runId, status.assistanceId]) { _, _ in
                        confirmingStop = false
                    }
                    .accessibilityIdentifier("browser-banner-stop")
                    .confirmationDialog("终止浏览器任务？", isPresented: $confirmingStop, titleVisibility: .visible) {
                        Button("终止任务", role: .destructive, action: onStop)
                        Button("取消", role: .cancel) {}
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)

            if status.available, status.isManaged, !status.isPrivacyPaused,
               let thumbnail
            {
                Button(action: presentation.waiting ? onTakeover : onOpen) {
                    ZStack(alignment: .topTrailing) {
                        Image(uiImage: thumbnail)
                            .resizable()
                            .scaledToFill()
                            .frame(maxWidth: .infinity)
                            .frame(height: status.resolvedPreset == .mobile ? 220 : 176, alignment: .top)
                            .clipped()

                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(.white)
                            .padding(6)
                            .background(Color.black.opacity(0.52), in: Circle())
                            .padding(8)
                    }
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
                .accessibilityLabel("放大查看实时浏览器")
            }

            if presentation.waiting, presentation.canOpen {
                HStack(spacing: 8) {
                    Button(action: onTakeover) {
                        Text(String(localized: "接管浏览器"))
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .padding(.horizontal, 14)
                            .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                            .background(mobileTheme.action, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy)
                    .accessibilityIdentifier("browser-banner-takeover")

                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
            }
        }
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
    @State private var confirmingStop = false

    private var presentation: BrowserActivityPresentation {
        BrowserActivityPresentation(status: status, mobileTheme: mobileTheme)
    }

    var body: some View {
        HStack(spacing: 8) {
            Button(action: presentation.waiting ? onTakeover : onOpen) {
                HStack(spacing: 10) {
                    Image(systemName: presentation.waiting ? "hand.raised" : "globe")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(presentation.waiting ? mobileTheme.onAttention : mobileTheme.secondary)
                        .frame(width: 28, height: 28)
                        .background((presentation.waiting ? mobileTheme.onAttention : mobileTheme.secondary).opacity(0.14), in: Circle())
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

                    if presentation.canOpen, !presentation.waiting {
                        Image(systemName: "arrow.up.right")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary)
                            .accessibilityHidden(true)
                    }
                }
            }
            .buttonStyle(.plain)
            .disabled(isBusy || !presentation.canOpen)
            .accessibilityLabel(presentation.waiting ? String(localized: "接管浏览器") : String(localized: "打开浏览器"))

            if presentation.waiting, presentation.canOpen {
                Button(action: onTakeover) {
                    Text(String(localized: "接管浏览器"))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.onAction)
                        .padding(.horizontal, 10)
                        .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                        .background(mobileTheme.action, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
            }

            if presentation.canStop {
                Button { confirmingStop = true } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "stop.fill")
                            .font(.system(size: 8, weight: .bold))
                            .accessibilityHidden(true)
                        Text("停止任务")
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(mobileTheme.onAttention)
                    .padding(.horizontal, 10)
                    .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                    .background(mobileTheme.onAttention.opacity(0.12), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(isBusy || status.browserSessionId?.isEmpty != false)
                .onChange(of: [status.browserSessionId, status.runId, status.assistanceId]) { _, _ in
                    confirmingStop = false
                }
                .confirmationDialog("终止浏览器任务？", isPresented: $confirmingStop, titleVisibility: .visible) {
                    Button("终止任务", role: .destructive, action: onStop)
                    Button("取消", role: .cancel) {}
                }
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
