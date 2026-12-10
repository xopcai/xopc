import SwiftUI

struct ChatScheduleRulesCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @Binding var mode: ChatScheduleMode
    @Binding var isCronMode: Bool
    @Binding var intervalValueText: String
    @Binding var intervalUnit: ChatScheduleIntervalUnit
    @Binding var cronExpr: String
    @Binding var customCadenceExpanded: Bool
    @Binding var stopCondition: String
    let stopSuggestions: [ChatScheduleStopSuggestion]

    private let quickPresets = [5, 15, 30, 60]

    private var selectedIntervalMinutes: Int? {
        guard let numeric = Int(intervalValueText.trimmingCharacters(in: .whitespacesAndNewlines)), numeric > 0 else {
            return nil
        }
        return intervalUnit == .hours ? numeric * 60 : numeric
    }

    private var isCustomSelected: Bool {
        if customCadenceExpanded || isCronMode {
            return true
        }
        guard let mins = selectedIntervalMinutes else { return true }
        return !quickPresets.contains(mins)
    }

    private var cadenceSummary: String {
        if isCronMode {
            let trimmed = cronExpr.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? "Cron" : "Cron"
        }
        guard let mins = selectedIntervalMinutes, mins >= 1 else {
            return AppLocalization.string("chat_schedule_cadence_custom", locale: locale)
        }
        return ChatScheduleFormatting.cadence(.interval(everyMs: mins * 60000), locale: locale)
    }

    private var notifyOnlyOnChange: Binding<Bool> {
        Binding(
            get: { mode == .watch },
            set: { isWatch in
                MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                    mode = isWatch ? .watch : .direct
                }
            }
        )
    }

    var body: some View {
        VStack(spacing: 0) {
            cadenceRow
            ChatScheduleInsetDivider()
            modeToggleRow
            ChatScheduleInsetDivider()
            stopConditionRow
        }
        .background(
            mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
    }

    private var cadenceRow: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("chat_schedule_cadence_section")
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.foreground)
                Spacer()
                Text(verbatim: cadenceSummary)
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.actionFg)
                    .monospacedDigit()
            }

            HStack(spacing: 6) {
                ForEach(quickPresets, id: \.self) { minutes in
                    let selected = !isCustomSelected && selectedIntervalMinutes == minutes
                    Button {
                        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                            isCronMode = false
                            customCadenceExpanded = false
                            if minutes >= 60, minutes % 60 == 0 {
                                intervalUnit = .hours
                                intervalValueText = "\(minutes / 60)"
                            } else {
                                intervalUnit = .minutes
                                intervalValueText = "\(minutes)"
                            }
                        }
                    } label: {
                        Text(verbatim: shortPresetLabel(minutes))
                            .font(.caption.weight(selected ? .semibold : .medium))
                            .foregroundStyle(selected ? mobileTheme.actionFg : mobileTheme.secondary)
                            .frame(maxWidth: .infinity, minHeight: 34)
                            .background(
                                selected ? mobileTheme.accentSoft : mobileTheme.canvas,
                                in: RoundedRectangle(cornerRadius: mobileTheme.corner(10), style: .continuous)
                            )
                    }
                    .buttonStyle(.plain)
                }

                Button {
                    MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                        customCadenceExpanded.toggle()
                    }
                } label: {
                    Text("chat_schedule_cadence_custom")
                        .font(.caption.weight(isCustomSelected ? .semibold : .medium))
                        .foregroundStyle(isCustomSelected ? mobileTheme.actionFg : mobileTheme.secondary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                        .frame(maxWidth: .infinity, minHeight: 34)
                        .background(
                            isCustomSelected ? mobileTheme.accentSoft : mobileTheme.canvas,
                            in: RoundedRectangle(cornerRadius: mobileTheme.corner(10), style: .continuous)
                        )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("chat-schedule-cadence-custom")
            }

            if isCustomSelected {
                customCadencePanel
            }
        }
        .padding(16)
    }

    private var customCadencePanel: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                cadenceKindPill(title: "chat_schedule_cadence_interval", selected: !isCronMode) {
                    isCronMode = false
                }
                cadenceKindPill(title: "Cron", selected: isCronMode) {
                    isCronMode = true
                }
                Spacer()
            }

            if isCronMode {
                TextField("*/15 * * * *", text: $cronExpr)
                    .font(.subheadline.monospaced())
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 40)
                    .background(
                        mobileTheme.panel,
                        in: RoundedRectangle(cornerRadius: mobileTheme.corner(10), style: .continuous)
                    )
                Text("chat_schedule_cron_hint")
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.tertiary)
            } else {
                HStack(spacing: 8) {
                    TextField("15", text: $intervalValueText)
                        .keyboardType(.numberPad)
                        .font(.subheadline)
                        .monospacedDigit()
                        .padding(.horizontal, 12)
                        .frame(width: 88, height: 40)
                        .background(
                            mobileTheme.panel,
                            in: RoundedRectangle(cornerRadius: mobileTheme.corner(10), style: .continuous)
                        )
                    unitPill(.minutes, title: "chat_schedule_unit_minutes")
                    unitPill(.hours, title: "chat_schedule_unit_hours")
                    Spacer()
                }
            }
        }
        .padding(12)
        .background(
            mobileTheme.canvas,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
        )
    }

    private var modeToggleRow: some View {
        Toggle(isOn: notifyOnlyOnChange) {
            VStack(alignment: .leading, spacing: 3) {
                Text("chat_schedule_notify_on_change_title")
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.foreground)
                Text(mode == .watch ? "chat_schedule_mode_watch_desc" : "chat_schedule_mode_direct_desc")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
            }
        }
        .tint(mobileTheme.action)
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .accessibilityIdentifier("chat-schedule-mode-toggle")
    }

    private var stopConditionRow: some View {
        let trimmedStop = stopCondition.trimmingCharacters(in: .whitespacesAndNewlines)
        return NavigationLink {
            ChatSchedulePromptEditorView(
                title: "chat_schedule_field_stop_condition",
                subtitle: "chat_schedule_stop_condition_hint",
                placeholder: "chat_schedule_stop_condition_placeholder",
                allowsSkills: false,
                suggestions: stopSuggestions,
                skills: [],
                text: $stopCondition
            )
        } label: {
            HStack(spacing: 12) {
                Text("chat_schedule_field_stop_condition")
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.foreground)
                Spacer(minLength: 8)
                if trimmedStop.isEmpty {
                    Text("chat_schedule_none")
                        .font(.subheadline)
                        .foregroundStyle(mobileTheme.tertiary)
                } else {
                    Text(verbatim: trimmedStop)
                        .font(.subheadline)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                }
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 50)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chat-schedule-edit-stop-condition")
    }
}

private extension ChatScheduleRulesCard {
    private func cadenceKindPill(title: LocalizedStringKey, selected: Bool, action: @escaping () -> Void) -> some View {
        Button {
            MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                action()
            }
        } label: {
            Text(title)
                .font(.caption.weight(selected ? .semibold : .medium))
                .foregroundStyle(selected ? mobileTheme.actionFg : mobileTheme.secondary)
                .padding(.horizontal, 10)
                .frame(minHeight: 30)
                .background(selected ? mobileTheme.accentSoft : mobileTheme.panel, in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private func unitPill(_ unit: ChatScheduleIntervalUnit, title: LocalizedStringKey) -> some View {
        let selected = intervalUnit == unit
        return Button {
            intervalUnit = unit
        } label: {
            Text(title)
                .font(.caption.weight(selected ? .semibold : .medium))
                .foregroundStyle(selected ? mobileTheme.actionFg : mobileTheme.secondary)
                .padding(.horizontal, 12)
                .frame(minHeight: 40)
                .background(
                    selected ? mobileTheme.accentSoft : mobileTheme.panel,
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(10), style: .continuous)
                )
        }
        .buttonStyle(.plain)
    }

    private func shortPresetLabel(_ minutes: Int) -> String {
        let isZh = locale.identifier.lowercased().hasPrefix("zh")
        if minutes >= 60, minutes % 60 == 0 {
            let hours = minutes / 60
            return isZh ? "\(hours)小时" : "\(hours)h"
        }
        return isZh ? "\(minutes)分" : "\(minutes)m"
    }
}
