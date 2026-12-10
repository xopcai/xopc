import SwiftUI

enum ChatScheduleIntervalUnit: String, Hashable {
    case minutes
    case hours
}

struct ChatScheduleStarterTemplate: Identifiable {
    let id: String
    let labelKey: LocalizedStringKey
    let systemImage: String
    let mode: ChatScheduleMode
    let intervalMinutes: Int
    let promptKey: String
    let stopConditionKey: String?
}

struct ChatScheduleInsetDivider: View {
    @Environment(\.mobileTheme) private var mobileTheme
    var leadingInset: CGFloat = 16

    var body: some View {
        Rectangle()
            .fill(mobileTheme.border.opacity(0.55))
            .frame(height: 0.5)
            .padding(.leading, leadingInset)
    }
}

struct ChatScheduleStatusCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let schedule: ChatSchedule
    let isBusy: Bool
    let onTriggerNow: () -> Void
    let onTogglePause: () -> Void

    private var statusColor: Color {
        switch schedule.status {
        case .active: mobileTheme.success
        case .paused: mobileTheme.warningForeground
        case .failed: mobileTheme.danger
        default: mobileTheme.tertiary
        }
    }

    private var statusTitleKey: LocalizedStringKey {
        switch schedule.status {
        case .active:
            schedule.mode == .watch ? "chat_schedule_dock_watching" : "chat_schedule_dock_scheduled"
        case .paused:
            schedule.mode == .watch ? "chat_schedule_dock_watch_paused" : "chat_schedule_dock_direct_paused"
        case .expired:
            "chat_schedule_dock_expired"
        case .failed:
            "chat_schedule_dock_failed"
        case .completed:
            "chat_schedule_dock_stopped"
        default:
            "chat_schedule_status_ended"
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Circle()
                    .fill(statusColor)
                    .frame(width: 8, height: 8)
                    .accessibilityHidden(true)
                Text(statusTitleKey)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                Spacer()
                if schedule.status == .active, let nextRun = schedule.nextRunAtMs {
                    Text(verbatim: String(
                        format: AppLocalization.string("chat_schedule_dock_next_time", locale: locale),
                        locale: locale,
                        ChatScheduleFormatting.shortTime(nextRun, locale: locale)
                    ))
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .monospacedDigit()
                } else {
                    Text(verbatim: ChatScheduleFormatting.cadence(schedule.schedule, locale: locale))
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 13)

            ChatScheduleInsetDivider()

            HStack(spacing: 0) {
                if schedule.status == .active {
                    Button(action: onTriggerNow) {
                        Label(
                            schedule.mode == .watch ? "chat_schedule_action_check_now" : "chat_schedule_action_run_now",
                            systemImage: "bolt.fill"
                        )
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.actionFg)
                        .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightMd)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy)
                    .accessibilityIdentifier("chat-schedule-trigger-now")

                    Rectangle()
                        .fill(mobileTheme.border.opacity(0.55))
                        .frame(width: 0.5, height: 22)
                }

                Button(action: onTogglePause) {
                    Label(
                        schedule.status == .active
                            ? "chat_schedule_action_pause"
                            : (schedule.status.isTerminal ? "chat_schedule_action_reenable" : "chat_schedule_action_resume"),
                        systemImage: schedule.status == .active ? "pause.fill" : "play.fill"
                    )
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightMd)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
                .accessibilityIdentifier("chat-schedule-toggle-pause")
            }
        }
        .background(
            mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
    }
}

struct ChatScheduleTaskSection: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let mode: ChatScheduleMode
    let hasCustomWatchPrompt: Bool
    let skills: [ComposerPaletteItem]
    let skillDisplayNames: [String: String]
    @Binding var watchPrompt: String
    @Binding var prompt: String

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(mode == .watch ? "chat_schedule_field_task" : "chat_schedule_field_direct_prompt")
                .font(.footnote.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 4)

            VStack(spacing: 0) {
                if mode == .watch, hasCustomWatchPrompt {
                    NavigationLink {
                        ChatSchedulePromptEditorView(
                            title: "chat_schedule_field_watch_prompt",
                            subtitle: "chat_schedule_watch_prompt_hint",
                            placeholder: "chat_schedule_watch_prompt_placeholder",
                            allowsSkills: true,
                            suggestions: [],
                            skills: skills,
                            text: $watchPrompt
                        )
                    } label: {
                        taskRow(
                            caption: "chat_schedule_field_watch_prompt",
                            placeholder: "chat_schedule_watch_prompt_placeholder",
                            rawText: watchPrompt
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chat-schedule-edit-watch-prompt")

                    ChatScheduleInsetDivider()

                    NavigationLink {
                        ChatSchedulePromptEditorView(
                            title: "chat_schedule_field_dispatch_prompt",
                            subtitle: "chat_schedule_dispatch_prompt_hint",
                            placeholder: "chat_schedule_dispatch_prompt_placeholder",
                            allowsSkills: true,
                            suggestions: [],
                            skills: skills,
                            text: $prompt
                        )
                    } label: {
                        taskRow(
                            caption: "chat_schedule_field_dispatch_prompt",
                            placeholder: "chat_schedule_dispatch_prompt_placeholder",
                            rawText: prompt
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chat-schedule-edit-prompt")
                } else {
                    NavigationLink {
                        ChatSchedulePromptEditorView(
                            title: mode == .watch ? "chat_schedule_field_task" : "chat_schedule_field_direct_prompt",
                            subtitle: mode == .watch ? "chat_schedule_task_hint" : "chat_schedule_direct_prompt_hint",
                            placeholder: mode == .watch ? "chat_schedule_task_placeholder" : "chat_schedule_direct_prompt_placeholder",
                            allowsSkills: true,
                            suggestions: [],
                            skills: skills,
                            text: $prompt
                        )
                    } label: {
                        taskRow(
                            caption: nil,
                            placeholder: mode == .watch ? "chat_schedule_task_placeholder" : "chat_schedule_direct_prompt_placeholder",
                            rawText: prompt
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chat-schedule-edit-prompt")
                }
            }
            .background(
                mobileTheme.panel,
                in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
            )
        }
    }

    private func taskRow(
        caption: LocalizedStringKey?,
        placeholder: LocalizedStringKey,
        rawText: String
    ) -> some View {
        let parsed = ChatScheduleFormatting.extractSkills(from: rawText)
        let isEmpty = parsed.body.isEmpty && parsed.skills.isEmpty
        return HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                if let caption {
                    Text(caption)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                }
                if !parsed.skills.isEmpty {
                    ChatScheduleSkillPillsView(skills: parsed.skills, displayNames: skillDisplayNames)
                }
                if isEmpty {
                    Text(placeholder)
                        .font(.body)
                        .foregroundStyle(mobileTheme.tertiary)
                        .lineLimit(3)
                        .multilineTextAlignment(.leading)
                } else if !parsed.body.isEmpty {
                    Text(verbatim: parsed.body)
                        .font(.body)
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(4)
                        .multilineTextAlignment(.leading)
                }
            }
            Spacer(minLength: 4)
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.tertiary)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, caption == nil ? 16 : 13)
        .frame(maxWidth: .infinity, minHeight: caption == nil ? 76 : 56, alignment: .leading)
        .contentShape(.rect)
    }
}

struct ChatScheduleStarterStrip: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let templates: [ChatScheduleStarterTemplate]
    let onSelect: (ChatScheduleStarterTemplate) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(templates) { template in
                    Button {
                        onSelect(template)
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: template.systemImage)
                                .font(.caption)
                                .foregroundStyle(mobileTheme.actionFg)
                            Text(template.labelKey)
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(mobileTheme.foreground)
                        }
                        .padding(.horizontal, 12)
                        .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                        .background(mobileTheme.panel, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}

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
        return ChatScheduleFormatting.cadence(.interval(everyMs: mins * 60_000), locale: locale)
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

struct ChatScheduleAdvancedSection: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let mode: ChatScheduleMode
    let isCustomized: Bool
    let hasCustomWatchPrompt: Bool
    let agents: [AgentSummary]
    let models: [ChatModel]
    let skills: [ComposerPaletteItem]
    let selectedAgentLabel: String
    let selectedModelLabel: String

    @Binding var isExpanded: Bool
    @Binding var watchPrompt: String
    @Binding var watcherAgentID: String
    @Binding var watcherModelID: String
    @Binding var maxRunsText: String
    @Binding var expiresHoursText: String
    @Binding var maxFailuresText: String

    var body: some View {
        VStack(spacing: 0) {
            Button {
                MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: 8) {
                    Text("chat_schedule_advanced_section")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                    Spacer()
                    Text(isCustomized ? "chat_schedule_advanced_summary_custom" : "chat_schedule_advanced_summary_default")
                        .font(.caption)
                        .foregroundStyle(isCustomized ? mobileTheme.actionFg : mobileTheme.tertiary)
                        .lineLimit(1)
                    Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.tertiary)
                        .accessibilityHidden(true)
                }
                .padding(.horizontal, 16)
                .frame(minHeight: 50)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-schedule-advanced-toggle")

            if isExpanded {
                if mode == .watch {
                    ChatScheduleInsetDivider()
                    NavigationLink {
                        ChatSchedulePromptEditorView(
                            title: "chat_schedule_field_watch_prompt",
                            subtitle: "chat_schedule_watch_prompt_hint",
                            placeholder: "chat_schedule_watch_prompt_placeholder",
                            allowsSkills: true,
                            suggestions: [],
                            skills: skills,
                            text: $watchPrompt
                        )
                    } label: {
                        navigationRow(
                            title: "chat_schedule_separate_watch_prompt",
                            value: hasCustomWatchPrompt ? nil : "chat_schedule_same_as_task",
                            valueText: hasCustomWatchPrompt ? watchPrompt.trimmingCharacters(in: .whitespacesAndNewlines) : nil
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chat-schedule-edit-watch-prompt")

                    ChatScheduleInsetDivider()
                    NavigationLink {
                        ChatScheduleAgentPickerView(agents: agents, selectedAgentID: $watcherAgentID)
                    } label: {
                        navigationRow(
                            title: "chat_schedule_watcher_agent_label",
                            value: nil,
                            valueText: selectedAgentLabel
                        )
                    }
                    .buttonStyle(.plain)

                    ChatScheduleInsetDivider()
                    NavigationLink {
                        ChatScheduleModelPickerView(models: models, selectedModelID: $watcherModelID)
                    } label: {
                        navigationRow(
                            title: "chat_schedule_watcher_model_label",
                            value: nil,
                            valueText: selectedModelLabel
                        )
                    }
                    .buttonStyle(.plain)
                }

                ChatScheduleInsetDivider()
                numberRow(title: "chat_schedule_max_runs_label", text: $maxRunsText, placeholder: "50")
                ChatScheduleInsetDivider()
                numberRow(title: "chat_schedule_expires_hours_label", text: $expiresHoursText, placeholder: "24")
                ChatScheduleInsetDivider()
                numberRow(title: "chat_schedule_max_failures_label", text: $maxFailuresText, placeholder: "3")
            }
        }
        .background(
            mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
    }

    private func navigationRow(
        title: LocalizedStringKey,
        value: LocalizedStringKey?,
        valueText: String?
    ) -> some View {
        HStack(spacing: 10) {
            Text(title)
                .font(.subheadline)
                .foregroundStyle(mobileTheme.foreground)
            Spacer(minLength: 8)
            if let valueText {
                Text(verbatim: valueText)
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
            } else if let value {
                Text(value)
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.tertiary)
                    .lineLimit(1)
            }
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.tertiary)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 48)
        .contentShape(.rect)
    }

    private func numberRow(title: LocalizedStringKey, text: Binding<String>, placeholder: String) -> some View {
        HStack(spacing: 10) {
            Text(title)
                .font(.subheadline)
                .foregroundStyle(mobileTheme.foreground)
            Spacer()
            TextField(placeholder, text: text)
                .keyboardType(.numberPad)
                .multilineTextAlignment(.trailing)
                .font(.subheadline)
                .monospacedDigit()
                .padding(.horizontal, 10)
                .frame(width: 84, height: 34)
                .background(
                    mobileTheme.canvas,
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusXs), style: .continuous)
                )
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 48)
    }
}
