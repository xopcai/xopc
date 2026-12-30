import SwiftUI

struct TaskStatusView: View {
    let configuration: GatewayConfiguration
    let detail: TaskDetailEnvelope
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss
    @State private var agents: [AgentSummary] = []
    @State private var agentID = ""
    @State private var agentsError: String?
    @State private var error: String?
    @State private var isWorking = false
    @State private var confirmsCancel = false
    @State private var confirmsStopRun = false

    private var allowed: [String] {
        detail.allowedCommands ?? []
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("状态") {
                    LabeledContent("当前状态") {
                        Text(taskPresentationLabel(detail.displayStatus))
                    }
                    if let reason = detail.presentation?.reason?.trimmingCharacters(in: .whitespacesAndNewlines),
                       !reason.isEmpty
                    {
                        Text(reason)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                if allowed.contains("resume") {
                    Section {
                        Button("继续任务") { Task { await resumeTask() } }
                            .accessibilityIdentifier("task-resume")
                    }
                } else if let pausedWaitID = detail.pausedWaitID, allowed.contains("resolve_wait") {
                    Section {
                        Button("继续任务") { Task { await resolveWait(pausedWaitID) } }
                            .accessibilityIdentifier("task-resume")
                    }
                } else if !detail.isClosed, allowed.contains("add_wait") {
                    Section {
                        Button("暂停任务") { Task { await apply("add_wait") } }
                            .accessibilityIdentifier("task-pause")
                    }
                }
                if allowed.contains("start") {
                    Section {
                        Picker("Agent", selection: $agentID) {
                            Text("选择 Agent").tag("")
                            ForEach(agents) { Text($0.displayName).tag($0.id) }
                        }
                        if let agentsError {
                            Text(agentsError).foregroundStyle(.red)
                            Button("重试") { Task { await loadAgents() } }
                        }
                        Button("开始执行") { Task { await apply("start", agentID: agentID) } }
                            .disabled(!agents.contains(where: { $0.id == agentID }))
                            .accessibilityIdentifier("task-start")
                    } header: { Text("执行任务") } footer: {
                        Text("选择 Agent 后开始执行，将创建一次任务运行。")
                    }
                }
                if allowed.contains("reopen") {
                    Section {
                        Button("重新打开") { Task { await apply("reopen") } }
                            .accessibilityIdentifier("task-reopen")
                    }
                }
                if let activeRun = detail.activeRootRun, activeRun.version != nil {
                    Section {
                        Button("停止当前执行", role: .destructive) { confirmsStopRun = true }
                            .accessibilityIdentifier("task-stop-run")
                    }
                }
                if allowed.contains("complete") || allowed.contains("cancel") {
                    Section {
                        if allowed.contains("complete") {
                            Button("完成任务") { Task { await apply("complete") } }
                                .accessibilityIdentifier("task-complete")
                        }
                        if allowed.contains("cancel") {
                            Button("取消任务", role: .destructive) { confirmsCancel = true }
                                .accessibilityIdentifier("task-cancel")
                        }
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(mobileTheme.panel.ignoresSafeArea())
            .disabled(isWorking)
            .navigationTitle("调整状态")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }.disabled(isWorking)
                }
            }
            .task {
                if allowed.contains("start") {
                    await loadAgents()
                }
            }
            .confirmationDialog("取消任务？", isPresented: $confirmsCancel, titleVisibility: .visible) {
                Button("取消任务", role: .destructive) { Task { await cancelTask() } }
                Button("保留任务", role: .cancel) {}
            } message: { Text("结束此任务，不标记为完成。之后可以重新打开。") }
            .confirmationDialog("停止当前执行？", isPresented: $confirmsStopRun, titleVisibility: .visible) {
                Button("停止当前执行", role: .destructive) { Task { await stopActiveRun() } }
                Button("保留任务", role: .cancel) {}
            } message: { Text("将请求中止当前正在执行的运行，不会关闭任务。") }
            .alert("操作失败", isPresented: Binding(get: { error != nil }, set: {
                if !$0 {
                    error = nil
                }
            })) {
                Button("关闭并刷新") { dismiss() }
                Button("好", role: .cancel) { error = nil }
            } message: { Text(error ?? "未知错误") }
        }
        .mobileSheetPreset(.medium)
        .interactiveDismissDisabled(isWorking)
    }

    @MainActor private func loadAgents() async {
        do {
            let catalog = try await GatewayClient(configuration: configuration).fetchAgents()
            agents = catalog.agents
            let preferred = detail.task.delegateAgentId ?? catalog.defaultId
            agentID = agents.contains(where: { $0.id == preferred }) ? preferred : agents.first?.id ?? ""
            agentsError = nil
        } catch { agentsError = error.localizedDescription }
    }

    @MainActor private func apply(_ command: String, agentID: String? = nil, waitID: String? = nil) async {
        guard !isWorking, allowed.contains(command) else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await GatewayClient(configuration: configuration).commandTask(
                detail.task, command: command, agentID: agentID, waitID: waitID
            )
            dismiss()
        } catch { self.error = error.localizedDescription }
    }

    @MainActor private func resumeTask() async {
        guard !isWorking, allowed.contains("resume") else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await GatewayClient(configuration: configuration).resumeTask(id: detail.task.id)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }

    @MainActor private func cancelTask() async {
        guard !isWorking, allowed.contains("cancel") else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await GatewayClient(configuration: configuration).cancelTask(id: detail.task.id)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }

    @MainActor private func resolveWait(_ waitID: String) async {
        guard !isWorking, allowed.contains("resolve_wait") else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await GatewayClient(configuration: configuration).resolveTaskWait(taskID: detail.task.id, waitID: waitID)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }

    @MainActor private func stopActiveRun() async {
        guard !isWorking, let activeRun = detail.activeRootRun, let version = activeRun.version else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await GatewayClient(configuration: configuration).cancelTaskRun(runID: activeRun.id, expectedVersion: version)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}
