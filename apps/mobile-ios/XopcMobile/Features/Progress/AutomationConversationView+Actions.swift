import SwiftUI

extension AutomationConversationView {
    var floatingTopBar: some View {
        HStack {
            MobileHeaderIconButton("返回", systemImage: "chevron.backward") {
                dismissView()
            }
            .accessibilityIdentifier("automation-conversation-back")

            Spacer(minLength: 8)

            HStack(spacing: 0) {
                if automation?.canRunFromMobile == true {
                    Button {
                        Task { await triggerRunNow() }
                    } label: {
                        Image(systemName: "play.fill")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(isWorking ? mobileTheme.tertiary : mobileTheme.foreground)
                            .frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .disabled(isWorking)
                    .accessibilityLabel("立即运行")
                    .accessibilityIdentifier("automation-conversation-run")
                }

                if automation != nil {
                    Button {
                        openControlSheet()
                    } label: {
                        Image(systemName: "ellipsis.circle")
                            .font(.body.weight(.medium))
                            .foregroundStyle(mobileTheme.foreground)
                            .frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("任务设置")
                    .accessibilityIdentifier("automation-conversation-settings")
                }
            }
            .padding(.horizontal, 2)
            .frame(height: 44)
            .background(mobileTheme.panel, in: Capsule())
        }
        .padding(.horizontal, 14)
        .padding(.top, 8)
    }

    func dismissView() {
        if let onDismiss {
            onDismiss()
        } else {
            dismiss()
        }
    }

    func openControlSheet() {
        guard automation != nil else { return }
        selectedDiagnosticRunID = nil
        controlSheetOpen = true
    }

    func openDiagnostics(for run: AutomationRunRecord) {
        guard automation != nil else { return }
        selectedDiagnosticRunID = run.id
        controlSheetOpen = true
    }

    @MainActor
    func sendRepairPrompt(for run: AutomationRunRecord) async {
        if let automationID = resolvedAutomationID, !isReadOnlySystemTask, let selection = try? await GatewayClient(configuration: configuration).openAutomationConversation(
            automationId: automationID,
            runId: run.id
        ), !Task.isCancelled {
            conversation = selection
        }
        let isZh = locale.language.languageCode?.identifier == "zh"
        let rawError = run.error?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let localizedError = rawError.isEmpty ? "" : AutomationRunErrorCopy.display(rawError, locale: locale)
        let prompt: String = if isZh {
            localizedError.isEmpty
                ? "请帮我排查这次定时任务运行失败的原因，并引导我修复。"
                : "请帮我排查这次运行失败的原因并修复（错误：\(localizedError)）。"
        } else {
            localizedError.isEmpty
                ? "Please diagnose why this scheduled task run failed and help me fix it."
                : "Please diagnose why this run failed and help me fix it (error: \(localizedError))."
        }
        externalSendRequest = ExternalChatSendRequest(text: prompt)
    }

    @MainActor
    // swiftlint:disable:next cyclomatic_complexity function_body_length
    func initialLoad() async {
        loadError = nil
        actionError = nil
        let cached = initialAutomationID.flatMap {
            AutomationConversationCache.shared.snapshot(configuration: configuration, automationID: $0)
        }
        let warmReady = cached?.runsLoaded == true && (cached?.conversation != nil || cached?.isReadOnlySystemTask == true)
        if !warmReady {
            isLoading = true
            resolvedAutomationID = initialAutomationID
            initialRunRecord = nil
            if let initialID = initialAutomationID {
                automation = AutomationConversationCache.shared.seedAutomation(configuration: configuration, automationID: initialID)
            } else {
                automation = nil
            }
            runs = []
            conversation = nil
            agentDisplayName = nil
            isReadOnlySystemTask = false
            didAutoOpenSheet = false
            pendingDismissAfterDelete = false
            selectedDiagnosticRunID = nil
            externalSendRequest = nil
            wasAssistantRunning = false
        } else {
            // Warm cache already populated state in init; silently refresh in the background
            // without clearing the rendered timeline or resetting scroll position.
            autoOpenControlSheetIfNeeded()
        }
        defer { isLoading = false }

        let client = GatewayClient(configuration: configuration)
        guard let automationID = await resolveTargetAutomationID(client: client) else { return }

        let seededSupportsConfig = automation?.supportsConfigurationChat ?? true
        do {
            async let fetchedAutomationTask = client.fetchAutomation(id: automationID)
            async let loadedRunsTask: [AutomationRunRecord] = await (try? client.fetchAutomationRuns(id: automationID)) ?? []
            async let agentsTask: [AgentSummary] = await (try? client.fetchAgents().agents) ?? []
            async let configResultTask: ConfigurationChatLoadResult? = seededSupportsConfig
                ? await fetchConfigurationChat(client: client, automationID: automationID)
                : nil

            let fetchedAutomation = try await fetchedAutomationTask
            try Task.checkCancellation()

            let resolvedConfig: ConfigurationChatLoadResult = if !fetchedAutomation.supportsConfigurationChat {
                .readOnly
            } else if let concurrentConfig = await configResultTask {
                concurrentConfig
            } else {
                await fetchConfigurationChat(client: client, automationID: automationID)
            }

            let loadedRuns = await loadedRunsTask
            let agents = await agentsTask
            guard !Task.isCancelled else { return }

            let mergedRuns = mergedWithInitialRun(loadedRuns)
            automation = fetchedAutomation
            runs = mergedRuns
            switch resolvedConfig {
            case let .ready(selection):
                if conversation?.id != selection.id {
                    conversation = selection
                }
                isReadOnlySystemTask = false
            case .readOnly:
                conversation = nil
                isReadOnlySystemTask = true
            case let .failed(message):
                if conversation == nil {
                    actionError = message
                }
            }
            applyAgentName(from: agents, for: fetchedAutomation)
            AutomationConversationCache.shared.update(configuration: configuration, automationID: automationID) { snap in
                snap.automation = fetchedAutomation
                snap.runs = mergedRuns
                snap.runsLoaded = true
                snap.conversation = conversation
                snap.isReadOnlySystemTask = isReadOnlySystemTask
                snap.agentDisplayName = agentDisplayName
            }
            autoOpenControlSheetIfNeeded()
        } catch is CancellationError {
        } catch {
            if automation == nil, runs.isEmpty {
                loadError = error.localizedDescription
            }
        }
    }

    @MainActor
    func resolveTargetAutomationID(client: GatewayClient) async -> String? {
        if let existing = initialAutomationID?.trimmingCharacters(in: .whitespacesAndNewlines), !existing.isEmpty {
            resolvedAutomationID = existing
            return existing
        }
        guard let runID = initialRunID?.trimmingCharacters(in: .whitespacesAndNewlines), !runID.isEmpty else {
            loadError = AppLocalization.string("无法读取定时任务", locale: locale)
            return nil
        }
        do {
            let run = try await client.fetchAutomationRun(id: runID)
            try Task.checkCancellation()
            resolvedAutomationID = run.automationId
            initialRunRecord = run
            runs = [run]
            return run.automationId
        } catch is CancellationError {
            return nil
        } catch {
            loadError = error.localizedDescription
            return nil
        }
    }

    enum ConfigurationChatLoadResult {
        case ready(ConversationSelection)
        case readOnly
        case failed(String)
    }

    func fetchConfigurationChat(client: GatewayClient, automationID: String) async -> ConfigurationChatLoadResult {
        do {
            let selection = try await client.openAutomationConversation(
                automationId: automationID,
                runId: initialRunID
            )
            try Task.checkCancellation()
            return .ready(selection)
        } catch GatewayClientError.http(statusCode: 403, _) {
            return .readOnly
        } catch GatewayClientError.http(statusCode: 404, _) where initialRunID != nil {
            do {
                let selection = try await client.openAutomationConversation(automationId: automationID)
                try Task.checkCancellation()
                return .ready(selection)
            } catch GatewayClientError.http(statusCode: 403, _) {
                return .readOnly
            } catch is CancellationError {
                return .failed("")
            } catch {
                return .failed(error.localizedDescription)
            }
        } catch is CancellationError {
            return .failed("")
        } catch {
            return .failed(error.localizedDescription)
        }
    }

    func mergedWithInitialRun(_ loadedRuns: [AutomationRunRecord]) -> [AutomationRunRecord] {
        guard let initialRun = initialRunRecord,
              !loadedRuns.contains(where: { $0.id == initialRun.id })
        else {
            return loadedRuns
        }
        return loadedRuns + [initialRun]
    }

    func applyAgentName(from agents: [AgentSummary], for fetchedAutomation: AutomationRecord) {
        if let agentID = fetchedAutomation.action.agentId,
           let matched = agents.first(where: { $0.id == agentID })
        {
            agentDisplayName = matched.localizedName(locale)
        }
    }

    func autoOpenControlSheetIfNeeded() {
        if openControlSheetOnAppear, !didAutoOpenSheet {
            didAutoOpenSheet = true
            controlSheetOpen = true
        }
    }

    @MainActor
    func reloadAutomationAndRuns() async {
        guard let automationID = resolvedAutomationID else { return }
        let wasActive = hasActiveRun
        let client = GatewayClient(configuration: configuration)
        async let fetchedAutomationTask = try? client.fetchAutomation(id: automationID)
        async let fetchedRunsTask = try? client.fetchAutomationRuns(id: automationID)
        let fetchedAutomation = await fetchedAutomationTask
        let fetchedRuns = await fetchedRunsTask
        guard !Task.isCancelled else { return }
        if let fetchedAutomation {
            automation = fetchedAutomation
        }
        if let fetchedRuns {
            runs = mergedWithInitialRun(fetchedRuns)
        }
        AutomationConversationCache.shared.update(configuration: configuration, automationID: automationID) { snap in
            if let fetchedAutomation {
                snap.automation = fetchedAutomation
            }
            if fetchedRuns != nil {
                snap.runs = runs
                snap.runsLoaded = true
            }
        }
        if wasActive, !hasActiveRun {
            onChanged()
        }
    }

    @MainActor
    func handleAssistantFinishedReplying() async {
        if let conversationID = conversation?.id,
           let config = try? await GatewayClient(configuration: configuration)
               .fetchAutomationConfiguration(conversationID: conversationID)
        {
            guard !Task.isCancelled else { return }
            if config.deleted {
                finishDeletionNavigation()
                return
            }
            if let updated = config.automation {
                automation = updated
            }
        }
        await reloadAutomationAndRuns()
        onChanged()
    }

    @MainActor
    func finishDeletionNavigation() {
        onChanged()
        if controlSheetOpen {
            pendingDismissAfterDelete = true
            controlSheetOpen = false
        } else {
            dismissView()
        }
    }

    @MainActor
    func triggerRunNow() async {
        guard let automationID = resolvedAutomationID, !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            _ = try await GatewayClient(configuration: configuration).runAutomation(id: automationID)
            await reloadAutomationAndRuns()
            onChanged()
        } catch {
            actionError = error.localizedDescription
        }
    }

    @MainActor
    func toggleEnabled() async {
        guard let current = automation, !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            automation = try await GatewayClient(configuration: configuration)
                .setAutomation(current, enabled: !current.enabled)
            await reloadAutomationAndRuns()
            onChanged()
        } catch {
            actionError = error.localizedDescription
        }
    }

    @MainActor
    func deleteAutomation() async {
        guard let current = automation, !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await GatewayClient(configuration: configuration).deleteAutomation(current)
            AutomationConversationCache.shared.remove(configuration: configuration, automationID: current.id)
            finishDeletionNavigation()
        } catch {
            actionError = error.localizedDescription
        }
    }

    @MainActor
    func cancelRun(_ run: AutomationRunRecord) async {
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await GatewayClient(configuration: configuration).cancelAutomationRun(id: run.id)
            await reloadAutomationAndRuns()
            onChanged()
        } catch {
            actionError = error.localizedDescription
        }
    }

    @MainActor
    func rerun(_ run: AutomationRunRecord) async {
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            _ = try await GatewayClient(configuration: configuration).rerunAutomation(id: run.id)
            await reloadAutomationAndRuns()
            onChanged()
        } catch {
            actionError = error.localizedDescription
        }
    }
}
