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
                overview(detail)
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
}

extension TaskConversationView {
    private func overview(_ detail: TaskDetailEnvelope) -> some View {
        let displayStatus = detail.displayStatus
        let attentionItems = detail.attention ?? []
        let latestReceipt = detail.receipts?.max(by: { ($0.finalizedAt ?? 0) < ($1.finalizedAt ?? 0) })
        let receiptSummary = latestReceipt?.summary?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let remainingWork = latestReceipt?.remainingWork ?? []
        let hasResult = !receiptSummary.isEmpty || !remainingWork.isEmpty
        let hasChecks = !(detail.acceptanceChecks ?? []).isEmpty
        let objective = (detail.task.contract?.objective ?? detail.task.body ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let outputs = detail.task.contract?.expectedOutputs ?? []
        let trimmedReason = detail.presentation?.reason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let showReason = !trimmedReason.isEmpty && !attentionItems.contains(where: { $0.summary.trimmingCharacters(in: .whitespacesAndNewlines) == trimmedReason })
        let goalDominates = !hasResult && attentionItems.isEmpty && !hasChecks

        return ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 10) {
                    Text(taskPresentationLabel(displayStatus))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(statusForeground(displayStatus))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(statusBackground(displayStatus), in: Capsule())

                    Text(detail.task.title)
                        .mobileTextStyle(.rowTitle)
                        .textSelection(.enabled)

                    if showReason {
                        Text(trimmedReason)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }

                    metadataBadges(detail)
                }

                if !attentionItems.isEmpty {
                    overviewCard(tint: mobileTheme.warningFill) {
                        Text("需要你处理")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.warningForeground)
                        ForEach(attentionItems.enumerated().map { TaskAttentionDisplay(index: $0.offset, text: $0.element.summary) }) { item in
                            Text(item.text)
                                .font(.subheadline)
                                .foregroundStyle(mobileTheme.foreground)
                        }
                    }
                }

                if hasResult {
                    overviewCard {
                        Text("交付结果")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                        if !receiptSummary.isEmpty {
                            Text(receiptSummary)
                                .font(.subheadline)
                                .textSelection(.enabled)
                        }
                        if !remainingWork.isEmpty {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("待继续事项")
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(.secondary)
                                ForEach(Array(remainingWork.enumerated()), id: \.offset) { _, work in
                                    Text("• \(work)")
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .padding(.top, 4)
                        }
                    }
                }

                if hasChecks {
                    TaskReviewControls(configuration: configuration, detail: detail) { self.detail = $0 }
                }

                if !objective.isEmpty || !outputs.isEmpty {
                    if goalDominates {
                        overviewCard {
                            if !objective.isEmpty {
                                Text("任务目标")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(mobileTheme.foreground)
                                Text(objective)
                                    .font(.subheadline)
                                    .textSelection(.enabled)
                            }
                            if !outputs.isEmpty {
                                Text("预期产出")
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(.secondary)
                                    .padding(.top, 4)
                                ForEach(outputs, id: \.self) { output in
                                    Text("• \(output)")
                                        .font(.subheadline)
                                }
                            }
                        }
                    } else {
                        DisclosureGroup("任务目标与说明") {
                            VStack(alignment: .leading, spacing: 8) {
                                if !objective.isEmpty {
                                    Text(objective)
                                        .font(.subheadline)
                                        .textSelection(.enabled)
                                }
                                if !outputs.isEmpty {
                                    Text("预期产出")
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(.secondary)
                                        .padding(.top, 4)
                                    ForEach(outputs, id: \.self) { output in
                                        Text("• \(output)")
                                            .font(.subheadline)
                                    }
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, 8)
                        }
                        .padding(14)
                        .background(mobileTheme.card, in: RoundedRectangle(cornerRadius: 14))
                    }
                }

                moreInfoSection(detail, objective: objective)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
        }
        .accessibilityIdentifier("task-chat-overview")
    }

    @ViewBuilder
    private func metadataBadges(_ detail: TaskDetailEnvelope) -> some View {
        let highPriority = detail.task.priority == "high" || detail.task.priority == "critical"
        let hasProject = detail.task.projectId != nil
        let hasDue = detail.task.dueAt != nil
        if hasProject || highPriority || hasDue {
            HStack(spacing: 8) {
                if hasProject {
                    Label(projectName ?? AppLocalization.resolve("关联项目"), systemImage: "folder")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                if highPriority, let priority = detail.task.priority {
                    Text(LocalizedStringKey(priority))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(priority == "critical" ? .red : .orange)
                }
                if let due = detail.task.dueAt {
                    Label {
                        Text(due.millisecondsDate, format: .dateTime.month().day().hour().minute())
                    } icon: {
                        Image(systemName: "calendar")
                    }
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }
            }
        }
    }

    private func moreInfoSection(_ detail: TaskDetailEnvelope, objective: String) -> some View {
        let phaseChanges = detail.phaseChanges ?? []
        let runs = detail.runs ?? []
        return DisclosureGroup("任务信息与记录") {
            VStack(alignment: .leading, spacing: 10) {
                if let body = detail.task.body?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !body.isEmpty, body != objective
                {
                    Text(body).font(.subheadline)
                }
                LabeledContent("阶段") { Text(taskPresentationLabel(detail.task.phase)) }
                if let priority = detail.task.priority {
                    LabeledContent("优先级") { Text(LocalizedStringKey(priority)) }
                }
                if let due = detail.task.dueAt {
                    LabeledContent("截止日期") { Text(due.millisecondsDate, format: .dateTime.month().day().hour().minute()) }
                }
                if detail.task.projectId != nil {
                    LabeledContent("项目") { Text(projectName ?? AppLocalization.resolve("关联项目")) }
                }
                if !phaseChanges.isEmpty || !runs.isEmpty {
                    Divider().padding(.vertical, 4)
                    Text("流转记录")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                    ForEach(phaseChanges.reversed()) { change in
                        HStack {
                            Text(taskPresentationLabel(change.fromPhase))
                            Text("→").foregroundStyle(.secondary)
                            Text(taskPresentationLabel(change.toPhase))
                            Spacer()
                            Text(change.createdAt.millisecondsDate, format: .dateTime.month().day().hour().minute())
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .font(.footnote)
                    }
                    ForEach(runs) { run in
                        LabeledContent("第 \(run.attempt) 次执行") {
                            Text(taskPresentationLabel(run.status))
                        }
                        .font(.footnote)
                    }
                }
            }
            .padding(.top, 8)
        }
        .padding(14)
        .background(mobileTheme.card, in: RoundedRectangle(cornerRadius: 14))
    }

    private func overviewCard(tint: Color? = nil, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(tint ?? mobileTheme.card, in: RoundedRectangle(cornerRadius: 14))
    }

    private func statusForeground(_ status: String) -> Color {
        switch status {
        case "failed", "blocked": .red
        case "needsUser", "needs_user", "waiting_for_user", "review", "paused": .orange
        case "completed", "done": .green
        case "running", "active", "in_progress", "verifying", "queued", "allocating": mobileTheme.action
        default: .secondary
        }
    }

    private func statusBackground(_ status: String) -> Color {
        statusForeground(status).opacity(0.14)
    }

    @MainActor private func refresh() async {
        do {
            let fetched = try await GatewayClient(configuration: configuration).fetchTask(id: taskID)
            detail = fetched
            await loadProjectNameIfNeeded(fetched.task.projectId)
        }
        catch is CancellationError {} catch { self.error = error.localizedDescription }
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

private struct TaskReviewControls: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let detail: TaskDetailEnvelope
    let onUpdated: (TaskDetailEnvelope) -> Void

    @State private var busy = false
    @State private var error: String?

    var body: some View {
        let checks = detail.acceptanceChecks ?? []
        let passed = checks.filter { TaskAcceptanceStatus.resolve($0, detail: detail) == .passed }.count
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("验收项")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                Spacer()
                Text("\(passed)/\(checks.count)")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .background(Color.secondary.opacity(0.14), in: Capsule())
            }
            ForEach(checks) { check in
                let status = TaskAcceptanceStatus.resolve(check, detail: detail)
                let icon = status == .passed ? "checkmark.circle.fill" : status == .failed ? "exclamationmark.circle.fill" : "circle"
                let iconColor: Color = status == .passed ? .green : status == .failed ? .red : .secondary
                if let target = detail.acceptanceTarget, detail.task.phase != "closed",
                   detail.waits?.contains(where: { $0.status == "active" }) != true
                {
                    Button {
                        Task {
                            await mutate { client in
                                try await client.reviewTaskCheck(detail.task, checkID: check.id, resultID: target.id,
                                                                 status: status == .passed ? "unverified" : "passed")
                            }
                        }
                    } label: {
                        HStack(alignment: .top, spacing: 10) {
                            Image(systemName: icon).foregroundStyle(iconColor)
                            Text(check.criterion)
                                .font(.subheadline)
                                .foregroundStyle(mobileTheme.foreground)
                                .multilineTextAlignment(.leading)
                            Spacer(minLength: 0)
                        }
                        .frame(minHeight: 36)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                    .accessibilityValue(status == .passed ? "已通过" : status == .failed ? "未通过" : "待核对")
                } else {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: icon).foregroundStyle(iconColor)
                        Text(check.criterion).font(.subheadline)
                    }
                }
            }
            if let error {
                Text(error).font(.footnote).foregroundStyle(.red)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(mobileTheme.card, in: RoundedRectangle(cornerRadius: 14))
    }

    @MainActor private func mutate(_ update: (GatewayClient) async throws -> Void) async {
        guard !busy else { return }
        busy = true
        error = nil
        defer { busy = false }
        let client = GatewayClient(configuration: configuration)
        do {
            try await update(client)
            try await onUpdated(client.fetchTask(id: detail.task.id))
        } catch is CancellationError {} catch {
            self.error = error.localizedDescription
            if let latest = try? await client.fetchTask(id: detail.task.id) {
                onUpdated(latest)
            }
        }
    }
}

private struct TaskAttentionDisplay: Identifiable {
    let index: Int
    let text: String
    var id: Int {
        index
    }
}
