import SwiftUI

struct ChatScheduleLogTabView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let schedule: ChatSchedule?
    let runs: [ChatScheduleRun]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let schedule {
                    summaryCard(schedule)
                }
                if runs.isEmpty {
                    MobileEmptyState(
                        message: AppLocalization.string("chat_schedule_runs_empty_desc", locale: locale),
                        systemImage: "clock.arrow.circlepath"
                    )
                    .padding(.top, 16)
                } else {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("chat_schedule_runs_section")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary)
                        ForEach(runs) { run in
                            runRow(run)
                        }
                    }
                }
            }
            .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
            .padding(.vertical, 12)
        }
    }

    private func summaryCard(_ schedule: ChatSchedule) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(schedule.mode == .watch ? "chat_schedule_mode_watch" : "chat_schedule_mode_direct")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                Spacer()
                Text(verbatim: ChatScheduleFormatting.cadence(schedule.schedule, locale: locale))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
            }
            HStack(spacing: 12) {
                metricPill(
                    title: "chat_schedule_metric_runs",
                    value: "\(schedule.runCount)"
                )
                metricPill(
                    title: "chat_schedule_metric_skips",
                    value: "\(schedule.skipCount)"
                )
                if let nextRun = schedule.nextRunAtMs, schedule.status == .active {
                    metricPill(
                        title: "chat_schedule_metric_next",
                        value: ChatScheduleFormatting.shortTime(nextRun, locale: locale)
                    )
                }
            }
            if let stoppedReason = schedule.stoppedReason, !stoppedReason.isEmpty {
                stoppedReasonBanner(stoppedReason)
            }
            if let rawState = schedule.watcherState?.trimmingCharacters(in: .whitespacesAndNewlines),
               !rawState.isEmpty
            {
                watcherStateSection(rawState)
            }
        }
        .padding(MobileDesignTokens.cardPaddingCompact)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            mobileTheme.input,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
    }

    private func stoppedReasonBanner(_ reason: String) -> some View {
        Text(verbatim: reason)
            .font(.caption)
            .foregroundStyle(mobileTheme.onAttention)
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                mobileTheme.attention,
                in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusXs), style: .continuous)
            )
    }

    private func watcherStateSection(_ rawState: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text("chat_schedule_watcher_state_label")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(mobileTheme.tertiary)
            Text(verbatim: ChatScheduleFormatting.watcherStateSummary(rawState))
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func metricPill(title: LocalizedStringKey, value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.caption2)
                .foregroundStyle(mobileTheme.tertiary)
            Text(verbatim: value)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
                .monospacedDigit()
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(
            mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusXs), style: .continuous)
        )
    }

    private func runRow(_ run: ChatScheduleRun) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text(verbatim: "#\(run.roundNumber)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .monospacedDigit()
                runStatusBadge(run)
                Spacer()
                Text(verbatim: ChatScheduleFormatting.shortTime(run.triggeredAtMs, locale: locale))
                    .font(.caption)
                    .foregroundStyle(mobileTheme.tertiary)
                    .monospacedDigit()
            }
            if let watcherSummary = run.watcherSummary, !watcherSummary.isEmpty {
                Text(verbatim: watcherSummary)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.foreground)
                    .fixedSize(horizontal: false, vertical: true)
            } else if let summary = run.summary, !summary.isEmpty {
                Text(verbatim: summary)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.foreground)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let skipReason = run.skipReason {
                Text(verbatim: ChatScheduleFormatting.skipReason(skipReason, locale: locale))
                    .font(.caption)
                    .foregroundStyle(mobileTheme.onAttention)
            }
            if let stopReason = run.stopReason, !stopReason.isEmpty {
                Text(verbatim: stopReason)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
            }
            if let error = run.error, !error.isEmpty {
                Text(verbatim: error)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.danger)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            mobileTheme.input,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
        )
    }

    private struct BadgeStyle {
        let title: LocalizedStringKey
        let foreground: Color
        let background: Color
    }

    private func runStatusBadge(_ run: ChatScheduleRun) -> some View {
        let style = switch run.status {
        case .running:
            BadgeStyle(title: "chat_schedule_run_running", foreground: mobileTheme.actionFg, background: mobileTheme.accentSoft)
        case .succeeded:
            if run.decision == .stop || run.stoppedSchedule {
                BadgeStyle(title: "chat_schedule_run_stopped", foreground: mobileTheme.success, background: mobileTheme.successSoft)
            } else {
                BadgeStyle(title: "chat_schedule_run_dispatched", foreground: mobileTheme.success, background: mobileTheme.successSoft)
            }
        case .noop:
            BadgeStyle(title: "chat_schedule_run_noop", foreground: mobileTheme.secondary, background: mobileTheme.panel)
        case .skipped:
            BadgeStyle(title: "chat_schedule_run_skipped", foreground: mobileTheme.onAttention, background: mobileTheme.attention)
        case .failed:
            BadgeStyle(title: "chat_schedule_run_failed", foreground: mobileTheme.danger, background: mobileTheme.dangerSoft)
        case .cancelled:
            BadgeStyle(title: "chat_schedule_run_cancelled", foreground: mobileTheme.tertiary, background: mobileTheme.panel)
        }
        return Text(style.title)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(style.foreground)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(style.background, in: Capsule())
    }
}
