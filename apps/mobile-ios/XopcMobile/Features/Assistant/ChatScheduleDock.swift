import SwiftUI

struct ChatScheduleDock: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let schedule: ChatSchedule?
    let draft: ChatSchedule?
    let latestRun: ChatScheduleRun?
    let noticeMessage: String?
    let errorMessage: String?
    let isBusy: Bool
    let onOpenSchedule: (ChatScheduleSheetPresentation) -> Void
    let onActivateDraft: (ChatSchedule) -> Void
    let onCancelDraft: (ChatSchedule) -> Void
    let onDismissFeedback: () -> Void

    @State private var dismissedScheduleUpdatedAtMs: Int64?

    private var visibleDraft: ChatSchedule? {
        guard let draft, draft.status == .draft else { return nil }
        return draft
    }

    private var visibleSchedule: ChatSchedule? {
        guard let schedule,
              schedule.status != .draft,
              schedule.status != .cancelled
        else { return nil }
        if schedule.status.isTerminal, dismissedScheduleUpdatedAtMs == schedule.updatedAtMs {
            return nil
        }
        return schedule
    }

    var body: some View {
        if visibleDraft != nil || visibleSchedule != nil || noticeMessage != nil || errorMessage != nil {
            VStack(spacing: 6) {
                if let errorMessage, !errorMessage.isEmpty {
                    feedbackBanner(text: errorMessage, isError: true)
                } else if let noticeMessage, !noticeMessage.isEmpty {
                    feedbackBanner(text: noticeMessage, isError: false)
                }
                if let draft = visibleDraft {
                    draftBar(draft)
                }
                if let schedule = visibleSchedule {
                    statusBar(schedule)
                }
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 4)
            .onChange(of: schedule?.updatedAtMs) { _, _ in
                dismissedScheduleUpdatedAtMs = nil
            }
        }
    }

    private func feedbackBanner(text: String, isError: Bool) -> some View {
        HStack(spacing: 8) {
            Image(systemName: isError ? "exclamationmark.triangle.fill" : "info.circle.fill")
                .font(.caption)
                .foregroundStyle(isError ? mobileTheme.danger : mobileTheme.action)
                .accessibilityHidden(true)
            Text(verbatim: text)
                .font(.caption)
                .foregroundStyle(isError ? mobileTheme.danger : mobileTheme.foreground)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: onDismissFeedback) {
                Image(systemName: "xmark")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 28, height: 28)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("关闭")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(
            isError ? mobileTheme.dangerSoft : mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
        )
        .accessibilityIdentifier("chat-schedule-feedback-banner")
    }

    private func draftBar(_ draft: ChatSchedule) -> some View {
        HStack(spacing: 8) {
            Button {
                onOpenSchedule(ChatScheduleSheetPresentation(draft: draft))
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: draft.mode == .watch ? "eye" : "clock")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                        .accessibilityHidden(true)
                    Text(verbatim: draftSummary(draft))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                }
                .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-schedule-draft-bar-open")

            draftActionButtons(draft)
        }
        .padding(.leading, 12)
        .padding(.trailing, 8)
        .padding(.vertical, 6)
        .background(mobileTheme.accentSoft, in: Capsule())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-schedule-draft-bar")
    }

    @ViewBuilder
    private func draftActionButtons(_ draft: ChatSchedule) -> some View {
        Button {
            onCancelDraft(draft)
        } label: {
            Text("取消")
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 9)
                .frame(minHeight: 30)
                .background(mobileTheme.panel, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(isBusy)
        .accessibilityIdentifier("chat-schedule-draft-cancel")

        Button {
            onActivateDraft(draft)
        } label: {
            Text("chat_schedule_enable_short")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.onAction)
                .padding(.horizontal, 11)
                .frame(minHeight: 30)
                .background(mobileTheme.action, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(isBusy)
        .accessibilityIdentifier("chat-schedule-draft-enable")
    }

    private func statusBar(_ schedule: ChatSchedule) -> some View {
        HStack(spacing: 6) {
            Button {
                onOpenSchedule(ChatScheduleSheetPresentation(
                    initialTab: schedule.status.isTerminal ? .log : .setup
                ))
            } label: {
                HStack(spacing: 8) {
                    statusIndicator(for: schedule)
                    Text(verbatim: statusSummary(schedule))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(schedule.status == .paused ? mobileTheme.secondary : mobileTheme.foreground)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(mobileTheme.tertiary)
                        .accessibilityHidden(true)
                }
                .padding(.horizontal, 12)
                .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm, alignment: .leading)
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-schedule-status-bar")

            if schedule.status.isTerminal {
                Button {
                    dismissedScheduleUpdatedAtMs = schedule.updatedAtMs
                } label: {
                    Image(systemName: "xmark")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(mobileTheme.secondary)
                        .frame(width: 30, height: 30)
                }
                .buttonStyle(.plain)
                .padding(.trailing, 6)
                .accessibilityLabel("关闭")
                .accessibilityIdentifier("chat-schedule-status-dismiss")
            }
        }
        .background(
            schedule.status == .paused ? mobileTheme.input : mobileTheme.panel,
            in: Capsule()
        )
    }

    @ViewBuilder
    private func statusIndicator(for schedule: ChatSchedule) -> some View {
        switch schedule.status {
        case .active:
            Circle()
                .fill(mobileTheme.success)
                .frame(width: 7, height: 7)
                .accessibilityHidden(true)
        case .paused:
            Image(systemName: "pause.circle.fill")
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
                .accessibilityHidden(true)
        case .completed:
            Image(systemName: "checkmark.circle.fill")
                .font(.caption)
                .foregroundStyle(mobileTheme.success)
                .accessibilityHidden(true)
        case .expired, .failed:
            Image(systemName: "exclamationmark.circle.fill")
                .font(.caption)
                .foregroundStyle(mobileTheme.onAttention)
                .accessibilityHidden(true)
        default:
            Image(systemName: "clock")
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
                .accessibilityHidden(true)
        }
    }
}

private extension ChatScheduleDock {
    func draftSummary(_ draft: ChatSchedule) -> String {
        let titleKey = draft.mode == .watch ? "chat_schedule_dock_draft_watch" : "chat_schedule_dock_draft_direct"
        let title = AppLocalization.string(titleKey, locale: locale)
        let cadence = ChatScheduleFormatting.cadence(draft.schedule, locale: locale)
        return "\(title) · \(cadence)"
    }

    func statusSummary(_ schedule: ChatSchedule) -> String {
        let cadence = ChatScheduleFormatting.cadence(schedule.schedule, locale: locale)
        switch schedule.status {
        case .active:
            let titleKey = schedule.mode == .watch ? "chat_schedule_dock_watching" : "chat_schedule_dock_scheduled"
            var parts = [AppLocalization.string(titleKey, locale: locale), cadence]
            if let nextRun = schedule.nextRunAtMs {
                let time = ChatScheduleFormatting.shortTime(nextRun, locale: locale)
                parts.append(String(
                    format: AppLocalization.string("chat_schedule_dock_next_time", locale: locale),
                    locale: locale,
                    time
                ))
            } else if let latestRun, latestRun.status == .skipped {
                let reason = ChatScheduleFormatting.skipReason(latestRun.skipReason, locale: locale)
                parts.append(reason)
            }
            return parts.joined(separator: " · ")
        case .paused:
            let titleKey = schedule.mode == .watch ? "chat_schedule_dock_watch_paused" : "chat_schedule_dock_direct_paused"
            return "\(AppLocalization.string(titleKey, locale: locale)) · \(cadence)"
        case .expired:
            return AppLocalization.string("chat_schedule_dock_expired", locale: locale)
        case .failed:
            let base = AppLocalization.string("chat_schedule_dock_failed", locale: locale)
            if let reason = schedule.stoppedReason, !reason.isEmpty {
                return "\(base) · \(reason)"
            }
            return base
        default:
            let base = AppLocalization.string("chat_schedule_dock_stopped", locale: locale)
            if let reason = schedule.stoppedReason, !reason.isEmpty {
                return "\(base) · \(reason)"
            }
            return base
        }
    }
}
