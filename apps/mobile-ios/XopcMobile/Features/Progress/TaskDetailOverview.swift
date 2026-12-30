import SwiftUI

struct TaskDetailOverview: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let detail: TaskDetailEnvelope
    let projectName: String?

    var body: some View {
        let displayStatus = detail.displayStatus
        let conversationID = detail.conversation?.activeConversationId
        let attentionItems = detail.attention ?? []
        let result = TaskDetailResultData(detail)
        let objective = (detail.task.contract?.objective ?? detail.task.body ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let outputs = detail.task.contract?.expectedOutputs ?? []
        let trimmedReason = detail.presentation?.reason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let showReason = !trimmedReason.isEmpty && !attentionItems.contains(where: { $0.summary.trimmingCharacters(in: .whitespacesAndNewlines) == trimmedReason })
        let goalDominates = result.isEmpty && attentionItems.isEmpty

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
        let runs = detail.runs ?? []
        return DisclosureGroup("任务信息与记录") {
            VStack(alignment: .leading, spacing: 10) {
                if let body = detail.task.body?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !body.isEmpty, body != objective
                {
                    markdown(body, conversationID: conversationID)
                }
                LabeledContent("状态") { Text(taskPresentationLabel(detail.displayStatus)) }
                if let priority = detail.task.priority {
                    LabeledContent("优先级") { Text(LocalizedStringKey(priority)) }
                }
                if let due = detail.task.dueAt {
                    LabeledContent("截止日期") { Text(due.millisecondsDate, format: .dateTime.month().day().hour().minute()) }
                }
                if detail.task.projectId != nil {
                    LabeledContent("项目") { Text(projectName ?? AppLocalization.resolve("关联项目")) }
                }
                if !runs.isEmpty {
                    Divider().padding(.vertical, 4)
                    Text("执行记录")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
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
        case "failed": .red
        case "waiting_user": .orange
        case "completed": .green
        case "running", "queued": mobileTheme.action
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

private struct TaskAttentionDisplay: Identifiable {
    let index: Int
    let text: String
    var id: Int {
        index
    }
}
