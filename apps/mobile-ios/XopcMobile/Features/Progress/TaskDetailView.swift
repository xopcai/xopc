import SwiftUI

struct TaskConversationView: View {
    @Environment(\.mobileTheme) var mobileTheme
    let configuration: GatewayConfiguration
    let taskID: String
    var returnLabel: LocalizedStringKey?
    var opensDetails = false
    var onOpenTaskChat: ((String) -> Void)?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(RealtimeVoiceCall.self) private var voiceCall
    @State var detail: TaskDetailEnvelope?
    @State private var conversation: ConversationSelection?
    @State private var nestedTaskID: String?
    @State var error: String?
    @State var showingDetails = false
    @State var showingConversation = false
    @State var confirmsCancelInChat = false
    @State var confirmsCancelInDetails = false
    @State private var optionsRevision = 0
    @State private var searchRevision = 0
    @State private var readAloudOwner = UUID()
    @State var editingTask: TaskRecord?
    @State private var projectName: String?
    @State var actionBusy = false
    @State var taskComposerFocused = false
    @State var runningDotPulse = false
    @Environment(\.locale) var locale
    @Environment(\.accessibilityReduceMotion) var reduceMotion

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
                TaskDetailOverview(configuration: configuration, detail: detail, projectName: projectName)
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
        .confirmationDialog("取消任务？", isPresented: $confirmsCancelInDetails, titleVisibility: .visible) {
            if let task = detail?.task {
                Button("取消任务", role: .destructive) { Task { await runCancel(task) } }
            }
            Button("保留任务", role: .cancel) {}
        } message: {
            Text("结束此任务，不标记为完成。之后可以重新打开。")
        }
    }

    var taskStatusLower: String {
        detail?.displayStatus.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    }

    var taskNeedsAttention: Bool {
        ["waiting_user", "failed"].contains(taskStatusLower)
    }

    private var taskIsActive: Bool {
        ["queued", "running"].contains(taskStatusLower)
    }

    var isChineseLocale: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    var localizedTaskStatus: String? {
        ChatHeaderPresentation.localizedTaskStatus(
            detail?.displayStatus,
            isZh: isChineseLocale
        )
    }

    private var statusAccentColor: Color {
        switch taskStatusLower {
        case "failed": mobileTheme.danger
        case "waiting_user": mobileTheme.onAttention
        case "completed": mobileTheme.success
        case "running", "queued": mobileTheme.action
        default: mobileTheme.secondary
        }
    }

    var hasActionableTray: Bool {
        detail != nil && ["running", "queued", "waiting_user", "failed", "completed"].contains(taskStatusLower)
    }

    var trimmedPresentationReason: String? {
        let trimmed = detail?.presentation?.reason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }

    private var conversationBody: some View {
        VStack(spacing: 0) {
            taskHeader
            if let conversation {
                AssistantView(
                    configuration: configuration, isActive: true, realtimeVoiceCall: voiceCall,
                    conversation: conversation, assistantRecord: nil,
                    onStartConversation: { _ in }, onStartScopedConversation: { _, _, _ in },
                    onConversationUpdated: { self.conversation = $0 },
                    onOpenSettings: { optionsRevision += 1 },
                    onInputFocusChanged: { taskComposerFocused = $0 },
                    showsFloatingHeader: false, sessionActionsRequest: optionsRevision, messageSearchRequest: searchRevision,
                    externalReadAloudOwner: readAloudOwner
                ) { composer in
                    taskComposerDock(composer)
                }
            } else if let error {
                ContentUnavailableView {
                    Label("无法读取任务", systemImage: "exclamationmark.triangle")
                } description: { Text(error) } actions: {
                    Button("重试") { Task { await load() } }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                VStack(spacing: 20) {
                    ForEach(0 ..< 4) { _ in
                        RoundedRectangle(cornerRadius: 8).fill(.quaternary).frame(height: 64)
                    }
                    Spacer()
                }.padding(.horizontal, 20).padding(.top, 24).redacted(reason: .placeholder)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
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
                guard editingTask == nil else { continue }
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
        .confirmationDialog("取消任务？", isPresented: $confirmsCancelInChat, titleVisibility: .visible) {
            if let task = detail?.task {
                Button("取消任务", role: .destructive) { Task { await runCancel(task) } }
            }
            Button("保留任务", role: .cancel) {}
        } message: {
            Text("结束此任务，不标记为完成。之后可以重新打开。")
        }
        .alert("操作失败", isPresented: Binding(get: { conversation != nil && error != nil }, set: {
            if !$0 {
                error = nil
            }
        })) { Button("好", role: .cancel) { error = nil } } message: { Text(error ?? "") }
    }
}

extension TaskConversationView {
    private var taskHeader: some View {
        let trimmedProject = projectName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let projectLabel = (trimmedProject?.isEmpty == false) ? trimmedProject : nil
        return VStack(spacing: 0) {
            HStack(spacing: 6) {
                if let returnLabel {
                    Button { dismiss() } label: {
                        Image(systemName: "chevron.backward").font(.title3).frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(MobilePressStyle(radius: 22, restingBackground: .clear))
                    .accessibilityLabel(Text(returnLabel)).accessibilityIdentifier("task-chat-close")
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(detail?.task.title ?? AppLocalization.resolve("任务对话"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    if localizedTaskStatus != nil || projectLabel != nil {
                        HStack(spacing: 5) {
                            if let status = localizedTaskStatus {
                                Circle()
                                    .fill(statusAccentColor)
                                    .frame(width: 6, height: 6)
                                    .accessibilityHidden(true)
                                Text(verbatim: status)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(statusAccentColor)
                                    .lineLimit(1)
                            }
                            if let projectLabel {
                                if localizedTaskStatus != nil {
                                    Text(verbatim: "·")
                                        .font(.caption)
                                        .foregroundStyle(mobileTheme.secondary)
                                        .accessibilityHidden(true)
                                }
                                Text(verbatim: projectLabel)
                                    .font(.caption)
                                    .foregroundStyle(mobileTheme.secondary)
                                    .lineLimit(1)
                            }
                        }
                    }
                }
                .padding(.horizontal, 6)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)

                ChatContinuousReadButton(readAloud: ChatReadAloud.shared, owner: readAloudOwner)

                Button { showingDetails = true } label: {
                    Image(systemName: "info.circle").font(.title3).frame(width: 44, height: 44)
                        .contentShape(Circle())
                }
                .buttonStyle(MobilePressStyle(radius: 22, restingBackground: .clear))
                .accessibilityLabel("任务详情")
                .accessibilityIdentifier("task-chat-details-tip")

                Menu {
                    Button("搜索消息") { searchRevision += 1 }
                    Button("会话选项") { optionsRevision += 1 }
                    if let detail {
                        if canComplete(detail) {
                            Divider()
                            Button("标记完成") {
                                Task { await runCommand(detail.task, command: "complete") }
                            }
                            .accessibilityIdentifier("task-menu-complete")
                        }
                        if canCancel(detail) {
                            if !canComplete(detail) {
                                Divider()
                            }
                            Button("取消任务", role: .destructive) {
                                confirmsCancelInChat = true
                            }
                            .accessibilityIdentifier("task-menu-cancel")
                        } else if canReopen(detail) {
                            Divider()
                            Button("重新打开") {
                                Task { await runCommand(detail.task, command: "reopen") }
                            }
                            .accessibilityIdentifier("task-menu-reopen")
                        }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44)
                        .contentShape(Circle())
                }
                .accessibilityLabel("更多").accessibilityIdentifier("task-chat-menu")
            }
            .buttonStyle(.plain)
            .foregroundStyle(mobileTheme.foreground)
            .padding(.horizontal, 12)
            .padding(.top, 4)
            .padding(.bottom, 8)
            Rectangle()
                .fill(mobileTheme.border)
                .frame(height: 0.5)
                .accessibilityHidden(true)
        }
        .background(mobileTheme.canvas.ignoresSafeArea(edges: .top))
    }

    @MainActor func runCommand(_ task: TaskRecord, command: String, agentID: String? = nil,
                               waitID: String? = nil) async
    {
        guard !actionBusy else { return }
        actionBusy = true
        defer { actionBusy = false }
        do {
            try await GatewayClient(configuration: configuration).commandTask(
                task, command: command, agentID: agentID, waitID: waitID
            )
            await refresh()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor func runResume(_ task: TaskRecord) async {
        guard !actionBusy else { return }
        actionBusy = true
        defer { actionBusy = false }
        do {
            try await GatewayClient(configuration: configuration).resumeTask(id: task.id)
            await refresh()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor func runCancel(_ task: TaskRecord) async {
        guard !actionBusy else { return }
        actionBusy = true
        defer { actionBusy = false }
        do {
            try await GatewayClient(configuration: configuration).cancelTask(id: task.id)
            await refresh()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor func runResolveWait(_ task: TaskRecord, waitID: String, decision: String? = nil, note: String? = nil) async {
        guard !actionBusy else { return }
        actionBusy = true
        defer { actionBusy = false }
        do {
            try await GatewayClient(configuration: configuration).resolveTaskWait(
                taskID: task.id, waitID: waitID, decision: decision, note: note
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
