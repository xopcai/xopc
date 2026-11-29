import SwiftUI

struct TaskDetailOverview: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let detail: TaskDetailEnvelope
    let projectName: String?
    let onUpdated: (TaskDetailEnvelope) -> Void

    var body: some View {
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
                    resultCard(summary: receiptSummary, remainingWork: remainingWork)
                }

                if hasChecks {
                    TaskReviewControls(configuration: configuration, detail: detail, onUpdated: onUpdated)
                }

                goalSection(objective: objective, outputs: outputs, goalDominates: goalDominates)

                moreInfoSection(detail, objective: objective)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
        }
        .accessibilityIdentifier("task-chat-overview")
    }

    private func resultCard(summary: String, remainingWork: [String]) -> some View {
        overviewCard {
            Text("交付结果")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
            if !summary.isEmpty {
                Text(summary)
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

    @ViewBuilder
    private func goalSection(objective: String, outputs: [String], goalDominates: Bool) -> some View {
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
