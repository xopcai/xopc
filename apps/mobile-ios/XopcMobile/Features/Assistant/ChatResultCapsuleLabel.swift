import SwiftUI

enum ChatTaskStripTone: Sendable {
    case accent
    case success
    case warning
    case danger
}

struct ChatTaskStripPresentation: Equatable, Sendable {
    let tone: ChatTaskStripTone
    let statusIcon: String
    let statusText: String

    // swiftlint:disable:next cyclomatic_complexity function_body_length
    static func resolve(status: String?, operation: String?) -> ChatTaskStripPresentation {
        let normalizedStatus = status?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        let normalizedOp = operation?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        let key = !normalizedStatus.isEmpty ? normalizedStatus : normalizedOp
        switch key {
        case "completed", "done", "succeeded":
            return ChatTaskStripPresentation(
                tone: .success,
                statusIcon: "checkmark.circle.fill",
                statusText: AppLocalization.resolve("已完成")
            )
        case "failed", "error":
            return ChatTaskStripPresentation(
                tone: .danger,
                statusIcon: "exclamationmark.triangle.fill",
                statusText: AppLocalization.resolve("执行失败")
            )
        case "cancelled", "canceled":
            return ChatTaskStripPresentation(
                tone: .danger,
                statusIcon: "xmark.circle.fill",
                statusText: AppLocalization.resolve("已取消")
            )
        case "waiting_user", "needs_review", "review", "pending_review", "needs_attention":
            return ChatTaskStripPresentation(
                tone: .warning,
                statusIcon: "exclamationmark.circle",
                statusText: AppLocalization.resolve("需要你处理")
            )
        case "waiting", "blocked", "paused":
            return ChatTaskStripPresentation(
                tone: .warning,
                statusIcon: "exclamationmark.circle",
                statusText: AppLocalization.resolve("等待条件")
            )
        case "inbox":
            return ChatTaskStripPresentation(
                tone: .warning,
                statusIcon: "tray",
                statusText: AppLocalization.resolve("收件箱")
            )
        case "queued":
            return ChatTaskStripPresentation(
                tone: .accent,
                statusIcon: "clock",
                statusText: AppLocalization.resolve("排队中")
            )
        case "verifying":
            return ChatTaskStripPresentation(
                tone: .accent,
                statusIcon: "circle.dotted",
                statusText: AppLocalization.resolve("验证中")
            )
        case "running", "in_progress", "active", "started":
            return ChatTaskStripPresentation(
                tone: .accent,
                statusIcon: "circle.dotted",
                statusText: AppLocalization.resolve("进行中")
            )
        case "created", "updated":
            return ChatTaskStripPresentation(
                tone: .accent,
                statusIcon: "clock",
                statusText: AppLocalization.resolve("进行中")
            )
        default:
            return ChatTaskStripPresentation(
                tone: .accent,
                statusIcon: "checklist",
                statusText: AppLocalization.resolve("查看任务")
            )
        }
    }
}

struct ChatTaskStripLabel: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let title: String
    let statusText: String
    let statusIcon: String
    var detailText: String?
    var tone: ChatTaskStripTone = .accent
    var canOpen = true
    var loading = false

    private var toneColor: Color {
        switch tone {
        case .accent: mobileTheme.actionFg
        case .success: mobileTheme.success
        case .warning: mobileTheme.warningForeground
        case .danger: mobileTheme.danger
        }
    }

    private var barColor: Color {
        switch tone {
        case .accent: mobileTheme.action
        case .success: mobileTheme.success
        case .warning: mobileTheme.warningForeground
        case .danger: mobileTheme.danger
        }
    }

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            Capsule()
                .fill(barColor)
                .frame(width: 3)
                .frame(minHeight: 30)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                metaRow
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .layoutPriority(1)
            trailingIndicator
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 10)
        .padding(.vertical, 9)
        .frame(minHeight: 44)
        .frame(maxWidth: 320, alignment: .leading)
        .background(
            mobileTheme.canvas,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
        )
        .contentShape(RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private var metaRow: some View {
        HStack(spacing: 4) {
            Image(systemName: statusIcon)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(toneColor)
                .accessibilityHidden(true)
            Text(verbatim: statusText)
                .font(.caption.weight(.semibold))
                .foregroundStyle(toneColor)
                .lineLimit(1)
            if let detailText, !detailText.isEmpty {
                Text(verbatim: "·")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.tertiary)
                    .accessibilityHidden(true)
                Text(verbatim: detailText)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
            }
        }
    }

    @ViewBuilder private var trailingIndicator: some View {
        if loading {
            ProgressView()
                .controlSize(.small)
                .frame(width: 24, height: 24)
        } else if canOpen {
            Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
                .frame(width: 24, height: 24)
                .background(mobileTheme.panel, in: Circle())
                .accessibilityHidden(true)
        }
    }
}

struct ChatResultCapsuleLabel: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let title: String
    let systemImage: String
    var status: String?
    var canOpen = true
    var loading = false

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: systemImage)
                .font(.headline)
                .foregroundStyle(mobileTheme.action)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                titleLabel
                statusLabel
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .layoutPriority(1)
            if loading {
                ProgressView().controlSize(.small).frame(width: 13, height: 13)
            } else if canOpen {
                Image(systemName: "chevron.right")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(minHeight: 44)
        .frame(maxWidth: 320, alignment: .leading)
        .background(
            mobileTheme.canvas,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
        )
        .contentShape(RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private var titleLabel: some View {
        Text(verbatim: title)
            .font(.subheadline)
            .foregroundStyle(mobileTheme.foreground)
            .lineLimit(2)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var statusLabel: some View {
        if let status, !status.isEmpty {
            Text(verbatim: status)
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
