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
