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
    @Environment(RealtimeVoiceCall.self) private var voiceCall
    @State private var detail: TaskDetailEnvelope?
    @State private var conversation: ConversationSelection?
    @State private var nestedTaskID: String?
    @State private var error: String?
    @State private var showingDetails = false
    @State private var showingConversation = false
    @State private var showingStatus = false
    @State private var optionsRevision = 0
    @State private var searchRevision = 0
    @State private var readAloudOwner = UUID()
    @State private var editingTask: TaskRecord?
    @State private var projectName: String?
    @State private var actionBusy = false
    @State private var taskComposerFocused = false
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
        .sheet(isPresented: $showingStatus, onDismiss: { Task { await refresh() } }) {
            if let detail {
                TaskStatusView(configuration: configuration, detail: detail)
                    .mobileSheetPreset(.medium)
            }
        }
    }

    private var taskStatusLower: String {
        detail?.displayStatus.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    }

    private var taskNeedsAttention: Bool {
        ["waiting_user", "failed"].contains(taskStatusLower)
    }

    private var taskIsActive: Bool {
        ["queued", "running"].contains(taskStatusLower)
    }

    private var localizedTaskStatus: String? {
        ChatHeaderPresentation.localizedTaskStatus(
            detail?.displayStatus,
            isZh: locale.language.languageCode?.identifier == "zh"
        )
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
        .alert("操作失败", isPresented: Binding(get: { conversation != nil && error != nil }, set: {
            if !$0 {
                error = nil
            }
        })) { Button("好", role: .cancel) { error = nil } } message: { Text(error ?? "") }
    }
}

extension TaskConversationView {
    private func taskComposerDock(_ composer: AssistantComposer) -> some View {
        let showCollar = !taskComposerFocused || taskNeedsAttention
        return ChatComposerContextDock(showsCollar: showCollar) {
            taskDetailsChip
            if let projectName, !projectName.isEmpty {
                HStack(spacing: 5) {
                    Image(systemName: "folder")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                        .accessibilityHidden(true)
                    Text(verbatim: projectName)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                }
                .padding(.horizontal, 10).padding(.vertical, 6).frame(minHeight: 32)
                .background(mobileTheme.panel, in: Capsule())
            }
        } composer: {
            composer
        }
        .animation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion), value: showCollar)
    }

    private var taskDetailsChip: some View {
        let tint: Color = taskNeedsAttention ? mobileTheme.onAttention
            : taskIsActive ? mobileTheme.actionFg : mobileTheme.secondary
        let labelColor: Color = taskNeedsAttention ? mobileTheme.onAttention
            : taskIsActive ? mobileTheme.actionFg : mobileTheme.foreground
        let background: Color = taskNeedsAttention ? mobileTheme.attention
            : taskIsActive ? mobileTheme.accentSoft : mobileTheme.panel
        return Button { showingDetails = true } label: {
            HStack(spacing: 6) {
                if taskNeedsAttention || taskIsActive {
                    Circle()
                        .fill(taskNeedsAttention ? mobileTheme.onAttention : mobileTheme.action)
                        .frame(width: 6, height: 6)
                        .accessibilityHidden(true)
                } else {
                    Image(systemName: "info.circle")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                        .accessibilityHidden(true)
                }
                Text(localizedTaskStatus.map { "任务详情 · \($0)" } ?? "任务详情")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(labelColor)
                    .lineLimit(1)
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(tint)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 10).padding(.vertical, 6).frame(minHeight: 32)
            .contentShape(Capsule())
        }
        .buttonStyle(MobilePressStyle(radius: 16, restingBackground: background))
        .accessibilityIdentifier("task-chat-details-tip")
    }

    private var taskHeader: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                if let returnLabel {
                    Button { dismiss() } label: {
                        Image(systemName: "chevron.backward").font(.title3).frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(MobilePressStyle(radius: 22, restingBackground: .clear))
                    .accessibilityLabel(Text(returnLabel)).accessibilityIdentifier("task-chat-close")
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text(detail?.task.title ?? AppLocalization.resolve("任务对话"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    if let status = localizedTaskStatus {
                        Text(verbatim: status)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(
                                taskNeedsAttention ? mobileTheme.onAttention
                                    : taskIsActive ? mobileTheme.actionFg : mobileTheme.secondary
                            )
                            .lineLimit(1)
                    }
                }
                .padding(.horizontal, 6)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                ChatContinuousReadButton(readAloud: ChatReadAloud.shared, owner: readAloudOwner)
                Menu {
                    Button("搜索消息") { searchRevision += 1 }
                    Button("会话选项") { optionsRevision += 1 }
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

    private func taskActions(_ detail: TaskDetailEnvelope) -> some View {
        let allowed = detail.allowedCommands ?? []
        let primary = contextualPrimaryAction(detail, allowed: allowed)
        return HStack(spacing: 10) {
            primaryActionButton(primary)

            if opensDetails, primary.accessibilityID != "task-detail-open-chat" {
                dockIconButton(
                    systemImage: "bubble.left.and.bubble.right",
                    label: "任务对话",
                    accessibilityID: "task-detail-open-chat",
                    emphasized: true
                ) {
                    openTaskChat()
                }
            }

            dockIconButton(
                systemImage: "pencil",
                label: "编辑任务",
                accessibilityID: "task-chat-edit"
            ) {
                editingTask = detail.task
            }

            if primary.accessibilityID != "task-chat-status" {
                dockIconButton(
                    systemImage: "slider.horizontal.3",
                    label: "调整状态",
                    accessibilityID: "task-chat-status"
                ) {
                    showingStatus = true
                }
            }
        }
        .padding(10)
        .background(mobileTheme.panel, in: Capsule())
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 10)
    }

    private func primaryActionButton(_ primary: PrimaryTaskAction) -> some View {
        Button {
            primary.action()
        } label: {
            HStack(spacing: 8) {
                if actionBusy {
                    ProgressView()
                        .controlSize(.small)
                        .tint(mobileTheme.onAction)
                } else {
                    Image(systemName: primary.systemImage)
                        .font(.subheadline.weight(.semibold))
                }
                Text(primary.title)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
            }
            .foregroundStyle(mobileTheme.onAction)
            .frame(maxWidth: .infinity)
            .frame(height: 48)
            .background(mobileTheme.action, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(actionBusy)
        .opacity(actionBusy ? 0.72 : 1)
        .accessibilityIdentifier(primary.accessibilityID)
    }

    private func dockIconButton(
        systemImage: String,
        label: LocalizedStringKey,
        accessibilityID: String,
        emphasized: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(emphasized ? mobileTheme.action : mobileTheme.foreground)
                .frame(width: 48, height: 48)
                .background(emphasized ? mobileTheme.accentSoft : mobileTheme.card, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(actionBusy)
        .accessibilityLabel(Text(label))
        .accessibilityIdentifier(accessibilityID)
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
        let systemImage: String
        let accessibilityID: String
        let action: () -> Void
    }

    private func contextualPrimaryAction(_ detail: TaskDetailEnvelope, allowed: [String]) -> PrimaryTaskAction {
        if allowed.contains("resume") {
            return PrimaryTaskAction(title: "继续执行", systemImage: "play.fill", accessibilityID: "task-primary-resume") {
                Task { await runResume(detail.task) }
            }
        }
        if let pausedWaitID = detail.pausedWaitID, allowed.contains("resolve_wait") {
            return PrimaryTaskAction(title: "继续执行", systemImage: "play.fill", accessibilityID: "task-primary-resume") {
                Task { await runResolveWait(detail.task, waitID: pausedWaitID) }
            }
        }
        let displayStatus = detail.displayStatus
        if opensDetails, ["running", "queued"].contains(displayStatus) {
            return PrimaryTaskAction(title: "查看执行对话", systemImage: "bubble.left.and.bubble.right.fill", accessibilityID: "task-detail-open-chat") {
                openTaskChat()
            }
        }
        if detail.isClosed, allowed.contains("reopen") {
            return PrimaryTaskAction(title: "重新打开", systemImage: "arrow.counterclockwise", accessibilityID: "task-primary-reopen") {
                Task { await runCommand(detail.task, command: "reopen") }
            }
        }
        if allowed.contains("start"), let agentID = detail.conversation?.currentExecutorAgentId ?? detail.task.delegateAgentId, !agentID.isEmpty {
            return PrimaryTaskAction(title: "开始执行", systemImage: "play.fill", accessibilityID: "task-primary-start") {
                Task { await runCommand(detail.task, command: "start", agentID: agentID) }
            }
        }
        if opensDetails {
            return PrimaryTaskAction(title: "进入任务对话", systemImage: "bubble.left.and.bubble.right.fill", accessibilityID: "task-detail-open-chat") {
                openTaskChat()
            }
        }
        return PrimaryTaskAction(title: "调整状态", systemImage: "slider.horizontal.3", accessibilityID: "task-chat-status") {
            showingStatus = true
        }
    }

    @MainActor private func runCommand(_ task: TaskRecord, command: String, agentID: String? = nil,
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

    @MainActor private func runResume(_ task: TaskRecord) async {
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

    @MainActor private func runResolveWait(_ task: TaskRecord, waitID: String) async {
        guard !actionBusy else { return }
        actionBusy = true
        defer { actionBusy = false }
        do {
            try await GatewayClient(configuration: configuration).resolveTaskWait(taskID: task.id, waitID: waitID)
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
