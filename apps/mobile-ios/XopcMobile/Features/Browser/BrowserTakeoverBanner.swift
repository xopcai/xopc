// swiftlint:disable file_length
import SwiftUI

/// Compact circular chat-header entry button for an active managed/extension browser session,
/// featuring an amber attention badge when `status == .needsUser`.
struct BrowserLiveHeaderButton: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let status: BrowserPreviewStatus
    let action: () -> Void

    private var needsUser: Bool {
        status.resolvedStatus == .needsUser || status.isApprovalPending
    }

    private var badgeColor: Color {
        if status.isPrivacyPaused || status.isStopped {
            return mobileTheme.secondary
        }
        if needsUser {
            return mobileTheme.onAttention
        }
        switch status.resolvedStatus {
        case .needsUser: return mobileTheme.onAttention
        case .human: return mobileTheme.success
        case .running: return mobileTheme.action
        case .ended: return mobileTheme.secondary
        }
    }

    var body: some View {
        Button(action: action) {
            ZStack(alignment: .topTrailing) {
                Image(systemName: status.isPrivacyPaused ? "eye.slash" : "globe")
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
        .accessibilityLabel(needsUser ? String(localized: "需要你操作网页") : String(localized: "查看实时画面"))
        .accessibilityIdentifier("chat-header-browser-live")
    }
}

/// Neutral-at-rest stop pill with a square icon that highlights soft red on press.
struct BrowserSubtleStopButtonStyle: ButtonStyle {
    let mobileTheme: MobileTheme
    var darkSurface = false

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed
        configuration.label
            .foregroundStyle(
                pressed
                    ? mobileTheme.danger
                    : (darkSurface ? Color.white.opacity(0.78) : mobileTheme.secondary)
            )
            .padding(.horizontal, 10)
            .frame(minHeight: 30)
            .background(
                pressed
                    ? mobileTheme.dangerSoft
                    : (darkSurface ? Color.white.opacity(0.12) : Color.primary.opacity(0.06)),
                in: Capsule()
            )
            .animation(.easeOut(duration: 0.12), value: pressed)
    }
}

private struct BrowserActivityPresentation {
    let status: BrowserPreviewStatus
    let mobileTheme: MobileTheme

    var site: String {
        status.displayDomain.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var isStopped: Bool {
        status.isStopped
    }

    var isPrivacyPaused: Bool {
        status.isPrivacyPaused && !status.isOwnControl
    }

    var isHuman: Bool {
        status.resolvedStatus == .human && !isStopped
    }

    var isWaiting: Bool {
        status.resolvedStatus == .needsUser && !isStopped && !status.isResumingAssistance
    }

    var isResuming: Bool {
        status.isResumingAssistance && !isStopped
    }

    var isChromeNeedsUser: Bool {
        isWaiting && status.mode == .extension && status.handoffBrowser != "embedded"
    }

    var isEmbeddedNeedsUser: Bool {
        isWaiting && status.handoffBrowser == "embedded"
    }

    var isManagedNeedsUser: Bool {
        isWaiting && status.mode == .managed
    }

    var isRunning: Bool {
        status.available && !isStopped && !isWaiting && !isHuman && !status.isApprovalPending && status.resolvedStatus != .ended
    }

    var canStop: Bool {
        status.available
            && status.isManaged
            && !isStopped
            && status.resolvedStatus != .ended
            && !isHuman
            && !status.isApprovalPending
    }

    var canOpenWatch: Bool {
        status.available && !isStopped && !isPrivacyPaused && !isEmbeddedNeedsUser
    }

    var canResumeManaged: Bool {
        isManagedNeedsUser
            && !status.isApprovalPending
            && !status.isTakeoverPending
            && (status.canResumeManagedWait || status.assistanceId?.isEmpty == false)
    }

    var canResumeExtension: Bool {
        isChromeNeedsUser && !status.isApprovalPending && !status.isTakeoverPending
    }

    var canUseInlineVault: Bool {
        isWaiting
            && !isResuming
            && !isStopped
            && !isPrivacyPaused
            && !status.isApprovalPending
            && !status.isTakeoverPending
            && status.assistanceVaultAvailable == true
            && status.assistanceId?.isEmpty == false
            && (status.assistanceCategory == .login || status.assistanceCategory == .mfa)
    }

    var badgeIconName: String {
        if isPrivacyPaused {
            return "eye.slash"
        }
        if isStopped {
            return "stop.fill"
        }
        if status.outcome == "completed" {
            return "checkmark"
        }
        if status.outcome == "incomplete" {
            return "exclamationmark.circle"
        }
        if status.isApprovalPending {
            return "checkmark.shield"
        }
        if isHuman {
            return "hand.raised"
        }
        if isWaiting {
            switch status.assistanceCategory {
            case .login: return "key.fill"
            case .form: return "square.and.pencil"
            case .payment: return "creditcard"
            case .captcha, .mfa, .confirmation: return "checkmark.shield"
            default: return isChromeNeedsUser ? "key.fill" : "hand.raised"
            }
        }
        return "globe"
    }

    var badgeForeground: Color {
        if isPrivacyPaused || isStopped {
            return mobileTheme.secondary
        }
        if status.outcome == "completed" {
            return mobileTheme.success
        }
        if isWaiting || status.isApprovalPending || status.outcome == "incomplete" {
            return mobileTheme.onAttention
        }
        return mobileTheme.action
    }

    var badgeBackground: Color {
        if isPrivacyPaused || isStopped {
            return Color.primary.opacity(0.08)
        }
        if status.outcome == "completed" {
            return mobileTheme.successSoft
        }
        if isWaiting || status.isApprovalPending || status.outcome == "incomplete" {
            return mobileTheme.onAttention.opacity(0.16)
        }
        return mobileTheme.action.opacity(0.14)
    }

    var cardBackground: Color {
        if isPrivacyPaused || isStopped {
            return mobileTheme.panel
        }
        if isWaiting || status.isApprovalPending {
            return mobileTheme.attention
        }
        return mobileTheme.panel
    }

    var titleText: String {
        if isPrivacyPaused {
            return String(localized: "画面已自动隐藏")
        }
        if isStopped {
            return String(localized: "已停止任务")
        }
        if status.outcome == "completed" {
            return String(localized: "已完成")
        }
        if status.outcome == "incomplete" {
            return String(localized: "未完成")
        }
        if status.isApprovalPending {
            return String(localized: "确认后继续")
        }
        if status.isTakeoverPending {
            return String(localized: "正在切换控制…")
        }
        if isHuman {
            return site.isEmpty ? String(localized: "你正在操作网页") : String(localized: "你正在操作 \(site)")
        }
        if isResuming {
            return String(localized: "已交还，正在继续处理")
        }
        if isChromeNeedsUser, !canUseInlineVault {
            if status.assistanceCategory == .form {
                return site.isEmpty ? String(localized: "请在电脑 Chrome 中补充填写") : String(localized: "请在电脑 Chrome 中补充填写 \(site)")
            }
            return site.isEmpty ? String(localized: "请在电脑 Chrome 中登录") : String(localized: "请在电脑 Chrome 中登录 \(site)")
        }
        if isEmbeddedNeedsUser {
            return site.isEmpty ? String(localized: "请在电脑上继续操作") : String(localized: "请在电脑上继续操作 \(site)")
        }
        if isWaiting {
            return managedAssistanceTitle
        }
        if let localized = localizedActionLabel(status.actionLabel) {
            return localized
        }
        return site.isEmpty ? String(localized: "正在处理网页") : String(localized: "正在处理 \(site)")
    }

    private var managedAssistanceTitle: String {
        let suffix = site.isEmpty ? "" : " \(site)"
        switch status.assistanceCategory {
        case .login: return String(localized: "需要你登录") + suffix
        case .form: return String(localized: "需要你补充填写") + suffix
        case .captcha: return String(localized: "需要你完成安全验证") + suffix
        case .mfa: return String(localized: "需要你完成二次验证") + suffix
        case .payment: return String(localized: "需要你确认支付") + suffix
        case .confirmation: return String(localized: "需要你确认操作") + suffix
        case .other, nil: return String(localized: "需要你操作") + suffix
        }
    }

    var subtitleText: String {
        if isPrivacyPaused {
            let owner = status.controlOwner?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let actor = owner.isEmpty ? String(localized: "另一台设备") : owner
            return site.isEmpty
                ? String(localized: "\(actor)正在操作")
                : String(localized: "\(actor)正在操作 \(site)")
        }
        if isStopped {
            return site.isEmpty ? String(localized: "已结束本次网页操作") : site
        }
        if isHuman {
            return String(localized: "助手已暂停，完成后可交回")
        }
        if canUseInlineVault {
            let reason = status.reason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !reason.isEmpty {
                return reason
            }
            return status.assistanceCategory == .mfa
                ? String(localized: "可直接在手机安全填入验证码，助手不可见内容")
                : String(localized: "可直接在手机通过密码本安全登录，无需切到浏览器")
        }
        if isChromeNeedsUser {
            return String(localized: "任务运行在你电脑的 Chrome 中，在电脑登录后这里会自动同步")
        }
        if isEmbeddedNeedsUser {
            return String(localized: "请在桌面内置浏览器完成操作后交还。")
        }
        if isWaiting {
            let reason = status.reason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !reason.isEmpty {
                return reason
            }
            switch status.assistanceCategory {
            case .login: return String(localized: "登录或扫码完成后会自动继续原任务")
            case .form: return String(localized: "填写并提交后会自动继续原任务")
            case .payment: return String(localized: "请在网页核对金额并完成支付，助手绝不代付")
            default: return String(localized: "完成后交给助手即可继续原任务")
            }
        }
        if status.isApprovalPending {
            return site.isEmpty ? String(localized: "等待你的确认") : site
        }
        if status.isChromeExtension, !site.isEmpty {
            return "Chrome · \(site)"
        }
        return site
    }

    var managedPrimaryTakeoverLabel: String {
        switch status.assistanceCategory {
        case .login: String(localized: "去登录")
        case .form: String(localized: "去填写")
        case .payment: String(localized: "去核对支付")
        default: String(localized: "我来操作")
        }
    }

    var managedSecondaryResumeLabel: String {
        status.assistanceCategory == .login
            ? String(localized: "已扫码，继续")
            : String(localized: "已完成，继续")
    }
}

private extension BrowserActivityPresentation {
    private static let actionLabelMap: [String: LocalizedStringResource] = [
        "Opening page": "正在打开网页",
        "Inspecting page": "正在查看页面",
        "Reading page": "正在读取页面内容",
        "Reading page data": "正在提取页面数据",
        "Working on page": "正在操作网页",
        "Clicking element": "正在点击元素",
        "Filling saved login": "正在填入已保存的账号",
        "Filling field": "正在填写表单",
        "Waiting for page": "正在等待页面加载",
        "Reloading page": "正在刷新页面",
        "Uploading file": "正在上传文件"
    ]

    private func localizedActionLabel(_ raw: String?) -> String? {
        guard let label = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty else {
            return nil
        }
        if label.hasPrefix("Opening ") {
            return "正在打开 \(label.dropFirst(8))"
        }
        if label.hasPrefix("Searching ") {
            return "正在搜索 \(label.dropFirst(10))"
        }
        if label.hasPrefix("Running ") {
            return "正在调用 \(label.dropFirst(8))"
        }
        if label.hasPrefix("Pressing ") {
            return "正在按键 \(label.dropFirst(9))"
        }
        if let mapped = Self.actionLabelMap[label] {
            return AppLocalization.resolve(mapped)
        }
        return label
    }
}

struct ChatBrowserActivityCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    let status: BrowserPreviewStatus
    let isBusy: Bool
    var thumbnail: UIImage?
    let onOpen: () -> Void
    let onTakeover: () -> Void
    let onStop: () -> Void
    var onHandback: (() -> Void)?
    var onVaultSignIn: (() -> Void)?

    private var presentation: BrowserActivityPresentation {
        BrowserActivityPresentation(status: status, mobileTheme: mobileTheme)
    }

    private var visibleThumbnail: UIImage? {
        guard scenePhase == .active,
              status.available,
              status.isManaged,
              !presentation.isPrivacyPaused,
              !presentation.isStopped,
              status.resolvedStatus == .running || status.resolvedStatus == .needsUser
        else { return nil }
        return thumbnail
    }

    private var showLiveDot: Bool {
        presentation.isRunning && !presentation.isPrivacyPaused && !status.isTakeoverPending
    }

    var body: some View {
        if presentation.isPrivacyPaused {
            privacyCard
        } else {
            standardCard
        }
    }

    private var privacyCard: some View {
        HStack(spacing: 10) {
            Image(systemName: "eye.slash")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
                .frame(width: 34, height: 34)
                .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: presentation.titleText)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                Text(verbatim: presentation.subtitleText)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(2)
            }

            Spacer(minLength: 0)
        }
        .padding(12)
        .background(
            mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("browser-privacy-card")
    }

    private var standardCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                headerIdentity
                trailingHeaderAction
            }

            if let image = visibleThumbnail {
                inlineThumbnailPreview(image)
                    .transition(
                        reduceMotion
                            ? .opacity
                            : .opacity.combined(with: .scale(scale: 0.98, anchor: .top))
                    )
            }

            actionButtonsRow
        }
        .padding(12)
        .background(
            presentation.cardBackground,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
        .clipShape(RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
        .animation(MobileMotion.spring(reduceMotion: reduceMotion), value: visibleThumbnail != nil)
        .animation(MobileMotion.spring(reduceMotion: reduceMotion), value: presentation.isStopped)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(presentation.isWaiting ? "browser-takeover-banner" : "browser-activity-card")
    }

    private var headerIdentity: some View {
        HStack(spacing: 10) {
            ZStack(alignment: .bottomTrailing) {
                Image(systemName: presentation.badgeIconName)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(presentation.badgeForeground)
                    .frame(width: 34, height: 34)
                    .background(presentation.badgeBackground, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                if showLiveDot {
                    Circle()
                        .fill(mobileTheme.success)
                        .frame(width: 8, height: 8)
                        .offset(x: 1, y: 1)
                }
            }
            .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: presentation.titleText)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(2)
                if !presentation.subtitleText.isEmpty {
                    Text(verbatim: presentation.subtitleText)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(2)
                        .truncationMode(.middle)
                }
            }

            Spacer(minLength: 0)
        }
    }

    @ViewBuilder
    private var trailingHeaderAction: some View {
        if presentation.isHuman, status.isManaged, let onHandback {
            Button(action: onHandback) {
                Text("交给助手")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.onAction)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 30)
                    .background(mobileTheme.action, in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(isBusy)
            .accessibilityIdentifier("browser-banner-handback")
        } else if presentation.canStop {
            Button(action: onStop) {
                HStack(spacing: 4) {
                    Image(systemName: "stop.fill")
                        .font(.caption2.weight(.semibold))
                        .accessibilityHidden(true)
                    Text("停止")
                        .font(.caption.weight(.medium))
                }
            }
            .buttonStyle(BrowserSubtleStopButtonStyle(mobileTheme: mobileTheme))
            .disabled(isBusy || status.browserSessionId?.isEmpty != false)
            .accessibilityIdentifier("browser-banner-stop")
        }
    }
}

private extension ChatBrowserActivityCard {
    private func inlineThumbnailPreview(_ image: UIImage) -> some View {
        Button(action: presentation.isManagedNeedsUser ? onTakeover : onOpen) {
            VStack(spacing: 0) {
                if !presentation.site.isEmpty {
                    thumbnailTitleBar
                }

                ZStack(alignment: .topTrailing) {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                        .frame(maxWidth: .infinity)
                        .frame(maxHeight: 168, alignment: .top)
                        .clipped()

                    if status.resolvedStatus == .running {
                        HStack(spacing: 4) {
                            Circle()
                                .fill(mobileTheme.success)
                                .frame(width: 6, height: 6)
                            Text("实时画面")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(.white)
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Color.black.opacity(0.62), in: Capsule())
                        .padding(8)
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(isBusy)
        .accessibilityLabel(String(localized: "查看实时画面"))
    }

    private var thumbnailTitleBar: some View {
        HStack(spacing: 6) {
            HStack(spacing: 3) {
                ForEach(0 ..< 3, id: \.self) { _ in
                    Circle()
                        .fill(mobileTheme.secondary.opacity(0.35))
                        .frame(width: 5, height: 5)
                }
            }
            .accessibilityHidden(true)
            Text(verbatim: presentation.site)
                .font(.caption2.monospaced())
                .foregroundStyle(mobileTheme.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 4)
            Image(systemName: "arrow.up.left.and.arrow.down.right")
                .font(.caption2)
                .foregroundStyle(mobileTheme.secondary)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 8)
        .frame(height: 22)
        .background(mobileTheme.grouped)
    }

    @ViewBuilder
    private var actionButtonsRow: some View {
        if presentation.canUseInlineVault, let onVaultSignIn {
            let primaryLabel = status.assistanceCategory == .mfa
                ? String(localized: "安全填入验证码")
                : String(localized: "密码本安全登录")
            HStack(spacing: 8) {
                Button(action: onVaultSignIn) {
                    Text(verbatim: primaryLabel)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.onAction)
                        .frame(maxWidth: .infinity, minHeight: 38)
                        .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
                .accessibilityIdentifier("browser-banner-vault-action")

                if presentation.isChromeNeedsUser, let onHandback {
                    Button(action: onHandback) {
                        Text("已在电脑完成，继续")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.foreground)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 38)
                            .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy)
                    .accessibilityIdentifier("browser-banner-extension-handback")
                } else if presentation.isManagedNeedsUser {
                    Button(action: onTakeover) {
                        Text("去浏览器操作")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.foreground)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 38)
                            .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy)
                    .accessibilityIdentifier("browser-banner-takeover")
                }
            }
        } else if presentation.isChromeNeedsUser {
            // Cross-device Desktop Chrome: Primary-left ("已在电脑完成，继续") / Secondary-right ("查看画面")
            HStack(spacing: 8) {
                if let onHandback {
                    Button(action: onHandback) {
                        Text("已在电脑完成，继续")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .frame(maxWidth: .infinity, minHeight: 38)
                            .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy)
                    .accessibilityIdentifier("browser-banner-extension-handback")
                }

                Button(action: onOpen) {
                    Text("查看画面")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 38)
                        .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
                .accessibilityIdentifier("browser-banner-open")
            }
        } else if presentation.isManagedNeedsUser, !status.isApprovalPending, !status.isTakeoverPending {
            // Managed needs_user: Primary-left (去登录 / 去填写 / 我来操作) + Secondary-right (已扫码，继续 / 已完成，继续)
            HStack(spacing: 8) {
                Button(action: onTakeover) {
                    Text(verbatim: presentation.managedPrimaryTakeoverLabel)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.onAction)
                        .frame(maxWidth: .infinity, minHeight: 38)
                        .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
                .accessibilityIdentifier("browser-banner-takeover")

                if presentation.canResumeManaged, let onHandback {
                    Button(action: onHandback) {
                        Text(verbatim: presentation.managedSecondaryResumeLabel)
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.foreground)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 38)
                            .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy)
                    .accessibilityIdentifier("browser-banner-resume")
                }
            }
        } else if presentation.canOpenWatch, visibleThumbnail == nil, !presentation.isHuman, !status.isApprovalPending {
            Button(action: onOpen) {
                Text("查看画面")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(maxWidth: .infinity, minHeight: 38)
                    .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(isBusy)
            .accessibilityIdentifier("browser-banner-open")
        }
    }
}

struct ChatFloatingBrowserBar: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let status: BrowserPreviewStatus
    let isBusy: Bool
    let onOpen: () -> Void
    let onTakeover: () -> Void
    let onStop: () -> Void
    var onHandback: (() -> Void)?
    var onVaultSignIn: (() -> Void)?

    private var presentation: BrowserActivityPresentation {
        BrowserActivityPresentation(status: status, mobileTheme: mobileTheme)
    }

    var body: some View {
        HStack(spacing: 8) {
            Button(action: presentation.isManagedNeedsUser ? onTakeover : onOpen) {
                HStack(spacing: 10) {
                    Image(systemName: presentation.badgeIconName)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(presentation.badgeForeground)
                        .frame(width: 28, height: 28)
                        .background(presentation.badgeBackground, in: Circle())
                        .accessibilityHidden(true)

                    VStack(alignment: .leading, spacing: 1) {
                        Text(verbatim: presentation.titleText)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        if !presentation.subtitleText.isEmpty {
                            Text(verbatim: presentation.subtitleText)
                                .font(.caption2)
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(1)
                        }
                    }

                    Spacer(minLength: 0)
                }
            }
            .buttonStyle(.plain)
            .disabled(isBusy || !presentation.canOpenWatch)
            .accessibilityLabel(presentation.titleText)

            if presentation.isHuman, status.isManaged, let onHandback {
                Button(action: onHandback) {
                    Text("交给助手")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.onAction)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 30)
                        .background(mobileTheme.action, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
            } else if presentation.isChromeNeedsUser, let onHandback {
                Button(action: onHandback) {
                    Text("继续")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.onAction)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 30)
                        .background(mobileTheme.action, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
            } else if presentation.canOpenWatch {
                Button(action: presentation.isManagedNeedsUser ? onTakeover : onOpen) {
                    Text(verbatim: presentation.isManagedNeedsUser ? presentation.managedPrimaryTakeoverLabel : String(localized: "查看"))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(presentation.isManagedNeedsUser ? mobileTheme.onAction : mobileTheme.foreground)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 30)
                        .background(
                            presentation.isManagedNeedsUser ? mobileTheme.action : Color.primary.opacity(0.08),
                            in: Capsule()
                        )
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
            }

            if presentation.canStop {
                Button(action: onStop) {
                    HStack(spacing: 4) {
                        Image(systemName: "stop.fill")
                            .font(.caption2.weight(.semibold))
                            .accessibilityHidden(true)
                        Text("停止")
                            .font(.caption.weight(.medium))
                    }
                }
                .buttonStyle(BrowserSubtleStopButtonStyle(mobileTheme: mobileTheme))
                .disabled(isBusy || status.browserSessionId?.isEmpty != false)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(
            presentation.cardBackground,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-floating-browser-bar")
    }
}

/// Native iOS chat-first Vault login and OTP sheet that injects credentials directly into
/// managed or Chrome Extension browser targets without entering remote browser takeover.
struct BrowserAssistanceVaultSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.mobileTheme) private var mobileTheme

    let configuration: GatewayConfiguration
    let target: AssistanceVaultSheetTarget
    let onResumed: () -> Void
    let onFallbackBrowser: () -> Void

    @State private var context: AssistanceBrowserVaultContext?
    @State private var loadError: String?
    @State private var isLoading = true
    @State private var showDirectForm = false
    @State private var username = ""
    @State private var password = ""
    @State private var saveToVault = true
    @State private var policy: BrowserVaultPolicy = .ask
    @State private var otpCode = ""
    @State private var busyKey: String?
    @State private var errorMessage: String?

    private var isBusy: Bool {
        busyKey != nil
    }

    private var entries: [BrowserVaultLogin] {
        context?.entries ?? []
    }

    private var totpEntries: [BrowserVaultLogin] {
        entries.filter(\.hasTotp)
    }

    private var hostLabel: String {
        if let origin = context?.origin, let host = URL(string: origin)?.host, !host.isEmpty {
            return host
        }
        return target.site.isEmpty ? (context?.origin ?? "") : target.site
    }

    private var isFinancial: Bool {
        guard let context else { return false }
        return context.sensitiveOrigin == true || BrowserVaultSecurity.isSensitiveFinancialOrigin(context.origin)
    }

    private var isQrOnlyCollapsed: Bool {
        target.category == .login
            && entries.isEmpty
            && !showDirectForm
            && context?.formHints?.hasPasswordInput == false
            && context?.formHints?.hasQrLoginCue == true
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    headerBanner

                    if isLoading {
                        ProgressView()
                            .frame(maxWidth: .infinity, minHeight: 80)
                    } else if let loadError {
                        VStack(alignment: .leading, spacing: 10) {
                            Text(verbatim: loadError)
                                .font(.footnote)
                                .foregroundStyle(.red)
                            Button("重试") {
                                Task { await loadContext() }
                            }
                            .buttonStyle(.bordered)
                        }
                    } else if target.category == .login {
                        loginSection
                    } else {
                        otpSection
                    }

                    if let errorMessage {
                        Text(verbatim: errorMessage)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }

                    Divider()
                        .padding(.top, 4)

                    Button {
                        onFallbackBrowser()
                    } label: {
                        Text(target.mode == .extension ? "查看电脑 Chrome 画面" : "改去浏览器手动操作")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(mobileTheme.secondary)
                            .frame(maxWidth: .infinity, alignment: .trailing)
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy)
                }
                .padding(16)
            }
            .navigationTitle(target.category == .mfa ? "安全填入验证码" : "密码本安全登录")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") {
                        dismiss()
                    }
                    .disabled(isBusy)
                }
            }
        }
        .privacySensitive()
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(isBusy)
        .task(id: target.id) {
            await loadContext()
        }
        .onDisappear {
            password = ""
            otpCode = ""
        }
    }
}

private extension BrowserAssistanceVaultSheet {
    var headerBanner: some View {
        HStack(spacing: 8) {
            Image(systemName: target.category == .mfa ? "checkmark.shield.fill" : "lock.fill")
                .font(.subheadline)
                .foregroundStyle(mobileTheme.action)
            Text(verbatim: hostLabel.isEmpty ? "直填网页，助手不可见密码" : "\(hostLabel) · 直填网页，助手不可见")
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
        }
    }

    @ViewBuilder
    var loginSection: some View {
        if isQrOnlyCollapsed {
            VStack(alignment: .leading, spacing: 10) {
                Text("当前网页为扫码登录，可直接扫码后在聊天中点击继续，或切换为账号密码登录。")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                Button("改用账号密码登录") {
                    showDirectForm = true
                    errorMessage = nil
                }
                .buttonStyle(.bordered)
                .disabled(isBusy)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        } else if !showDirectForm, !entries.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(entries) { entry in
                    let rowBusy = busyKey == "saved:\(entry.id)"
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: entry.label)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(mobileTheme.foreground)
                                .lineLimit(1)
                            Text(verbatim: entry.hasTotp ? "\(entry.usernameHint) · 2FA" : entry.usernameHint)
                                .font(.caption)
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 8)
                        Button {
                            Task { await performSavedLogin(entry) }
                        } label: {
                            Text(rowBusy ? "填入中…" : "一键登录")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(mobileTheme.onAction)
                                .padding(.horizontal, 14)
                                .frame(minHeight: 34)
                                .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .disabled(isBusy)
                    }
                    .padding(12)
                    .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }

                Button("+ 使用其他账号登录") {
                    showDirectForm = true
                    errorMessage = nil
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(mobileTheme.action)
                .disabled(isBusy)
            }
        } else {
            VStack(alignment: .leading, spacing: 12) {
                TextField("用户名、手机号或邮箱", text: $username)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(12)
                    .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .disabled(isBusy)

                SecureField("密码（直填网页，助手不可见）", text: $password)
                    .textContentType(.password)
                    .padding(12)
                    .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .disabled(isBusy)

                Toggle("安全保存到密码本（下次免输）", isOn: $saveToVault)
                    .font(.footnote)
                    .disabled(isBusy)

                if saveToVault, !isFinancial {
                    SegmentedTabs(options: [
                        SegmentOption(id: .ask, title: "每次询问", accessibilityID: "assistance-vault-policy-ask"),
                        SegmentOption(id: .manualOnly, title: "仅手动", accessibilityID: "assistance-vault-policy-manual"),
                        SegmentOption(id: .auto, title: "自动填", accessibilityID: "assistance-vault-policy-auto")
                    ], selected: policy, label: "填充策略") { next in
                        policy = next
                    }
                    .disabled(isBusy)
                } else if saveToVault, isFinancial {
                    Text("敏感金融站点将自动设为「仅手动」保护策略。")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                }

                HStack(spacing: 10) {
                    Button {
                        Task { await performDirectLogin() }
                    } label: {
                        Text(busyKey == "direct" ? "安全填入中…" : "安全填入并登录")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .frame(maxWidth: .infinity, minHeight: 42)
                            .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy || username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || password.isEmpty)

                    if !entries.isEmpty {
                        Button("已存账号") {
                            showDirectForm = false
                            password = ""
                            errorMessage = nil
                        }
                        .buttonStyle(.bordered)
                        .disabled(isBusy)
                    }
                }
            }
        }
    }

    var otpSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !totpEntries.isEmpty {
                ForEach(totpEntries) { entry in
                    let rowBusy = busyKey == "totp:\(entry.id)"
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: entry.label)
                                .font(.subheadline.weight(.medium))
                            Text(verbatim: entry.usernameHint)
                                .font(.caption)
                                .foregroundStyle(mobileTheme.secondary)
                        }
                        Spacer(minLength: 8)
                        Button {
                            Task { await performSavedTotp(entry) }
                        } label: {
                            Text(rowBusy ? "填入中…" : "填入 2FA")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(mobileTheme.onAction)
                                .padding(.horizontal, 14)
                                .frame(minHeight: 34)
                                .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .disabled(isBusy)
                    }
                    .padding(12)
                    .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            }

            TextField("短信 / 邮箱 / 动态验证码", text: $otpCode)
                .textContentType(.oneTimeCode)
                .keyboardType(.numberPad)
                .padding(12)
                .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .disabled(isBusy)

            Button {
                Task { await performDirectOtp() }
            } label: {
                Text(busyKey == "otp-code" ? "安全填入中…" : "填入验证码并继续")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.onAction)
                    .frame(maxWidth: .infinity, minHeight: 42)
                    .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(isBusy || otpCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }
}

private extension BrowserAssistanceVaultSheet {
    func loadContext() async {
        isLoading = true
        loadError = nil
        errorMessage = nil
        defer { isLoading = false }
        do {
            let loaded = try await GatewayClient(configuration: configuration).browserAssistanceVault(
                conversationID: target.conversationID,
                assistanceID: target.assistanceID
            )
            context = loaded
            let financial = loaded.sensitiveOrigin == true || BrowserVaultSecurity.isSensitiveFinancialOrigin(loaded.origin)
            policy = financial ? .manualOnly : .ask
            let qrOnly = loaded.entries.isEmpty
                && loaded.formHints?.hasPasswordInput == false
                && loaded.formHints?.hasQrLoginCue == true
            showDirectForm = loaded.entries.isEmpty && !qrOnly
        } catch {
            loadError = error.localizedDescription
        }
    }

    func performSavedLogin(_ entry: BrowserVaultLogin) async {
        guard !isBusy else { return }
        busyKey = "saved:\(entry.id)"
        errorMessage = nil
        defer { busyKey = nil }
        let auth = await BiometricAuth.authenticate(reason: "验证身份以使用密码本登录 \(hostLabel)")
        guard case .authenticated = auth else {
            if case let .failed(msg) = auth {
                errorMessage = msg
            }
            return
        }
        do {
            let result = try await GatewayClient(configuration: configuration).browserAssistanceVaultLoginSaved(
                conversationID: target.conversationID,
                assistanceID: target.assistanceID,
                credentialID: entry.id
            )
            if !result.filledUsername, !result.filledPassword {
                errorMessage = "当前网页未检测到账号密码输入框，请先切到密码登录或改用浏览器操作。"
                return
            }
            onResumed()
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func performDirectLogin() async {
        let trimmedUser = username.trimmingCharacters(in: .whitespacesAndNewlines)
        let rawPass = password
        guard !isBusy, !trimmedUser.isEmpty, !rawPass.isEmpty else { return }
        busyKey = "direct"
        errorMessage = nil
        password = ""
        defer { busyKey = nil }
        do {
            let effectivePolicy: BrowserVaultPolicy = isFinancial ? .manualOnly : policy
            let result = try await GatewayClient(configuration: configuration).browserAssistanceVaultLoginDirect(
                conversationID: target.conversationID,
                assistanceID: target.assistanceID,
                credentials: (username: trimmedUser, password: rawPass),
                saveToVault: saveToVault,
                policy: effectivePolicy
            )
            if !result.filledUsername, !result.filledPassword {
                password = rawPass
                errorMessage = "当前网页未检测到账号密码输入框，请先切到密码登录或改用浏览器操作。"
                return
            }
            username = ""
            onResumed()
            dismiss()
        } catch {
            password = rawPass
            errorMessage = error.localizedDescription
        }
    }

    func performSavedTotp(_ entry: BrowserVaultLogin) async {
        guard !isBusy else { return }
        busyKey = "totp:\(entry.id)"
        errorMessage = nil
        defer { busyKey = nil }
        let auth = await BiometricAuth.authenticate(reason: "验证身份以填入 \(hostLabel) 2FA 动态码")
        guard case .authenticated = auth else {
            if case let .failed(msg) = auth {
                errorMessage = msg
            }
            return
        }
        do {
            let result = try await GatewayClient(configuration: configuration).browserAssistanceVaultOtpTotp(
                conversationID: target.conversationID,
                assistanceID: target.assistanceID,
                credentialID: entry.id
            )
            if !result.filled {
                errorMessage = "当前网页未检测到验证码输入框，请打开验证框或改用浏览器操作。"
                return
            }
            onResumed()
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func performDirectOtp() async {
        let trimmed = otpCode.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !isBusy, !trimmed.isEmpty else { return }
        busyKey = "otp-code"
        errorMessage = nil
        otpCode = ""
        defer { busyKey = nil }
        do {
            let result = try await GatewayClient(configuration: configuration).browserAssistanceVaultOtpCode(
                conversationID: target.conversationID,
                assistanceID: target.assistanceID,
                code: trimmed
            )
            if !result.filled {
                otpCode = trimmed
                errorMessage = "当前网页未检测到验证码输入框，请改用浏览器操作。"
                return
            }
            onResumed()
            dismiss()
        } catch {
            otpCode = trimmed
            errorMessage = error.localizedDescription
        }
    }
}
