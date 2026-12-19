import SwiftUI

private struct TaskExternalActionsSection: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let taskID: String
    @State private var items: [TaskExternalAction]?
    @State private var error: String?
    @State private var selection: TaskExternalAction?
    @State private var approves = false
    @State private var confirming = false
    @State private var confirmingBatch = false
    @State private var busy = false

    private var pendingItems: [TaskExternalAction] {
        (items ?? []).filter { $0.status == "pending" }
    }

    private var allHandled: Bool {
        guard let items, !items.isEmpty else { return false }
        return pendingItems.isEmpty && !items.contains(where: { $0.status == "failed" })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if error != nil || items?.isEmpty == false {
                HStack(alignment: .top, spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(allHandled ? "external_actions_done_title" : "external_actions_title")
                            .font(.headline)
                        Text("external_actions_subtitle")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                    if pendingItems.count >= 2 {
                        Button {
                            confirmingBatch = true
                        } label: {
                            HStack(spacing: 4) {
                                Text("external_action_approve_all")
                                Text("(\(pendingItems.count))")
                            }
                            .font(.caption.weight(.semibold))
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(busy || error != nil)
                        .accessibilityIdentifier("external-action-approve-all")
                    }
                }
            }
            if let error {
                Text(error).font(.caption).foregroundStyle(.red)
                Button("重试") { Task { await refresh() } }.disabled(busy)
            }
            ForEach(items ?? []) { item in
                VStack(alignment: .leading, spacing: 7) {
                    HStack(alignment: .top, spacing: 8) {
                        Text(item.targetSummary).font(.subheadline.weight(.medium))
                        Spacer(minLength: 0)
                        Text(statusLabel(item.status))
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(statusForeground(item.status))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(statusBackground(item.status), in: Capsule())
                            .accessibilityIdentifier("external-action-status-\(item.id)")
                    }
                    if !item.draftPreview.isEmpty {
                        DisclosureGroup("review_prepared_draft") { Text(item.draftPreview).textSelection(.enabled) }
                    }
                    if let message = item.errorMessage {
                        Text(message).foregroundStyle(.red).font(.caption)
                    }
                    if item.status == "pending" || item.status == "failed" {
                        HStack(spacing: 8) {
                            if item.status == "pending" {
                                Button("external_action_approve") { select(item, approve: true) }
                                    .buttonStyle(.borderedProminent)
                                    .accessibilityIdentifier("external-action-approve-\(item.id)")
                            }
                            Button("external_action_discard", role: .destructive) { select(item, approve: false) }
                                .buttonStyle(.bordered)
                                .accessibilityIdentifier("external-action-discard-\(item.id)")
                        }.disabled(busy || error != nil)
                    }
                }
                .padding(12)
                .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
        }
        .task(id: taskID) { await refresh() }
        .alert(approves ? Text("external_action_approve") : Text("external_action_discard"),
               isPresented: $confirming, presenting: selection)
        { item in
            Button("取消", role: .cancel) {}
            let label: LocalizedStringKey = approves ? "external_action_approve" : "external_action_discard"
            Button(label, role: approves ? nil : .destructive) {
                let decision = approves
                Task { await decide(item, approve: decision) }
            }
        } message: { item in Text(item.targetSummary) }
        .alert(Text("external_action_approve_all"), isPresented: $confirmingBatch) {
            Button("取消", role: .cancel) {}
            Button("external_action_approve_all") {
                let targets = pendingItems
                Task { await decideBatch(targets) }
            }
        } message: {
            Text(pendingItems.map { "• \($0.targetSummary)" }.joined(separator: "\n"))
        }
    }

    private func statusLabel(_ status: String) -> LocalizedStringKey {
        switch status {
        case "pending": "external_action_status_pending"
        case "approved": "external_action_status_approved"
        case "executing": "external_action_status_executing"
        case "executed": "external_action_status_executed"
        case "failed": "external_action_status_failed"
        case "discarded": "external_action_status_discarded"
        default: LocalizedStringKey(status)
        }
    }

    private func statusForeground(_ status: String) -> Color {
        switch status {
        case "pending": mobileTheme.warningForeground
        case "executed": mobileTheme.success
        case "failed": mobileTheme.danger
        default: .secondary
        }
    }

    private func statusBackground(_ status: String) -> Color {
        switch status {
        case "pending": mobileTheme.warningFill
        case "executed": mobileTheme.successSoft
        case "failed": mobileTheme.dangerSoft
        default: Color.primary.opacity(0.06)
        }
    }

    private func select(_ item: TaskExternalAction, approve: Bool) {
        selection = item
        approves = approve
        confirming = true
    }

    private func refresh() async {
        do {
            items = try await GatewayClient(configuration: configuration).taskExternalActions(taskID: taskID)
            error = nil
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }

    private func decide(_ item: TaskExternalAction, approve: Bool) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await GatewayClient(configuration: configuration).decideTaskExternalAction(taskID: taskID, actionID: item.id, approve: approve)
            await refresh()
        } catch {
            let message = error.localizedDescription
            await refresh()
            self.error = message
        }
    }

    private func decideBatch(_ targets: [TaskExternalAction]) async {
        guard !busy, !targets.isEmpty else { return }
        busy = true
        defer { busy = false }
        do {
            let client = GatewayClient(configuration: configuration)
            for item in targets {
                try await client.decideTaskExternalAction(taskID: taskID, actionID: item.id, approve: true)
            }
            await refresh()
        } catch {
            let message = error.localizedDescription
            await refresh()
            self.error = message
        }
    }
}

struct TaskDetailOverview: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let detail: TaskDetailEnvelope
    let projectName: String?
    let onUpdated: (TaskDetailEnvelope) -> Void

    var body: some View {
        let displayStatus = detail.displayStatus
        let conversationID = detail.conversation?.activeConversationId
        let attentionItems = detail.attention ?? []
        let result = TaskDetailResultData(detail)
        let hasChecks = !(detail.acceptanceChecks ?? []).isEmpty
        let objective = (detail.task.contract?.objective ?? detail.task.body ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let outputs = detail.task.contract?.expectedOutputs ?? []
        let trimmedReason = detail.presentation?.reason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let showReason = !trimmedReason.isEmpty && !attentionItems.contains(where: { $0.summary.trimmingCharacters(in: .whitespacesAndNewlines) == trimmedReason })
        let goalDominates = result.isEmpty && attentionItems.isEmpty && !hasChecks

        return ScrollView {
            VStack(alignment: .leading, spacing: 14) {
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
                        Label("需要你处理", systemImage: "exclamationmark.circle.fill")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.warningForeground)
                        ForEach(attentionItems.enumerated().map { TaskAttentionDisplay(index: $0.offset, text: $0.element.summary) }) { item in
                            markdown(item.text, conversationID: conversationID)
                        }
                    }
                }

                TaskExternalActionsSection(configuration: configuration, taskID: detail.task.id).id(detail.task.id)

                if !result.isEmpty {
                    TaskDetailResult(configuration: configuration, conversationID: conversationID, result: result)
                }

                if hasChecks {
                    TaskReviewControls(configuration: configuration, detail: detail, onUpdated: onUpdated)
                }

                goalSection(objective: objective, outputs: outputs, goalDominates: goalDominates, conversationID: conversationID)

                moreInfoSection(detail, objective: objective, conversationID: conversationID)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 16)
        }
        .accessibilityIdentifier("task-chat-overview")
    }

    @ViewBuilder
    private func goalSection(objective: String, outputs: [String], goalDominates: Bool, conversationID: String?) -> some View {
        if !objective.isEmpty || !outputs.isEmpty {
            if goalDominates {
                overviewCard {
                    if !objective.isEmpty {
                        Text("任务目标")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                        markdown(objective, conversationID: conversationID)
                    }
                    if !outputs.isEmpty {
                        Text("预期产出")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                            .padding(.top, 4)
                        markdown(
                            outputs.map { "- \($0)" }.joined(separator: "\n"),
                            conversationID: conversationID
                        )
                    }
                }
            } else {
                DisclosureGroup("任务目标与说明") {
                    VStack(alignment: .leading, spacing: 10) {
                        if !objective.isEmpty {
                            markdown(objective, conversationID: conversationID)
                        }
                        if !outputs.isEmpty {
                            Text("预期产出")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(.secondary)
                                .padding(.top, 2)
                            markdown(
                                outputs.map { "- \($0)" }.joined(separator: "\n"),
                                conversationID: conversationID
                            )
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 8)
                }
                .padding(14)
                .background(mobileTheme.card, in: RoundedRectangle(cornerRadius: mobileTheme.corner(16)))
            }
        }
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

    private func moreInfoSection(_ detail: TaskDetailEnvelope, objective: String, conversationID: String?) -> some View {
        let phaseChanges = detail.phaseChanges ?? []
        let runs = detail.runs ?? []
        return DisclosureGroup("任务信息与记录") {
            VStack(alignment: .leading, spacing: 10) {
                if let body = detail.task.body?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !body.isEmpty, body != objective
                {
                    markdown(body, conversationID: conversationID)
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
        .background(mobileTheme.card, in: RoundedRectangle(cornerRadius: mobileTheme.corner(16)))
    }

    private func overviewCard(tint: Color? = nil, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(tint ?? mobileTheme.card, in: RoundedRectangle(cornerRadius: mobileTheme.corner(16)))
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

    private func markdown(_ text: String, conversationID: String?) -> some View {
        TaskDetailMarkdown(configuration: configuration, conversationID: conversationID, text: text)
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
