import SwiftUI

enum AssistantOverviewTimeFormatting {
    static func shortTimestamp(_ milliseconds: Int64?) -> String? {
        guard let milliseconds, milliseconds > 0 else { return nil }
        let date = Date(timeIntervalSince1970: TimeInterval(milliseconds) / 1000)
        return date.formatted(.dateTime.month().day().hour().minute())
    }
}

enum AssistantOverviewChipTone: Sendable {
    case neutral, accent, danger
}

struct AssistantOverviewInlineChip: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let title: LocalizedStringKey
    let systemImage: String
    var tone: AssistantOverviewChipTone = .neutral
    var disabled = false
    let action: () -> Void

    private var foreground: Color {
        switch tone {
        case .neutral: mobileTheme.foreground
        case .accent: mobileTheme.action
        case .danger: mobileTheme.danger
        }
    }

    private var background: Color {
        switch tone {
        case .neutral: mobileTheme.input
        case .accent: mobileTheme.active
        case .danger: mobileTheme.dangerSoft
        }
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: systemImage)
                    .font(.caption2.weight(.semibold))
                    .accessibilityHidden(true)
                Text(title)
                    .font(.caption.weight(.medium))
                    .lineLimit(1)
            }
            .foregroundStyle(foreground)
            .padding(.horizontal, 10)
            .frame(minHeight: 30)
        }
        .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(15), restingBackground: background))
        .opacity(disabled ? MobileDesignTokens.disabledOpacity : 1)
        .disabled(disabled)
    }
}

struct AssistantOverviewStarterChipsView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let chips: [AssistantOverviewStarterChip]
    let idPrefix: String
    let onSelect: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(chips) { chip in
                Button {
                    onSelect(chip.draft)
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: chip.symbol)
                            .font(.subheadline)
                            .foregroundStyle(mobileTheme.action)
                            .accessibilityHidden(true)
                        Text(chip.label)
                            .font(.subheadline)
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "arrow.up.right")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.tertiary)
                            .accessibilityHidden(true)
                    }
                    .padding(.horizontal, 14)
                    .frame(minHeight: MobileDesignTokens.buttonHeightMd)
                }
                .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(MobileDesignTokens.radiusSm), restingBackground: mobileTheme.grouped))
                .accessibilityIdentifier("\(idPrefix)-\(chip.id)")
            }
        }
    }
}

struct AssistantPromotionCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let promotion: ProactiveAutonomyPromotion
    let busy: Bool
    let onAccept: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        MobileCard(background: mobileTheme.grouped, padding: MobileDesignTokens.cardPaddingCompact) {
            VStack(alignment: .leading, spacing: 8) {
                headerRow
                Text(promotion.summary)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                if !promotion.safetyBoundary.isEmpty {
                    Text(promotion.safetyBoundary)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.tertiary)
                }
                actionRow
            }
        }
        .accessibilityIdentifier("assistant-promotion-\(promotion.id)")
    }

    private var headerRow: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "sparkles")
                .font(.subheadline)
                .foregroundStyle(mobileTheme.action)
                .accessibilityHidden(true)
            Text(promotion.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
                .frame(maxWidth: .infinity, alignment: .leading)
            MobileBadge(
                label: String(
                    format: AppLocalization.string("assistant_overview_promotion_approvals", locale: locale),
                    promotion.consecutiveApprovals
                ),
                tone: .info
            )
        }
    }

    private var actionRow: some View {
        HStack(spacing: 8) {
            MobileButton(
                title: AppLocalization.resolve("assistant_overview_promotion_accept", locale: locale),
                variant: .tonal,
                size: .small,
                disabled: busy,
                action: onAccept
            )
            .accessibilityIdentifier("assistant-promotion-accept-\(promotion.id)")
            MobileButton(
                title: AppLocalization.resolve("assistant_overview_promotion_dismiss", locale: locale),
                variant: .secondary,
                size: .small,
                disabled: busy,
                action: onDismiss
            )
            .accessibilityIdentifier("assistant-promotion-dismiss-\(promotion.id)")
        }
        .padding(.top, 2)
    }
}

struct AssistantMatterCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let matter: ProactiveFollowUpMatter
    let onAdjust: () -> Void

    private var statusLabel: String {
        switch matter.status {
        case "waiting_user": AppLocalization.resolve("assistant_overview_status_waiting_user", locale: locale)
        case "paused": AppLocalization.resolve("已暂停", locale: locale)
        default: AppLocalization.resolve("assistant_overview_status_following", locale: locale)
        }
    }

    private var statusTone: MobileBannerTone {
        if matter.isWaitingUser {
            return .warning
        }
        return matter.isPaused ? .info : .success
    }

    var body: some View {
        MobileCard(background: matter.isWaitingUser ? mobileTheme.attention : mobileTheme.grouped, padding: MobileDesignTokens.cardPaddingCompact) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "bell")
                        .font(.subheadline)
                        .foregroundStyle(matter.isWaitingUser ? mobileTheme.onAttention : mobileTheme.secondary)
                        .accessibilityHidden(true)
                    Text(matter.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    MobileBadge(label: statusLabel, tone: statusTone)
                }
                if let summary = matter.lastSummary?.trimmingCharacters(in: .whitespacesAndNewlines), !summary.isEmpty {
                    Text(summary)
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(2)
                }
                HStack(spacing: 8) {
                    if let nextCheck = AssistantOverviewTimeFormatting.shortTimestamp(matter.nextCheckAt) {
                        Text(String(format: AppLocalization.string("assistant_overview_next_check", locale: locale), nextCheck))
                            .font(.caption)
                            .foregroundStyle(mobileTheme.tertiary)
                    }
                    Spacer(minLength: 4)
                    AssistantOverviewInlineChip(title: "assistant_overview_adjust_in_chat", systemImage: "bubble.left", tone: .accent, action: onAdjust)
                }
            }
        }
        .accessibilityIdentifier("assistant-matter-\(matter.id)")
    }
}

struct AssistantOneShotCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let item: ProactiveOneShotFollowUp
    let onAdjust: () -> Void

    var body: some View {
        MobileCard(background: mobileTheme.grouped, padding: MobileDesignTokens.cardPaddingCompact) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "clock")
                        .font(.subheadline)
                        .foregroundStyle(mobileTheme.secondary)
                        .accessibilityHidden(true)
                    Text(item.displayTitle)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    MobileBadge(label: AppLocalization.resolve("assistant_overview_oneshot_badge", locale: locale), tone: .info)
                }
                if let waitSummary = item.waitSummary?.trimmingCharacters(in: .whitespacesAndNewlines), !waitSummary.isEmpty {
                    Text(waitSummary)
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(2)
                }
                HStack(spacing: 8) {
                    if let checkAt = AssistantOverviewTimeFormatting.shortTimestamp(item.checkAt) {
                        Text(String(format: AppLocalization.string("assistant_overview_next_check", locale: locale), checkAt))
                            .font(.caption)
                            .foregroundStyle(mobileTheme.tertiary)
                    }
                    Spacer(minLength: 4)
                    AssistantOverviewInlineChip(title: "assistant_overview_adjust_in_chat", systemImage: "bubble.left", tone: .accent, action: onAdjust)
                }
            }
        }
        .accessibilityIdentifier("assistant-oneshot-\(item.id)")
    }
}

struct AssistantRecurringCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let item: ProactiveRecurringFollowUp
    let busy: Bool
    let onToggle: () -> Void
    let onStop: () -> Void
    let onAdjust: () -> Void

    var body: some View {
        MobileCard(background: mobileTheme.grouped, padding: MobileDesignTokens.cardPaddingCompact) {
            VStack(alignment: .leading, spacing: 8) {
                headerRow
                if let summary = item.summary?.trimmingCharacters(in: .whitespacesAndNewlines), !summary.isEmpty {
                    Text(summary)
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(2)
                }
                actionRow
            }
        }
        .accessibilityIdentifier("assistant-recurring-\(item.id)")
    }

    private var headerRow: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "arrow.triangle.2.circlepath")
                .font(.subheadline)
                .foregroundStyle(mobileTheme.secondary)
                .accessibilityHidden(true)
            Text(item.subject)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            MobileBadge(
                label: AppLocalization.resolve(item.isPaused ? "已暂停" : "assistant_overview_status_following", locale: locale),
                tone: item.isPaused ? .warning : .success
            )
        }
    }

    private var actionRow: some View {
        HStack(spacing: 8) {
            AssistantOverviewInlineChip(
                title: item.isPaused ? "assistant_overview_action_resume" : "暂停",
                systemImage: item.isPaused ? "play" : "pause",
                tone: .neutral,
                disabled: busy,
                action: onToggle
            )
            .accessibilityIdentifier("assistant-recurring-toggle-\(item.id)")
            AssistantOverviewInlineChip(title: "停止", systemImage: "stop", tone: .danger, disabled: busy, action: onStop)
                .accessibilityIdentifier("assistant-recurring-stop-\(item.id)")
            Spacer(minLength: 4)
            AssistantOverviewInlineChip(title: "assistant_overview_adjust_in_chat", systemImage: "bubble.left", tone: .accent, disabled: busy, action: onAdjust)
        }
    }
}

struct AssistantScheduleCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let configuration: GatewayConfiguration
    let schedule: AutomationRecord
    var projectName: String?
    let busy: Bool
    let onToggle: () -> Void
    let onRunNow: () -> Void
    let onAdjust: () -> Void
    let onOpenConversation: (String, String, String) -> Void

    var body: some View {
        MobileCard(background: mobileTheme.grouped, padding: MobileDesignTokens.cardPaddingCompact) {
            VStack(alignment: .leading, spacing: 8) {
                headerLink
                actionRow
            }
        }
        .accessibilityIdentifier("assistant-schedule-\(schedule.id)")
    }

    private var headerLink: some View {
        NavigationLink {
            AutomationConversationView(configuration: configuration, automationID: schedule.id)
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "clock")
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.secondary)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(schedule.name)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(2)
                        if let projectName, !projectName.isEmpty {
                            Text(projectName)
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(1)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(mobileTheme.active, in: Capsule())
                        }
                    }
                    if schedule.enabled, let nextRun = AssistantOverviewTimeFormatting.shortTimestamp(schedule.state?.nextRunAtMs) {
                        Text(String(format: AppLocalization.string("assistant_overview_next_run", locale: locale), nextRun))
                            .font(.caption)
                            .foregroundStyle(mobileTheme.tertiary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                MobileBadge(
                    label: AppLocalization.resolve(schedule.enabled ? "已启用" : "已暂停", locale: locale),
                    tone: schedule.enabled ? .success : .warning
                )
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
                    .accessibilityHidden(true)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private var actionRow: some View {
        HStack(spacing: 8) {
            if schedule.canToggleFromMobile {
                AssistantOverviewInlineChip(
                    title: schedule.enabled ? "暂停" : "assistant_overview_action_resume",
                    systemImage: schedule.enabled ? "pause" : "play",
                    tone: .neutral,
                    disabled: busy,
                    action: onToggle
                )
                .accessibilityIdentifier("assistant-schedule-toggle-\(schedule.id)")
            }
            if schedule.canRunFromMobile {
                AssistantOverviewInlineChip(
                    title: "assistant_overview_action_run_now",
                    systemImage: "play.circle",
                    tone: .neutral,
                    disabled: busy,
                    action: onRunNow
                )
                .accessibilityIdentifier("assistant-schedule-run-\(schedule.id)")
            }
            Spacer(minLength: 4)
            AssistantOverviewInlineChip(
                title: "assistant_overview_adjust_in_chat",
                systemImage: "bubble.left",
                tone: .accent,
                disabled: busy,
                action: onAdjust
            )
            .accessibilityIdentifier("assistant-schedule-adjust-\(schedule.id)")
        }
    }
}

struct AssistantFocusRuleCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let rule: ProactiveFocusRule
    let busy: Bool
    let onToggle: () -> Void
    let onDelete: () -> Void

    private var modeTone: MobileBannerTone {
        switch rule.resolvedMode {
        case .watch: .info
        case .mute: .warning
        case .briefingTopic: .success
        }
    }

    var body: some View {
        MobileCard(background: mobileTheme.grouped, padding: MobileDesignTokens.cardPaddingCompact) {
            VStack(alignment: .leading, spacing: 6) {
                headerRow
                if !rule.instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text(rule.instruction)
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(2)
                }
                controlsRow
            }
        }
        .accessibilityIdentifier("assistant-focus-\(rule.id)")
    }

    private var headerRow: some View {
        HStack(alignment: .center, spacing: 8) {
            Image(systemName: rule.resolvedMode.systemImage)
                .font(.subheadline)
                .foregroundStyle(mobileTheme.secondary)
                .accessibilityHidden(true)
            Text(rule.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(rule.enabled ? mobileTheme.foreground : mobileTheme.secondary)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            MobileBadge(label: AppLocalization.resolve(rule.resolvedMode.labelKey, locale: locale), tone: modeTone)
        }
    }

    private var controlsRow: some View {
        HStack(spacing: 8) {
            Toggle(isOn: Binding(get: { rule.enabled }, set: { _ in onToggle() })) {
                Text(rule.enabled ? "已启用" : "已暂停")
            }
            .toggleStyle(.switch)
            .labelsHidden()
            .disabled(busy)
            .accessibilityLabel(rule.title)
            .accessibilityIdentifier("assistant-focus-toggle-\(rule.id)")
            Text(rule.enabled ? "已启用" : "已暂停")
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
            Spacer(minLength: 4)
            Button(action: onDelete) {
                Image(systemName: "trash")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.danger)
                    .frame(width: 32, height: 32)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(busy)
            .accessibilityLabel("删除")
            .accessibilityIdentifier("assistant-focus-delete-\(rule.id)")
        }
    }
}
