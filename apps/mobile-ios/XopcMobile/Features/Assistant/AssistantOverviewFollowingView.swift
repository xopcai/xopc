import SwiftUI

enum AssistantOverviewTimeFormatting {
    static func shortTimestamp(_ milliseconds: Int64?) -> String? {
        guard let milliseconds, milliseconds > 0 else { return nil }
        let date = Date(timeIntervalSince1970: TimeInterval(milliseconds) / 1000)
        return date.formatted(.dateTime.month().day().hour().minute())
    }
}

struct AssistantOverviewFollowingView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let configuration: GatewayConfiguration
    let following: ProactiveFollowingSnapshot?
    let promotions: [ProactiveAutonomyPromotion]
    let schedules: [AutomationRecord]?
    var projectNames: [String: String] = [:]
    let focusRules: [ProactiveFocusRule]
    let isInitialLoading: Bool
    let followingError: Bool
    let scheduleError: Bool
    let focusRulesError: Bool
    let busyItemIDs: Set<String>
    let actionNotice: String?
    let actionError: String?
    let onRetryFollowing: () -> Void
    let onRetrySchedules: () -> Void
    let onRetryFocusRules: () -> Void
    let onAcceptPromotion: (ProactiveAutonomyPromotion) -> Void
    let onDismissPromotion: (ProactiveAutonomyPromotion) -> Void
    let onToggleRecurring: (ProactiveRecurringFollowUp) -> Void
    let onStopRecurring: (ProactiveRecurringFollowUp) -> Void
    let onToggleSchedule: (AutomationRecord) -> Void
    let onRunScheduleNow: (AutomationRecord) -> Void
    let onToggleFocusRule: (ProactiveFocusRule) -> Void
    let onDeleteFocusRule: (ProactiveFocusRule) -> Void
    let onOpenConversation: (String, String, String) -> Void
    let onPrefillChat: (String) -> Void

    private var pendingPromotions: [ProactiveAutonomyPromotion] {
        promotions.filter { $0.status == "pending" }
    }

    private var hasFollowingContent: Bool {
        !pendingPromotions.isEmpty || !(following?.isEmpty ?? true)
    }

    private var hasSchedules: Bool {
        !(schedules ?? []).isEmpty
    }

    private var hasAnyContent: Bool {
        hasFollowingContent || hasSchedules || !focusRules.isEmpty
    }

    private var hasAnyError: Bool {
        followingError || scheduleError || focusRulesError
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            creationBar
            if let actionError, !actionError.isEmpty {
                MobileInlineBanner(message: actionError, tone: .danger)
            } else if let actionNotice, !actionNotice.isEmpty {
                MobileInlineBanner(message: actionNotice, tone: .success)
            }

            if isInitialLoading, !hasAnyContent, !hasAnyError {
                MobileListSkeleton(rows: 3)
                    .padding(.horizontal, 4)
                    .accessibilityIdentifier("assistant-overview-following-loading")
            } else if !hasAnyContent, hasAnyError {
                MobileErrorView(
                    message: AppLocalization.resolve("assistant_overview_error_following", locale: locale),
                    retryLabel: AppLocalization.resolve("重试", locale: locale)
                ) {
                    onRetryFollowing()
                    onRetrySchedules()
                    onRetryFocusRules()
                }
                .accessibilityIdentifier("assistant-overview-following-retry")
            } else if !hasAnyContent {
                emptyState
            } else {
                followingSection
                schedulesSection
                focusRulesSection
            }
        }
    }

    private var creationBar: some View {
        HStack(spacing: 10) {
            pillActionButton(
                title: "assistant_overview_add_follow_up",
                systemImage: "plus",
                accessibilityID: "assistant-overview-add-followup"
            ) {
                onPrefillChat(AssistantOverviewDrafts.newFollowUp(locale: locale))
            }
            pillActionButton(
                title: "assistant_overview_add_schedule",
                systemImage: "plus",
                accessibilityID: "assistant-overview-add-schedule"
            ) {
                onPrefillChat(AssistantOverviewDrafts.newSchedule(locale: locale))
            }
        }
        .padding(.top, 4)
    }

    private func pillActionButton(
        title: LocalizedStringKey,
        systemImage: String,
        accessibilityID: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: systemImage)
                    .font(.caption.weight(.semibold))
                    .accessibilityHidden(true)
                Text(title)
                    .font(.subheadline.weight(.medium))
                    .lineLimit(1)
            }
            .foregroundStyle(mobileTheme.action)
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm)
        }
        .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(18), restingBackground: mobileTheme.active))
        .accessibilityIdentifier(accessibilityID)
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(spacing: 8) {
                Image(systemName: "bell")
                    .font(.title3)
                    .foregroundStyle(mobileTheme.secondary)
                    .accessibilityHidden(true)
                Text("assistant_overview_following_empty")
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.secondary)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)

            AssistantOverviewStarterChipsView(
                chips: AssistantOverviewDrafts.followingStarterChips(locale: locale),
                idPrefix: "following-starter",
                onSelect: onPrefillChat
            )
        }
    }

    @ViewBuilder private var followingSection: some View {
        if hasFollowingContent || followingError {
            sectionHeading("assistant_overview_section_following")
            if followingError {
                retryInlineRow(message: "assistant_overview_error_following", action: onRetryFollowing)
            }
            ForEach(pendingPromotions) { promotion in
                AssistantPromotionCard(
                    promotion: promotion,
                    busy: busyItemIDs.contains("promo:\(promotion.id)"),
                    onAccept: { onAcceptPromotion(promotion) },
                    onDismiss: { onDismissPromotion(promotion) }
                )
            }
            if let following {
                ForEach(following.matters) { matter in
                    AssistantMatterCard(matter: matter) {
                        onPrefillChat(AssistantOverviewDrafts.adjustFollowUp(title: matter.title, locale: locale))
                    }
                }
                ForEach(following.oneShot) { item in
                    AssistantOneShotCard(item: item) {
                        onPrefillChat(AssistantOverviewDrafts.adjustFollowUp(title: item.displayTitle, locale: locale))
                    }
                }
                ForEach(following.recurring) { item in
                    AssistantRecurringCard(
                        item: item,
                        busy: busyItemIDs.contains("recurring:\(item.id)"),
                        onToggle: { onToggleRecurring(item) },
                        onStop: { onStopRecurring(item) },
                        onAdjust: { onPrefillChat(AssistantOverviewDrafts.adjustFollowUp(title: item.subject, locale: locale)) }
                    )
                }
            }
        }
    }

    @ViewBuilder private var schedulesSection: some View {
        if hasSchedules || scheduleError {
            sectionHeading("定时任务")
            if scheduleError {
                retryInlineRow(message: "assistant_overview_error_schedules", action: onRetrySchedules)
            }
            if let schedules {
                ForEach(schedules) { schedule in
                    AssistantScheduleCard(
                        configuration: configuration,
                        schedule: schedule,
                        projectName: schedule.projectId.flatMap { projectNames[$0] },
                        busy: busyItemIDs.contains("schedule:\(schedule.id)"),
                        onToggle: { onToggleSchedule(schedule) },
                        onRunNow: { onRunScheduleNow(schedule) },
                        onAdjust: { onPrefillChat(AssistantOverviewDrafts.adjustSchedule(name: schedule.name, locale: locale)) },
                        onOpenConversation: onOpenConversation
                    )
                }
            }
        }
    }

    @ViewBuilder private var focusRulesSection: some View {
        HStack {
            sectionHeading("assistant_overview_section_focus_rules")
            Spacer()
            Button {
                onPrefillChat(AssistantOverviewDrafts.addFocusRule(locale: locale))
            } label: {
                Label("assistant_overview_add_focus", systemImage: "plus")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.action)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 30)
            }
            .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(15), restingBackground: mobileTheme.active))
            .accessibilityIdentifier("assistant-overview-add-focus")
        }
        if focusRulesError {
            retryInlineRow(message: "assistant_overview_error_focus_rules", action: onRetryFocusRules)
        } else if focusRules.isEmpty {
            Text("assistant_overview_focus_rules_empty")
                .font(.footnote)
                .foregroundStyle(mobileTheme.secondary)
        } else {
            ForEach(focusRules) { rule in
                AssistantFocusRuleCard(
                    rule: rule,
                    busy: busyItemIDs.contains("focus:\(rule.id)"),
                    onToggle: { onToggleFocusRule(rule) },
                    onDelete: { onDeleteFocusRule(rule) }
                )
            }
        }
    }

    private func sectionHeading(_ title: LocalizedStringKey) -> some View {
        Text(title)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(mobileTheme.secondary)
            .padding(.top, 4)
            .accessibilityAddTraits(.isHeader)
    }

    private func retryInlineRow(message: LocalizedStringResource, action: @escaping () -> Void) -> some View {
        MobileInlineBanner(
            message: AppLocalization.resolve(message, locale: locale),
            tone: .warning,
            actionLabel: AppLocalization.resolve("重试", locale: locale),
            onAction: action
        )
    }
}
