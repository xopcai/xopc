import SwiftUI

@MainActor
final class AutomationConversationCache {
    struct Snapshot {
        var automation: AutomationRecord?
        var runs: [AutomationRunRecord] = []
        var runsLoaded = false
        var conversation: ConversationSelection?
        var isReadOnlySystemTask = false
        var agentDisplayName: String?
    }

    static let shared = AutomationConversationCache()

    private let maxEntries = 24
    private var entries: [String: Snapshot] = [:]
    private var order: [String] = []

    private func cacheKey(configuration: GatewayConfiguration, automationID: String) -> String {
        "\(ComposerDraftStore.accountScope(configuration))|\(configuration.baseURL.absoluteString)|\(automationID)"
    }

    func snapshot(configuration: GatewayConfiguration, automationID: String) -> Snapshot? {
        entries[cacheKey(configuration: configuration, automationID: automationID)]
    }

    func seedAutomation(configuration: GatewayConfiguration, automationID: String) -> AutomationRecord? {
        if let cached = snapshot(configuration: configuration, automationID: automationID)?.automation {
            return cached
        }
        let scope = ComposerDraftStore.accountScope(configuration)
        let cachedList: [AutomationRecord]? = MobileListCache.shared.read(.automations, scope: scope)
        return cachedList?.first(where: { $0.id == automationID })
    }

    func update(
        configuration: GatewayConfiguration,
        automationID: String,
        _ mutate: (inout Snapshot) -> Void
    ) {
        let key = cacheKey(configuration: configuration, automationID: automationID)
        var snapshot = entries[key] ?? Snapshot()
        mutate(&snapshot)
        entries[key] = snapshot
        order.removeAll { $0 == key }
        order.append(key)
        while order.count > maxEntries {
            let evicted = order.removeFirst()
            entries.removeValue(forKey: evicted)
        }
    }

    func remove(configuration: GatewayConfiguration, automationID: String) {
        let key = cacheKey(configuration: configuration, automationID: automationID)
        entries.removeValue(forKey: key)
        order.removeAll { $0 == key }
    }

    var hasEntries: Bool {
        !entries.isEmpty
    }

    func clear() {
        entries.removeAll()
        order.removeAll()
    }
}

struct AutomationConversationView: View {
    @Environment(\.mobileTheme) var mobileTheme
    @Environment(\.locale) var locale
    @Environment(\.dismiss) var dismiss
    @Environment(RealtimeVoiceCall.self) var voiceCall

    let configuration: GatewayConfiguration
    let initialAutomationID: String?
    let initialRunID: String?
    let openControlSheetOnAppear: Bool
    let onDismiss: (() -> Void)?
    let onChanged: () -> Void

    @State var resolvedAutomationID: String?
    @State var initialRunRecord: AutomationRunRecord?
    @State var automation: AutomationRecord?
    @State var runs: [AutomationRunRecord] = []
    @State var conversation: ConversationSelection?
    @State var agentDisplayName: String?
    @State var isReadOnlySystemTask = false
    @State var isLoading = true
    @State var isWorking = false
    @State var loadError: String?
    @State var actionError: String?
    @State var controlSheetOpen = false
    @State var didAutoOpenSheet = false
    @State var pendingDismissAfterDelete = false
    @State var selectedDiagnosticRunID: String?
    @State var confirmingCancelRun: AutomationRunRecord?
    @State var externalSendRequest: ExternalChatSendRequest?
    @State var wasAssistantRunning = false
    @State var readAloudOwner = UUID()

    init(
        configuration: GatewayConfiguration,
        automationID: String,
        initialRunID: String? = nil,
        openControlSheet: Bool = false,
        onDismiss: (() -> Void)? = nil,
        onChanged: @escaping () -> Void = {}
    ) {
        self.configuration = configuration
        initialAutomationID = automationID
        self.initialRunID = initialRunID
        openControlSheetOnAppear = openControlSheet
        self.onDismiss = onDismiss
        self.onChanged = onChanged
        let cached = AutomationConversationCache.shared.snapshot(configuration: configuration, automationID: automationID)
        let seededAutomation = cached?.automation
            ?? AutomationConversationCache.shared.seedAutomation(configuration: configuration, automationID: automationID)
        let warmReady = cached?.runsLoaded == true && (cached?.conversation != nil || cached?.isReadOnlySystemTask == true)
        _resolvedAutomationID = State(initialValue: automationID)
        _automation = State(initialValue: seededAutomation)
        _runs = State(initialValue: cached?.runsLoaded == true ? (cached?.runs ?? []) : [])
        _conversation = State(initialValue: cached?.conversation)
        _agentDisplayName = State(initialValue: cached?.agentDisplayName)
        _isReadOnlySystemTask = State(initialValue: cached?.isReadOnlySystemTask ?? false)
        _isLoading = State(initialValue: !warmReady)
    }

    init(
        configuration: GatewayConfiguration,
        runID: String,
        onDismiss: (() -> Void)? = nil,
        onChanged: @escaping () -> Void = {}
    ) {
        self.configuration = configuration
        initialAutomationID = nil
        initialRunID = runID
        openControlSheetOnAppear = false
        self.onDismiss = onDismiss
        self.onChanged = onChanged
        _resolvedAutomationID = State(initialValue: nil)
    }

    var hasActiveRun: Bool {
        runs.contains(where: \.isActive) || automation?.isRunningNow == true
    }

    private var taskKey: String {
        "\(initialAutomationID ?? "")|\(initialRunID ?? "")|\(configuration.baseURL.absoluteString)"
    }

    private var pollingKey: String {
        guard hasActiveRun, let id = resolvedAutomationID else { return "" }
        return id
    }

    var body: some View {
        ZStack(alignment: .top) {
            mainBody
            floatingTopBar
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .navigationBarBackButtonHidden(true)
        .toolbar(.hidden, for: .navigationBar)
        .mobileInteractivePopEnabled()
        .task(id: taskKey) {
            await initialLoad()
        }
        .task(id: pollingKey) {
            guard !pollingKey.isEmpty else { return }
            while !Task.isCancelled, hasActiveRun {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                guard !Task.isCancelled else { return }
                await reloadAutomationAndRuns()
            }
        }
        .sheet(isPresented: $controlSheetOpen, onDismiss: {
            selectedDiagnosticRunID = nil
            if pendingDismissAfterDelete {
                pendingDismissAfterDelete = false
                dismissView()
            }
        }) {
            if let automation {
                AutomationControlSheet(
                    configuration: configuration,
                    automation: automation,
                    runs: runs,
                    agentDisplayName: agentDisplayName,
                    initialDiagnosticRunID: selectedDiagnosticRunID,
                    isWorking: isWorking,
                    actionError: $actionError,
                    onRunNow: { Task { await triggerRunNow() } },
                    onToggleEnabled: { Task { await toggleEnabled() } },
                    onDelete: { Task { await deleteAutomation() } },
                    onCancelRun: { run in Task { await cancelRun(run) } },
                    onRerunRun: { run in Task { await rerun(run) } },
                    onAutomationEdited: { updated in
                        if let updated {
                            self.automation = updated
                        }
                        Task {
                            await reloadAutomationAndRuns()
                            onChanged()
                        }
                    }
                )
                .mobileSheetPreset(.medium)
            }
        }
        .confirmationDialog(
            "取消此次运行？",
            isPresented: Binding(get: { confirmingCancelRun != nil }, set: {
                if !$0 {
                    confirmingCancelRun = nil
                }
            }),
            titleVisibility: .visible
        ) {
            if let run = confirmingCancelRun {
                Button("确认取消运行", role: .destructive) {
                    confirmingCancelRun = nil
                    Task { await cancelRun(run) }
                }
            }
            Button("保留运行", role: .cancel) { confirmingCancelRun = nil }
        } message: {
            Text("正在运行的操作会被停止。")
        }
        .alert("操作未完成", isPresented: Binding(get: { !controlSheetOpen && actionError != nil }, set: {
            if !$0 {
                actionError = nil
            }
        })) {
            Button("好", role: .cancel) { actionError = nil }
        } message: {
            Text(actionError ?? "未知错误")
        }
    }

    @ViewBuilder
    private var mainBody: some View {
        if let loadError, automation == nil, runs.isEmpty {
            MobileErrorView(
                message: loadError,
                retryLabel: AppLocalization.string("重试", locale: locale),
                onRetry: { Task { await initialLoad() } }
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if isLoading, (conversation == nil && !isReadOnlySystemTask) || (automation == nil && runs.isEmpty) {
            ChatTimelineSkeletonView(topClearance: 60)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if isReadOnlySystemTask, runs.isEmpty {
            VStack(spacing: 12) {
                MobileEmptyState(
                    message: AppLocalization.string("暂无运行记录", locale: locale),
                    systemImage: "clock"
                )
                if automation?.canRunFromMobile == true {
                    MobileButton(
                        title: AppLocalization.string("立即运行", locale: locale),
                        variant: .tonal,
                        size: .small,
                        disabled: isWorking,
                        action: { Task { await triggerRunNow() } }
                    )
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if !isLoading, !isReadOnlySystemTask, conversation == nil, runs.isEmpty {
            MobileErrorView(
                message: actionError ?? AppLocalization.string("无法打开定时任务对话", locale: locale),
                retryLabel: AppLocalization.string("重试", locale: locale),
                onRetry: { Task { await initialLoad() } }
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            assistantTimelineView
        }
    }

    private var assistantTimelineView: some View {
        AssistantView(
            configuration: configuration,
            isActive: true,
            realtimeVoiceCall: voiceCall,
            conversation: conversation,
            assistantRecord: nil,
            onStartConversation: { _ in },
            onStartScopedConversation: { _, _, _ in },
            onConversationUpdated: { conversation = $0 },
            onOpenSettings: { openControlSheet() },
            onInputFocusChanged: { _ in },
            showsFloatingHeader: false,
            onRunningStateChanged: { isRunning in
                if wasAssistantRunning, !isRunning {
                    Task { await handleAssistantFinishedReplying() }
                }
                wasAssistantRunning = isRunning
            },
            automationSetup: true,
            automationRuns: runs,
            automationName: automation?.name,
            focusedAutomationRunID: initialRunID,
            onTapAutomationHeader: { openControlSheet() },
            onOpenRunDiagnostics: { run in openDiagnostics(for: run) },
            onCancelAutomationRun: { run in confirmingCancelRun = run },
            onRerunAutomationRun: { run in Task { await rerun(run) } },
            onFixAutomationRun: isReadOnlySystemTask ? nil : { run in
                Task { await sendRepairPrompt(for: run) }
            },
            composerHidden: isReadOnlySystemTask,
            extraTopClearance: 60,
            externalSendRequest: externalSendRequest,
            onConsumeExternalSend: { id in
                if externalSendRequest?.id == id {
                    externalSendRequest = nil
                }
            },
            externalReadAloudOwner: readAloudOwner
        ) { $0 }
            .id(taskKey)
    }
}
