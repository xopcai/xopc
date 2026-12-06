import SwiftUI

struct ChatScheduleSheetView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let configuration: GatewayConfiguration
    let conversationID: String
    let currentAgentID: String
    let assistantState: AssistantState
    let presentation: ChatScheduleSheetPresentation

    @State private var selectedTab: ChatScheduleSheetPresentation.Tab = .setup
    @State private var pagerProgress = PageScrollProgress()
    @State private var mode: ChatScheduleMode = .watch
    @State private var isCronMode = false
    @State private var intervalValueText = "15"
    @State private var intervalUnit: ChatScheduleIntervalUnit = .minutes
    @State private var cronExpr = "*/15 * * * *"
    @State private var watchPrompt = ""
    @State private var prompt = ""
    @State private var stopCondition = ""
    @State private var watcherAgentID = ""
    @State private var watcherModelID = ""
    @State private var showGuardrails = false
    @State private var maxRunsText = "\(ChatScheduleConstants.defaultMaxRuns)"
    @State private var expiresHoursText = "\(ChatScheduleConstants.defaultExpiresHours)"
    @State private var maxFailuresText = "\(ChatScheduleConstants.defaultMaxFailures)"
    @State private var validationError: String?
    @State private var confirmDelete = false
    @State private var didSeedForm = false

    @State private var skills: [ComposerPaletteItem] = []
    @State private var models: [ChatModel] = []
    @State private var agents: [AgentSummary] = []

    private var activeSchedule: ChatSchedule? {
        guard assistantState.chatScheduleState?.conversationId == conversationID else { return nil }
        return assistantState.chatScheduleState?.schedule
    }

    private var runs: [ChatScheduleRun] {
        guard assistantState.chatScheduleState?.conversationId == conversationID else { return [] }
        return assistantState.chatScheduleState?.runs ?? []
    }

    private var nativeAgents: [AgentSummary] {
        let source = agents.isEmpty ? assistantState.agents : agents
        return source.filter { !$0.isExternalRuntime }
    }

    private var skillDisplayNames: [String: String] {
        var map: [String: String] = [:]
        for item in skills where item.id.hasPrefix("skill:") {
            map[String(item.id.dropFirst(6))] = item.title
        }
        return map
    }

    private var selectedAgentLabel: String {
        if watcherAgentID.isEmpty {
            return AppLocalization.string("chat_schedule_watcher_agent_default", locale: locale)
        }
        return nativeAgents.first(where: { $0.id == watcherAgentID })?.localizedName(locale) ?? watcherAgentID
    }

    private var selectedModelLabel: String {
        if watcherModelID.isEmpty {
            return AppLocalization.string("chat_schedule_watcher_model_default", locale: locale)
        }
        return models.first(where: { $0.id == watcherModelID })?.localizedName(locale) ?? watcherModelID
    }

    private var stopSuggestions: [ChatScheduleStopSuggestion] {
        [
            ChatScheduleStopSuggestion(
                id: "pr",
                label: AppLocalization.string("chat_schedule_stop_chip_pr_label", locale: locale),
                value: AppLocalization.string("chat_schedule_stop_chip_pr_value", locale: locale)
            ),
            ChatScheduleStopSuggestion(
                id: "ci",
                label: AppLocalization.string("chat_schedule_stop_chip_ci_label", locale: locale),
                value: AppLocalization.string("chat_schedule_stop_chip_ci_value", locale: locale)
            ),
            ChatScheduleStopSuggestion(
                id: "noop",
                label: AppLocalization.string("chat_schedule_stop_chip_noop_label", locale: locale),
                value: AppLocalization.string("chat_schedule_stop_chip_noop_value", locale: locale)
            )
        ]
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                MobileSheetHeader(
                    title: AppLocalization.string("chat_schedule_sheet_title", locale: locale),
                    closeID: "chat-schedule-sheet-close",
                    onClose: { dismiss() }
                )

                SegmentedTabs(
                    options: [
                        SegmentOption(
                            id: ChatScheduleSheetPresentation.Tab.setup,
                            title: "chat_schedule_tab_setup",
                            accessibilityID: "chat-schedule-tab-setup"
                        ),
                        SegmentOption(
                            id: ChatScheduleSheetPresentation.Tab.log,
                            title: "chat_schedule_tab_log",
                            count: runs.isEmpty ? nil : runs.count,
                            accessibilityID: "chat-schedule-tab-log"
                        )
                    ],
                    selected: selectedTab,
                    label: "chat_schedule_sheet_title",
                    swipeToSelect: true,
                    pagerProgress: pagerProgress
                ) { next in
                    MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) {
                        selectedTab = next
                    }
                }
                .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
                .padding(.bottom, 8)

                MobilePagePager(
                    pages: [ChatScheduleSheetPresentation.Tab.setup, .log],
                    selection: $selectedTab,
                    progress: pagerProgress
                ) { page in
                    if page == .setup {
                        setupTabContent
                    } else {
                        ChatScheduleLogTabView(schedule: activeSchedule, runs: runs)
                    }
                }
                .accessibilityIdentifier("chat-schedule-pager")
            }
            .background(mobileTheme.panel)
            .toolbar(.hidden, for: .navigationBar)
            .task {
                seedInitialStateIfNeeded()
                await loadMetadata()
            }
            .task(id: watcherAgentID) {
                await loadModels()
            }
            .alert("chat_schedule_delete_confirm_title", isPresented: $confirmDelete) {
                Button("取消", role: .cancel) {}
                Button("删除", role: .destructive) {
                    Task { await deleteExisting() }
                }
            } message: {
                Text("chat_schedule_delete_confirm_message")
            }
        }
        .mobileSheetPreset(.large)
    }

    private var setupTabContent: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    statusBanner
                    if let existing = activeSchedule, existing.status != .draft, presentation.draftID == nil {
                        ChatScheduleExistingActionsBar(
                            schedule: existing,
                            isBusy: assistantState.chatScheduleBusy,
                            onTriggerNow: {
                                Task {
                                    await assistantState.triggerChatScheduleNow(
                                        scheduleID: existing.id,
                                        in: conversationID,
                                        using: GatewayClient(configuration: configuration),
                                        locale: locale
                                    )
                                }
                            },
                            onTogglePause: {
                                Task {
                                    await assistantState.toggleChatSchedulePause(
                                        schedule: existing,
                                        in: conversationID,
                                        using: GatewayClient(configuration: configuration)
                                    )
                                }
                            },
                            onRequestDelete: { confirmDelete = true }
                        )
                    }
                    modeSection
                    ChatScheduleCadenceSection(
                        isCronMode: $isCronMode,
                        intervalValueText: $intervalValueText,
                        intervalUnit: $intervalUnit,
                        cronExpr: $cronExpr
                    )
                    ChatSchedulePromptsSection(
                        mode: mode,
                        skills: skills,
                        skillDisplayNames: skillDisplayNames,
                        stopSuggestions: stopSuggestions,
                        watchPrompt: $watchPrompt,
                        prompt: $prompt,
                        stopCondition: $stopCondition
                    )
                    if mode == .watch {
                        ChatScheduleWatcherTargetSection(
                            agents: nativeAgents,
                            models: models,
                            selectedAgentLabel: selectedAgentLabel,
                            selectedModelLabel: selectedModelLabel,
                            watcherAgentID: $watcherAgentID,
                            watcherModelID: $watcherModelID
                        )
                    }
                    ChatScheduleGuardrailsSection(
                        isExpanded: $showGuardrails,
                        maxRunsText: $maxRunsText,
                        expiresHoursText: $expiresHoursText,
                        maxFailuresText: $maxFailuresText
                    )
                }
                .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
                .padding(.vertical, 12)
            }
            bottomSaveBar
        }
    }
}

private extension ChatScheduleSheetView {
    @ViewBuilder
    var statusBanner: some View {
        if let message = validationError ?? assistantState.chatScheduleError {
            Text(verbatim: message)
                .font(.caption)
                .foregroundStyle(mobileTheme.danger)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    mobileTheme.dangerSoft,
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                )
        } else if let notice = assistantState.chatScheduleNotice {
            Text(verbatim: notice)
                .font(.caption)
                .foregroundStyle(mobileTheme.foreground)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    mobileTheme.input,
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                )
        }
    }

    var modeSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("chat_schedule_mode_section")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
            SegmentedTabs(
                options: [
                    SegmentOption(
                        id: ChatScheduleMode.watch,
                        title: "chat_schedule_mode_watch",
                        icon: "eye",
                        accessibilityID: "chat-schedule-mode-watch"
                    ),
                    SegmentOption(
                        id: ChatScheduleMode.direct,
                        title: "chat_schedule_mode_direct",
                        icon: "clock",
                        accessibilityID: "chat-schedule-mode-direct"
                    )
                ],
                selected: mode,
                label: "chat_schedule_mode_section"
            ) { next in
                MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                    mode = next
                    validationError = nil
                }
            }
            Text(mode == .watch ? "chat_schedule_mode_watch_desc" : "chat_schedule_mode_direct_desc")
                .font(.caption)
                .foregroundStyle(mobileTheme.tertiary)
        }
    }

    var bottomSaveBar: some View {
        let isEditingActive = activeSchedule != nil && activeSchedule?.status.isTerminal == false && presentation.draftID == nil
        return Button {
            Task { await save() }
        } label: {
            Text(isEditingActive ? "chat_schedule_save_changes" : "chat_schedule_save_enable")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.onAction)
                .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightLg)
                .background(mobileTheme.action, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(assistantState.chatScheduleBusy)
        .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
        .padding(.vertical, 12)
        .accessibilityIdentifier("chat-schedule-save-button")
    }

    func seedInitialStateIfNeeded() {
        guard !didSeedForm else { return }
        didSeedForm = true
        selectedTab = presentation.initialTab
        let existing = activeSchedule
        mode = presentation.mode ?? existing?.mode ?? .watch
        prompt = presentation.prompt ?? existing?.prompt ?? ""
        watchPrompt = presentation.watchPrompt ?? existing?.watchPrompt ?? ""
        watcherAgentID = presentation.watcherAgentID ?? existing?.watcherAgentId ?? ""
        watcherModelID = presentation.watcherModel ?? existing?.watcherModel ?? ""
        stopCondition = presentation.stopCondition ?? existing?.stopCondition ?? ""
        if let maxRuns = presentation.maxRuns ?? existing?.maxRuns {
            maxRunsText = "\(maxRuns)"
        }
        if let hours = presentation.expiresInHours {
            expiresHoursText = hours.truncatingRemainder(dividingBy: 1) == 0 ? "\(Int(hours))" : "\(hours)"
        }
        if let failures = existing?.maxConsecutiveFailures {
            maxFailuresText = "\(failures)"
        }
        let rule = presentation.schedule ?? existing?.schedule
        if case let .cron(expr, _) = rule {
            isCronMode = true
            cronExpr = expr
        } else if case let .interval(everyMs, _) = rule {
            isCronMode = false
            let minutes = max(1, Int((Double(everyMs) / 60000.0).rounded()))
            if minutes >= 60, minutes % 60 == 0 {
                intervalUnit = .hours
                intervalValueText = "\(minutes / 60)"
            } else {
                intervalUnit = .minutes
                intervalValueText = "\(minutes)"
            }
        }
    }

    @MainActor
    func loadMetadata() async {
        let client = GatewayClient(configuration: configuration)
        if let palette = try? await client.fetchComposerPalette(language: locale.identifier), !Task.isCancelled {
            skills = palette.filter { $0.id.hasPrefix("skill:") }
        }
        if assistantState.agents.isEmpty, let catalog = try? await client.fetchAgents(), !Task.isCancelled {
            agents = catalog.agents
        }
        await loadModels()
    }

    @MainActor
    func loadModels() async {
        let targetAgent = watcherAgentID.isEmpty ? currentAgentID : watcherAgentID
        guard let catalog = try? await GatewayClient(configuration: configuration).fetchModels(agentID: targetAgent),
              !Task.isCancelled
        else { return }
        models = catalog.models
    }

    func resolveScheduleRule() -> ChatScheduleRule? {
        if isCronMode {
            let trimmedCron = cronExpr.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmedCron.isEmpty else {
                validationError = AppLocalization.string("chat_schedule_validation_cron_required", locale: locale)
                return nil
            }
            return .cron(expr: trimmedCron, timeZone: TimeZone.current.identifier)
        }
        let numeric = Int(intervalValueText.trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
        let minutes = intervalUnit == .hours ? numeric * 60 : numeric
        guard minutes >= 1 else {
            validationError = AppLocalization.string("chat_schedule_validation_interval_required", locale: locale)
            return nil
        }
        return .interval(everyMs: max(ChatScheduleConstants.minIntervalMs, minutes * 60000))
    }

    @MainActor
    func save() async {
        validationError = nil
        let trimmedPrompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedPrompt.isEmpty else {
            validationError = AppLocalization.string("chat_schedule_validation_prompt_required", locale: locale)
            return
        }
        if mode == .watch, watchPrompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            validationError = AppLocalization.string("chat_schedule_validation_watch_prompt_required", locale: locale)
            return
        }
        guard let rule = resolveScheduleRule() else { return }
        let maxRuns = Int(maxRunsText.trimmingCharacters(in: .whitespacesAndNewlines))
        let expiresHours = Double(expiresHoursText.trimmingCharacters(in: .whitespacesAndNewlines))
        let maxFailures = max(1, Int(maxFailuresText.trimmingCharacters(in: .whitespacesAndNewlines)) ?? ChatScheduleConstants.defaultMaxFailures)

        let request = ChatScheduleSaveRequest(
            existingSchedule: presentation.draftID == nil ? activeSchedule : nil,
            draftID: presentation.draftID,
            mode: mode,
            prompt: trimmedPrompt,
            watchPrompt: watchPrompt,
            watcherAgentID: watcherAgentID,
            watcherModel: watcherModelID,
            rule: rule,
            stopCondition: stopCondition,
            maxRuns: maxRuns,
            maxConsecutiveFailures: maxFailures,
            expiresInHours: expiresHours
        )
        let saved = await assistantState.saveChatSchedule(
            request,
            in: conversationID,
            using: GatewayClient(configuration: configuration),
            locale: locale
        )
        if saved {
            dismiss()
        }
    }

    @MainActor
    func deleteExisting() async {
        guard let existing = activeSchedule else { return }
        let deleted = await assistantState.deleteChatSchedule(
            scheduleID: existing.id,
            in: conversationID,
            using: GatewayClient(configuration: configuration)
        )
        if deleted {
            dismiss()
        }
    }
}
