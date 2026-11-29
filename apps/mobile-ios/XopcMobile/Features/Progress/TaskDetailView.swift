import SwiftUI

struct TaskConversationView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let taskID: String
    var returnLabel: LocalizedStringKey?
    var opensDetails = false
    var onOpenTaskChat: ((String) -> Void)?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var detail: TaskDetailEnvelope?
    @State private var conversation: ConversationSelection?
    @State private var nestedTaskID: String?
    @State private var voiceCall = RealtimeVoiceCall()
    @State private var error: String?
    @State private var showingDetails = false
    @State private var showingConversation = false
    @State private var showingStatus = false
    @State private var optionsRevision = 0
    @State private var searchRevision = 0
    @State private var editingTask: TaskRecord?
    @State private var projectName: String?
    @State private var actionBusy = false

    var body: some View {
        if opensDetails {
            taskDetailsPage
        } else {
            conversationBody
        }
    }

    private var taskDetailsPage: some View {
        detailsContent
            .mobilePageTitle(Text("任务详情"))
            .task(id: taskID) { await refresh() }
            .navigationDestination(isPresented: $showingConversation) {
                TaskConversationView(configuration: configuration, taskID: taskID, opensDetails: false)
            }
    }

    private var detailsContent: some View {
        VStack(spacing: 0) {
            if let detail {
                TaskDetailOverview(configuration: configuration, detail: detail, projectName: projectName) { self.detail = $0 }
                Divider()
                taskActions(detail)
            } else if let error {
                ContentUnavailableView {
                    Label("无法读取任务", systemImage: "exclamationmark.triangle")
                } description: { Text(error) } actions: {
                    Button("重试") { Task { await refresh() } }
                }
            } else {
                ProgressListSkeleton()
            }
        }
        .sheet(item: $editingTask, onDismiss: { Task { await refresh() } }) { task in
            TaskEditorView(configuration: configuration, task: task)
                .mobileSheetPreset(.large)
        }
        .sheet(isPresented: $showingStatus, onDismiss: { Task { await refresh() } }) {
            if let detail {
                TaskStatusView(configuration: configuration, detail: detail)
                    .mobileSheetPreset(.medium)
            }
        }
    }

    private var conversationBody: some View {
        ZStack(alignment: .top) {
            if let conversation {
                AssistantView(
                    configuration: configuration, isActive: true, realtimeVoiceCall: voiceCall,
                    conversation: conversation, personalAgent: nil,
                    onStartConversation: { _ in }, onStartScopedConversation: { _, _, _ in },
                    onConversationUpdated: { self.conversation = $0 },
                    onOpenSettings: { optionsRevision += 1 }, onInputFocusChanged: { _ in },
                    showsFloatingHeader: false, sessionActionsRequest: optionsRevision, messageSearchRequest: searchRevision
                ) { composer in
                    VStack(spacing: 0) {
                        Button { showingDetails = true } label: {
                            Label("任务详情", systemImage: "info.circle")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(mobileTheme.secondary)
                                .padding(.horizontal, 10).frame(height: 28)
                                .background(mobileTheme.card, in: Capsule())
                                .frame(minHeight: 44).contentShape(.rect)
                        }.buttonStyle(.plain).accessibilityIdentifier("task-chat-details-tip")
                            .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 20)
                        composer
                    }
                }
            } else if let error {
                ContentUnavailableView {
                    Label("无法读取任务", systemImage: "exclamationmark.triangle")
                } description: { Text(error) } actions: {
                    Button("重试") { Task { await load() } }
                }
            } else {
                VStack(spacing: 20) {
                    ForEach(0 ..< 4) { _ in
                        RoundedRectangle(cornerRadius: 8).fill(.quaternary).frame(height: 64)
                    }
                    Spacer()
                }.padding(.horizontal, 20).padding(.top, 88).redacted(reason: .placeholder)
            }
            taskHeader
        }
        .environment(\.openURL, OpenURLAction { url in
            if case let .route("tasks", id) = ChatMessageLink.resolve(url.absoluteString) {
                if id != taskID {
                    if let onOpenTaskChat {
                        onOpenTaskChat(id)
                    } else {
                        nestedTaskID = id
                    }
                }
            } else {
                openURL(url)
            }
            return .handled
        })
        .navigationDestination(item: $nestedTaskID) { id in
            TaskConversationView(configuration: configuration, taskID: id)
        }
        .navigationTitle(Text("任务对话"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Color.clear.frame(width: 1, height: 1).accessibilityHidden(true)
            }
            .mobileTransparentToolbarItem()
        }
        .mobileTransparentHeaderScrollEdge()
        .toolbar(returnLabel == nil ? .visible : .hidden, for: .navigationBar)
        .task(id: taskID) { await load() }
        .task(id: conversation?.id) {
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(8)) } catch { return }
                guard editingTask == nil, !showingStatus else { continue }
                await refresh()
            }
        }
        .sheet(isPresented: $showingDetails) {
            NavigationStack {
                detailsContent
                    .navigationTitle("任务详情")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("关闭") { showingDetails = false }.accessibilityIdentifier("task-chat-details-close")
                        }
                    }
            }
            .mobileSheetPreset(.large)
        }
        .fullScreenCover(isPresented: Binding(get: { voiceCall.phase != .idle && voiceCall.expanded }, set: {
            if !$0 {
                voiceCall.minimize()
            }
        })) { RealtimeVoiceCallView(call: voiceCall) }
        .alert("操作失败", isPresented: Binding(get: { conversation != nil && error != nil }, set: {
            if !$0 {
                error = nil
            }
        })) { Button("好", role: .cancel) { error = nil } } message: { Text(error ?? "") }
    }

    private var taskHeader: some View {
        HStack(spacing: 8) {
            if let returnLabel {
                Button { dismiss() } label: {
                    Image(systemName: "chevron.backward").frame(width: 44, height: 44)
                        .background(mobileTheme.card, in: Circle())
                        .contentShape(Circle())
                }
                .accessibilityLabel(Text(returnLabel)).accessibilityIdentifier("task-chat-close")
            }
            Text(detail?.task.title ?? AppLocalization.resolve("任务对话"))
                .font(.subheadline.weight(.medium)).lineLimit(1)
                .padding(.horizontal, 14)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .background(mobileTheme.card, in: Capsule())
            Menu {
                Button("搜索消息") { searchRevision += 1 }
                Button("会话选项") { optionsRevision += 1 }
            } label: {
                Image(systemName: "ellipsis.circle").frame(width: 44, height: 44)
                    .background(mobileTheme.card, in: Circle())
                    .contentShape(Circle())
            }
            .accessibilityLabel("更多").accessibilityIdentifier("task-chat-menu")
        }.buttonStyle(.plain).foregroundStyle(mobileTheme.foreground).padding(.horizontal, 12).padding(.vertical, 8)
    }
}

extension TaskConversationView {
    private func taskActions(_ detail: TaskDetailEnvelope) -> some View {
        let allowed = detail.allowedCommands ?? []
        let primary = contextualPrimaryAction(detail, allowed: allowed)
        return VStack(spacing: 8) {
            if let primary {
                Button {
                    primary.action()
                } label: {
                    Text(primary.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.onAction)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .disabled(actionBusy)
                .accessibilityIdentifier(primary.accessibilityID)
            }
            HStack(spacing: 8) {
                if opensDetails, primary?.accessibilityID != "task-detail-open-chat" {
                    Button {
                        openTaskChat()
                    } label: {
                        Text("任务对话").frame(maxWidth: .infinity, minHeight: 40)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("task-detail-open-chat")
                }
                Button { editingTask = detail.task } label: {
                    Text("编辑任务").frame(maxWidth: .infinity, minHeight: 40)
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("task-chat-edit")
                Button { showingStatus = true } label: {
                    Text("调整状态").frame(maxWidth: .infinity, minHeight: 40)
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("task-chat-status")
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 10)
    }

    private func openTaskChat() {
        if let onOpenTaskChat {
            onOpenTaskChat(taskID)
        } else {
            showingConversation = true
        }
    }

    private struct PrimaryTaskAction {
        let title: LocalizedStringKey
        let accessibilityID: String
        let action: () -> Void
    }

    private func contextualPrimaryAction(_ detail: TaskDetailEnvelope, allowed: [String]) -> PrimaryTaskAction? {
        if let resultID = detail.signoffResultID {
            return PrimaryTaskAction(title: "确认验收", accessibilityID: "task-signoff") {
                Task { await runCommand(detail.task, command: "signoff", resultID: resultID) }
            }
        }
        if let pausedWaitID = detail.pausedWaitID, allowed.contains("resolve_wait") {
            return PrimaryTaskAction(title: "继续执行", accessibilityID: "task-primary-resume") {
                Task { await runCommand(detail.task, command: "resolve_wait", waitID: pausedWaitID) }
            }
        }
        let displayStatus = detail.displayStatus
        if opensDetails, ["running", "verifying", "queued", "allocating"].contains(displayStatus) {
            return PrimaryTaskAction(title: "查看执行对话", accessibilityID: "task-detail-open-chat") {
                openTaskChat()
            }
        }
        if detail.task.phase == "closed", allowed.contains("reopen") {
            return PrimaryTaskAction(title: "重新打开", accessibilityID: "task-primary-reopen") {
                Task { await runCommand(detail.task, command: "reopen", phase: "ready") }
            }
        }
        if allowed.contains("start"), let agentID = detail.conversation?.currentExecutorAgentId ?? detail.task.delegateAgentId, !agentID.isEmpty,
           detail.task.phase != "review"
        {
            return PrimaryTaskAction(title: "开始执行", accessibilityID: "task-primary-start") {
                Task { await runCommand(detail.task, command: "start", agentID: agentID) }
            }
        }
        return nil
    }

    @MainActor private func runCommand(_ task: TaskRecord, command: String, phase: String? = nil,
                                       agentID: String? = nil, resultID: String? = nil, waitID: String? = nil) async
    {
        guard !actionBusy else { return }
        actionBusy = true
        defer { actionBusy = false }
        do {
            try await GatewayClient(configuration: configuration).commandTask(
                task, command: command, phase: phase, agentID: agentID, resultID: resultID, waitID: waitID
            )
            await refresh()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor private func refresh() async {
        do {
            let fetched = try await GatewayClient(configuration: configuration).fetchTask(id: taskID)
            detail = fetched
            await loadProjectNameIfNeeded(fetched.task.projectId)
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }

    @MainActor private func load() async {
        do {
            let client = GatewayClient(configuration: configuration)
            let detail = try await client.fetchTask(id: taskID)
            self.detail = detail
            await loadProjectNameIfNeeded(detail.task.projectId)
            let id = try await client.ensureTaskConversation(taskID: taskID)
            try Task.checkCancellation()
            conversation = .existing(id: id, title: detail.task.title, agentId: detail.task.delegateAgentId ?? "main", taskID: taskID)
            error = nil
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }

    @MainActor private func loadProjectNameIfNeeded(_ projectID: String?) async {
        guard let projectID, !projectID.isEmpty, projectName == nil else { return }
        if let projects = try? await GatewayClient(configuration: configuration).fetchProjects().items,
           let matched = projects.first(where: { $0.id == projectID })
        {
            projectName = matched.name
        }
    }
}
