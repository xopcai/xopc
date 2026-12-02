import SwiftUI

enum ChatScheduleIntervalUnit: String, Hashable {
    case minutes
    case hours
}

struct ChatScheduleExistingActionsBar: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let schedule: ChatSchedule
    let isBusy: Bool
    let onTriggerNow: () -> Void
    let onTogglePause: () -> Void
    let onRequestDelete: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            if schedule.status == .active {
                Button(action: onTriggerNow) {
                    Label(
                        schedule.mode == .watch ? "chat_schedule_action_check_now" : "chat_schedule_action_run_now",
                        systemImage: "bolt.fill"
                    )
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.actionFg)
                    .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm)
                    .background(mobileTheme.accentSoft, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
                .accessibilityIdentifier("chat-schedule-trigger-now")
            }

            Button(action: onTogglePause) {
                Label(
                    schedule.status == .active
                        ? "chat_schedule_action_pause"
                        : (schedule.status.isTerminal ? "chat_schedule_action_reenable" : "chat_schedule_action_resume"),
                    systemImage: schedule.status == .active ? "pause.fill" : "play.fill"
                )
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
                .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm)
                .background(mobileTheme.input, in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(isBusy)
            .accessibilityIdentifier("chat-schedule-toggle-pause")

            Button(action: onRequestDelete) {
                Image(systemName: "trash")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.danger)
                    .frame(width: MobileDesignTokens.buttonHeightSm, height: MobileDesignTokens.buttonHeightSm)
                    .background(mobileTheme.dangerSoft, in: Circle())
            }
            .buttonStyle(.plain)
            .disabled(isBusy)
            .accessibilityLabel("删除")
            .accessibilityIdentifier("chat-schedule-delete")
        }
    }
}

struct ChatScheduleCadenceSection: View {
    @Environment(\.mobileTheme) private var mobileTheme

    @Binding var isCronMode: Bool
    @Binding var intervalValueText: String
    @Binding var intervalUnit: ChatScheduleIntervalUnit
    @Binding var cronExpr: String

    private var selectedIntervalMinutes: Int? {
        guard let numeric = Int(intervalValueText.trimmingCharacters(in: .whitespacesAndNewlines)), numeric > 0 else {
            return nil
        }
        return intervalUnit == .hours ? numeric * 60 : numeric
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("chat_schedule_cadence_section")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(ChatScheduleConstants.intervalPresetMinutes, id: \.self) { minutes in
                        let selected = !isCronMode && selectedIntervalMinutes == minutes
                        Button {
                            isCronMode = false
                            if minutes >= 60, minutes % 60 == 0 {
                                intervalUnit = .hours
                                intervalValueText = "\(minutes / 60)"
                            } else {
                                intervalUnit = .minutes
                                intervalValueText = "\(minutes)"
                            }
                        } label: {
                            Text(verbatim: presetLabel(minutes))
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(selected ? mobileTheme.onAction : mobileTheme.foreground)
                                .padding(.horizontal, 12)
                                .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                                .background(selected ? mobileTheme.action : mobileTheme.input, in: Capsule())
                        }
                        .buttonStyle(.plain)
                    }

                    Button {
                        isCronMode = true
                    } label: {
                        Text(verbatim: "Cron")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(isCronMode ? mobileTheme.onAction : mobileTheme.foreground)
                            .padding(.horizontal, 12)
                            .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                            .background(isCronMode ? mobileTheme.action : mobileTheme.input, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }

            if isCronMode {
                TextField("*/15 * * * *", text: $cronExpr)
                    .font(.body.monospaced())
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .padding(.horizontal, 12)
                    .frame(minHeight: MobileDesignTokens.buttonHeightMd)
                    .background(
                        mobileTheme.input,
                        in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                    )
                Text("chat_schedule_cron_hint")
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.tertiary)
            } else {
                HStack(spacing: 8) {
                    TextField("15", text: $intervalValueText)
                        .keyboardType(.numberPad)
                        .font(.body)
                        .padding(.horizontal, 12)
                        .frame(width: 96, height: MobileDesignTokens.buttonHeightMd)
                        .background(
                            mobileTheme.input,
                            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                        )
                    unitPill(.minutes, title: "chat_schedule_unit_minutes")
                    unitPill(.hours, title: "chat_schedule_unit_hours")
                    Spacer()
                }
            }
        }
    }

    private func unitPill(_ unit: ChatScheduleIntervalUnit, title: LocalizedStringKey) -> some View {
        let selected = intervalUnit == unit
        return Button {
            intervalUnit = unit
        } label: {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(selected ? mobileTheme.actionFg : mobileTheme.secondary)
                .padding(.horizontal, 12)
                .frame(minHeight: MobileDesignTokens.buttonHeightMd)
                .background(selected ? mobileTheme.accentSoft : mobileTheme.input, in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private func presetLabel(_ minutes: Int) -> String {
        if minutes >= 60, minutes % 60 == 0 {
            return "\(minutes / 60)h"
        }
        return "\(minutes)m"
    }
}

struct ChatSchedulePromptSummaryCard: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let title: LocalizedStringKey
    let placeholder: LocalizedStringKey
    let rawText: String
    let allowsSkills: Bool
    let skillDisplayNames: [String: String]

    var body: some View {
        let parsed: (skills: [String], body: String) = allowsSkills
            ? ChatScheduleFormatting.extractSkills(from: rawText)
            : (skills: [], body: rawText.trimmingCharacters(in: .whitespacesAndNewlines))
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
                    .accessibilityHidden(true)
            }
            if !parsed.skills.isEmpty {
                ChatScheduleSkillPillsView(skills: parsed.skills, displayNames: skillDisplayNames)
            }
            if parsed.body.isEmpty, parsed.skills.isEmpty {
                Text(placeholder)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.tertiary)
                    .lineLimit(2)
            } else if !parsed.body.isEmpty {
                Text(verbatim: parsed.body)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(3)
                    .multilineTextAlignment(.leading)
            }
        }
        .padding(MobileDesignTokens.cardPaddingCompact)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            mobileTheme.input,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
        )
    }
}

struct ChatScheduleGuardrailsSection: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @Binding var isExpanded: Bool
    @Binding var maxRunsText: String
    @Binding var expiresHoursText: String
    @Binding var maxFailuresText: String

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                    isExpanded.toggle()
                }
            } label: {
                HStack {
                    Text("chat_schedule_guardrails_section")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.secondary)
                    Spacer()
                    Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.tertiary)
                }
                .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)

            if isExpanded {
                VStack(spacing: 10) {
                    guardrailField("chat_schedule_max_runs_label", text: $maxRunsText, placeholder: "50")
                    guardrailField("chat_schedule_expires_hours_label", text: $expiresHoursText, placeholder: "24")
                    guardrailField("chat_schedule_max_failures_label", text: $maxFailuresText, placeholder: "3")
                }
            }
        }
    }

    private func guardrailField(_ title: LocalizedStringKey, text: Binding<String>, placeholder: String) -> some View {
        HStack(spacing: 10) {
            Text(title)
                .font(.subheadline)
                .foregroundStyle(mobileTheme.foreground)
            Spacer()
            TextField(placeholder, text: text)
                .keyboardType(.numberPad)
                .multilineTextAlignment(.trailing)
                .font(.body)
                .padding(.horizontal, 10)
                .frame(width: 88, height: MobileDesignTokens.buttonHeightSm)
                .background(
                    mobileTheme.panel,
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusXs), style: .continuous)
                )
        }
        .padding(.horizontal, MobileDesignTokens.cardPaddingCompact)
        .frame(minHeight: MobileDesignTokens.buttonHeightLg)
        .background(
            mobileTheme.input,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
        )
    }
}

struct ChatSchedulePromptsSection: View {
    let mode: ChatScheduleMode
    let skills: [ComposerPaletteItem]
    let skillDisplayNames: [String: String]
    let stopSuggestions: [ChatScheduleStopSuggestion]
    @Binding var watchPrompt: String
    @Binding var prompt: String
    @Binding var stopCondition: String

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if mode == .watch {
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
                    ChatSchedulePromptSummaryCard(
                        title: "chat_schedule_field_watch_prompt",
                        placeholder: "chat_schedule_watch_prompt_placeholder",
                        rawText: watchPrompt,
                        allowsSkills: true,
                        skillDisplayNames: skillDisplayNames
                    )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("chat-schedule-edit-watch-prompt")
            }

            NavigationLink {
                ChatSchedulePromptEditorView(
                    title: mode == .watch ? "chat_schedule_field_dispatch_prompt" : "chat_schedule_field_direct_prompt",
                    subtitle: mode == .watch ? "chat_schedule_dispatch_prompt_hint" : "chat_schedule_direct_prompt_hint",
                    placeholder: mode == .watch ? "chat_schedule_dispatch_prompt_placeholder" : "chat_schedule_direct_prompt_placeholder",
                    allowsSkills: true,
                    suggestions: [],
                    skills: skills,
                    text: $prompt
                )
            } label: {
                ChatSchedulePromptSummaryCard(
                    title: mode == .watch ? "chat_schedule_field_dispatch_prompt" : "chat_schedule_field_direct_prompt",
                    placeholder: mode == .watch ? "chat_schedule_dispatch_prompt_placeholder" : "chat_schedule_direct_prompt_placeholder",
                    rawText: prompt,
                    allowsSkills: true,
                    skillDisplayNames: skillDisplayNames
                )
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-schedule-edit-prompt")

            NavigationLink {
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
                ChatSchedulePromptSummaryCard(
                    title: "chat_schedule_field_stop_condition",
                    placeholder: "chat_schedule_stop_condition_placeholder",
                    rawText: stopCondition,
                    allowsSkills: false,
                    skillDisplayNames: [:]
                )
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-schedule-edit-stop-condition")
        }
    }
}

struct ChatScheduleWatcherTargetSection: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let agents: [AgentSummary]
    let models: [ChatModel]
    let selectedAgentLabel: String
    let selectedModelLabel: String
    @Binding var watcherAgentID: String
    @Binding var watcherModelID: String

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("chat_schedule_watcher_target_section")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
            NavigationLink {
                ChatScheduleAgentPickerView(agents: agents, selectedAgentID: $watcherAgentID)
            } label: {
                pickerRow(title: "chat_schedule_watcher_agent_label", value: selectedAgentLabel, symbol: "person.crop.circle")
            }
            .buttonStyle(.plain)
            NavigationLink {
                ChatScheduleModelPickerView(models: models, selectedModelID: $watcherModelID)
            } label: {
                pickerRow(title: "chat_schedule_watcher_model_label", value: selectedModelLabel, symbol: "waveform")
            }
            .buttonStyle(.plain)
        }
    }

    private func pickerRow(title: LocalizedStringKey, value: String, symbol: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: symbol)
                .font(.subheadline)
                .foregroundStyle(mobileTheme.secondary)
                .frame(width: 22)
                .accessibilityHidden(true)
            Text(title)
                .font(.subheadline)
                .foregroundStyle(mobileTheme.foreground)
            Spacer()
            Text(verbatim: value)
                .font(.footnote)
                .foregroundStyle(mobileTheme.secondary)
                .lineLimit(1)
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.tertiary)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, MobileDesignTokens.cardPaddingCompact)
        .frame(minHeight: MobileDesignTokens.buttonHeightLg)
        .background(
            mobileTheme.input,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
        )
    }
}
