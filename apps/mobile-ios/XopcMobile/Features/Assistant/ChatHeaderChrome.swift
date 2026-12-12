import SwiftUI

struct ChatHeaderModelParts: Equatable, Sendable {
    let name: String
    let suffix: String?

    var fullText: String {
        guard let suffix, !suffix.isEmpty else { return name }
        return "\(name) \(suffix)"
    }
}

struct ChatHeaderIdentityInput: Sendable {
    let conversationTitle: String?
    let isDraft: Bool
    let agentID: String?
    let defaultAgentID: String?
    let agentName: String
    let runtimeBadge: String?
    let modelParts: ChatHeaderModelParts?
    let locale: Locale

    init(
        conversationTitle: String?,
        isDraft: Bool,
        agentID: String?,
        defaultAgentID: String?,
        agentName: String,
        runtimeBadge: String?,
        modelParts: ChatHeaderModelParts?,
        locale: Locale = .current
    ) {
        self.conversationTitle = conversationTitle
        self.isDraft = isDraft
        self.agentID = agentID
        self.defaultAgentID = defaultAgentID
        self.agentName = agentName
        self.runtimeBadge = runtimeBadge
        self.modelParts = modelParts
        self.locale = locale
    }
}

struct ChatHeaderIdentityModel: Equatable, Sendable {
    let primaryText: String
    let secondaryText: String?
    let modelName: String?
    let accessibilitySummary: String
}

struct ChatContextStripModel: Equatable, Sendable {
    let icon: String
    let projectTitle: String?
    let taskText: String?
    let environmentTag: String?
    let needsAttention: Bool
    let isTaskActive: Bool

    var accessibilitySummary: String {
        [projectTitle, taskText, environmentTag]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: " · ")
    }
}

struct ChatContextStripInput: Sendable {
    let projectTitle: String?
    let taskTitle: String?
    let taskPhase: String?
    let delegatedTaskCount: Int
    let delegatedTasks: [ContextDelegatedTask]?
    let environmentKind: String?
    let branch: String?
    let locale: Locale
}

enum ChatHeaderPresentation {
    private static let attentionStates: Set<String> = [
        "review", "failed", "blocked", "needsuser", "needs_user", "waiting_for_user"
    ]
    private static let activeStates: Set<String> = [
        "running", "active", "in_progress", "verifying", "queued", "allocating"
    ]
    private static let phaseLabels: [String: (zh: String, en: String)] = [
        "review": ("待验收", "Review"),
        "failed": ("失败", "Failed"),
        "blocked": ("受阻", "Blocked"),
        "needsuser": ("待处理", "Needs you"),
        "needs_user": ("待处理", "Needs you"),
        "waiting_for_user": ("待处理", "Needs you"),
        "running": ("进行中", "Active"),
        "active": ("进行中", "Active"),
        "in_progress": ("进行中", "Active"),
        "verifying": ("验证中", "Verifying"),
        "queued": ("排队中", "Queued"),
        "ready": ("待开始", "Ready"),
        "backlog": ("待规划", "Backlog"),
        "captured": ("待规划", "Backlog"),
        "waiting": ("等待中", "Waiting"),
        "paused": ("已暂停", "Paused"),
        "completed": ("已完成", "Done"),
        "done": ("已完成", "Done"),
        "closed": ("已结束", "Closed"),
        "ended": ("已结束", "Closed"),
        "cancelled": ("已取消", "Cancelled")
    ]
    private static let thinkingLabels: [String: (zh: String, en: String)] = [
        "minimal": ("极低", "Min"),
        "low": ("低", "Low"),
        "medium": ("中", "Med"),
        "high": ("高", "High"),
        "xhigh": ("极高", "XHigh"),
        "max": ("最高", "Max")
    ]

    static func shortThinkingLabel(_ level: String, isZh: Bool) -> String? {
        let normalized = level.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !normalized.isEmpty, normalized != "off", normalized != "none" else { return nil }
        if let entry = thinkingLabels[normalized] {
            return isZh ? entry.zh : entry.en
        }
        return level.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func modelSubtitleParts(
        modelName: String?,
        thinkingMode: String?,
        thinkingLevel: String,
        isFastEnabled: Bool,
        locale: Locale
    ) -> ChatHeaderModelParts? {
        let trimmed = modelName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !trimmed.isEmpty else { return nil }
        let isZh = locale.language.languageCode?.identifier == "zh"
        let effort: String? = if thinkingMode == nil || thinkingMode == "levels" || thinkingMode == "toggle" {
            shortThinkingLabel(thinkingLevel, isZh: isZh)
        } else {
            nil
        }
        let suffix: String? = switch (effort, isFastEnabled) {
        case let (effort?, true): "· \(effort) ⚡"
        case let (effort?, false): "· \(effort)"
        case (nil, true): "⚡"
        case (nil, false): nil
        }
        return ChatHeaderModelParts(name: trimmed, suffix: suffix)
    }

    static func modelSubtitle(
        modelName: String?,
        thinkingMode: String?,
        thinkingLevel: String,
        isFastEnabled: Bool,
        locale: Locale
    ) -> String? {
        modelSubtitleParts(
            modelName: modelName,
            thinkingMode: thinkingMode,
            thinkingLevel: thinkingLevel,
            isFastEnabled: isFastEnabled,
            locale: locale
        )?.fullText
    }

    static func headerIdentity(_ input: ChatHeaderIdentityInput) -> ChatHeaderIdentityModel {
        let isZh = input.locale.language.languageCode?.identifier == "zh"
        let shortModel = shortModelName(input.modelParts?.name)
        let modelDisplay: String = if let shortModel {
            if let suffix = input.modelParts?.suffix?.trimmingCharacters(in: .whitespacesAndNewlines), !suffix.isEmpty {
                "\(shortModel) \(suffix)"
            } else {
                shortModel
            }
        } else {
            isZh ? "默认模型" : "Default model"
        }
        let trimmedTitle = input.conversationTitle?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let hasConversationTitle = !input.isDraft && !trimmedTitle.isEmpty
        let trimmedAgent = input.agentName.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedAgent = input.agentID?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        let normalizedDefaultRaw = input.defaultAgentID?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        let normalizedDefault = normalizedDefaultRaw.isEmpty ? "main" : normalizedDefaultRaw
        let isDefaultAgent = normalizedAgent.isEmpty || normalizedAgent == normalizedDefault

        let primaryText: String = if hasConversationTitle {
            trimmedTitle
        } else if !isDefaultAgent, !trimmedAgent.isEmpty {
            trimmedAgent
        } else {
            isZh ? "新对话" : "New chat"
        }

        let secondaryText: String = if !isDefaultAgent, !trimmedAgent.isEmpty, primaryText != trimmedAgent {
            "\(trimmedAgent) · \(modelDisplay)"
        } else {
            modelDisplay
        }

        let accessibilitySummary = [primaryText, secondaryText]
            .filter { !$0.isEmpty }
            .joined(separator: "，")

        return ChatHeaderIdentityModel(
            primaryText: primaryText,
            secondaryText: secondaryText,
            modelName: shortModel,
            accessibilitySummary: accessibilitySummary
        )
    }

    static func localizedTaskPhase(_ phase: String?, isZh: Bool) -> String? {
        guard let raw = phase?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty,
              let entry = phaseLabels[raw.lowercased()]
        else { return nil }
        return isZh ? entry.zh : entry.en
    }

    static func contextStrip(_ input: ChatContextStripInput) -> ChatContextStripModel? {
        let project = input.projectTitle?.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedProject = project?.isEmpty == false ? project : nil
        let task = input.taskTitle?.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedTask = task?.isEmpty == false ? task : nil
        let effectiveDelegatedCount = max(input.delegatedTaskCount, input.delegatedTasks?.count ?? 0)
        guard normalizedProject != nil || normalizedTask != nil || effectiveDelegatedCount > 0 else {
            return nil
        }

        let isZh = input.locale.language.languageCode?.identifier == "zh"
        let taskSummary = resolveTaskSummary(
            taskTitle: normalizedTask,
            taskPhase: input.taskPhase,
            delegatedCount: effectiveDelegatedCount,
            delegatedTasks: input.delegatedTasks ?? [],
            isZh: isZh
        )
        let environmentTag = taskSummary.text == nil && normalizedProject != nil
            ? formatEnvironmentTag(kind: input.environmentKind, branch: input.branch)
            : nil

        return ChatContextStripModel(
            icon: normalizedProject != nil ? "folder" : "checkmark.circle",
            projectTitle: normalizedProject,
            taskText: taskSummary.text,
            environmentTag: environmentTag,
            needsAttention: taskSummary.needsAttention,
            isTaskActive: taskSummary.isActive
        )
    }

    private struct TaskSummary {
        let text: String?
        let needsAttention: Bool
        let isActive: Bool
    }

    private static func resolveTaskSummary(
        taskTitle: String?,
        taskPhase: String?,
        delegatedCount: Int,
        delegatedTasks: [ContextDelegatedTask],
        isZh: Bool
    ) -> TaskSummary {
        if let taskTitle {
            let phaseText = localizedTaskPhase(taskPhase, isZh: isZh)
            let lower = taskPhase?.lowercased() ?? ""
            return TaskSummary(
                text: phaseText.map { "\(taskTitle) · \($0)" } ?? taskTitle,
                needsAttention: attentionStates.contains(lower),
                isActive: activeStates.contains(lower)
            )
        }
        guard delegatedCount > 0 else { return TaskSummary(text: nil, needsAttention: false, isActive: false) }
        let attentionCount = delegatedTasks.filter {
            attentionStates.contains($0.phase.lowercased())
                || ($0.runStatus.map { attentionStates.contains($0.lowercased()) } ?? false)
        }.count
        let activeCount = delegatedTasks.filter {
            activeStates.contains($0.phase.lowercased())
                || ($0.runStatus.map { activeStates.contains($0.lowercased()) } ?? false)
        }.count
        let text: String = if attentionCount > 0 {
            isZh ? "\(delegatedCount) 项任务 · \(attentionCount) 待处理"
                : "\(delegatedCount) tasks · \(attentionCount) needs you"
        } else {
            isZh ? "\(delegatedCount) 项派出任务"
                : "\(delegatedCount) \(delegatedCount == 1 ? "task" : "tasks")"
        }
        return TaskSummary(text: text, needsAttention: attentionCount > 0, isActive: activeCount > 0)
    }

    private static func formatEnvironmentTag(kind: String?, branch: String?) -> String? {
        let trimmedBranch = branch?.trimmingCharacters(in: .whitespacesAndNewlines)
        if kind == "managed_worktree" {
            return trimmedBranch?.isEmpty == false ? "Worktree · \(trimmedBranch!)" : "Worktree"
        }
        return trimmedBranch?.isEmpty == false ? trimmedBranch : nil
    }

    static func shouldShowRuntimeBadge(agentName: String, badge: String?) -> Bool {
        guard let badge, !badge.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        return !agentName.localizedCaseInsensitiveContains(badge)
    }
}

struct ChatHeaderIdentityButton: View {
    let identity: ChatHeaderIdentityModel
    let avatar: ConfiguredAgentAvatar
    let action: () -> Void

    @Environment(\.mobileTheme) private var mobileTheme

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                avatar
                VStack(spacing: 1) {
                    Text(verbatim: identity.primaryText)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    if let secondaryText = identity.secondaryText, !secondaryText.isEmpty {
                        HStack(spacing: 4) {
                            Text(verbatim: secondaryText)
                                .font(.caption.weight(.medium))
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            Image(systemName: "chevron.down")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(mobileTheme.secondary)
                                .fixedSize()
                                .accessibilityHidden(true)
                        }
                    }
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 4)
            .frame(minHeight: 44)
            .contentShape(Capsule())
        }
        .buttonStyle(MobilePressStyle(radius: 22, restingBackground: mobileTheme.panel))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: identity.accessibilitySummary))
        .accessibilityIdentifier("chat-header-identity")
    }
}

struct ChatContextStripButton: View {
    let model: ChatContextStripModel
    let action: () -> Void

    @Environment(\.mobileTheme) private var mobileTheme

    private var chipBackground: Color {
        if model.needsAttention {
            return mobileTheme.attention
        }
        if model.isTaskActive {
            return mobileTheme.accentSoft
        }
        return mobileTheme.panel
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if model.needsAttention || model.isTaskActive {
                    Circle()
                        .fill(model.needsAttention ? mobileTheme.onAttention : mobileTheme.action)
                        .frame(width: 6, height: 6)
                        .accessibilityHidden(true)
                } else {
                    Image(systemName: model.icon)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                        .accessibilityHidden(true)
                }
                if let taskText = model.taskText {
                    Text(verbatim: taskText)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(
                            model.needsAttention ? mobileTheme.onAttention
                                : model.isTaskActive ? mobileTheme.actionFg : mobileTheme.foreground
                        )
                        .lineLimit(1)
                        .layoutPriority(1)
                }
                if let projectTitle = model.projectTitle {
                    if model.taskText != nil {
                        Text(verbatim: "·")
                            .font(.caption)
                            .foregroundStyle(model.needsAttention ? mobileTheme.onAttention : mobileTheme.secondary)
                            .accessibilityHidden(true)
                    }
                    Text(verbatim: projectTitle)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(model.needsAttention ? mobileTheme.onAttention : mobileTheme.foreground)
                        .lineLimit(1)
                        .layoutPriority(model.taskText == nil ? 1 : 0.6)
                }
                if model.taskText == nil, let environmentTag = model.environmentTag {
                    Text(verbatim: "·")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .accessibilityHidden(true)
                    Text(verbatim: environmentTag)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                }
                Image(systemName: model.taskText != nil ? "chevron.right" : "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(
                        model.needsAttention ? mobileTheme.onAttention
                            : model.isTaskActive ? mobileTheme.actionFg : mobileTheme.secondary
                    )
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .frame(minHeight: 32)
            .contentShape(Capsule())
        }
        .buttonStyle(MobilePressStyle(
            radius: 16,
            restingBackground: chipBackground
        ))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: model.accessibilitySummary))
        .accessibilityIdentifier("chat-context-bar")
    }
}

struct DraftQuickSetupChips: View {
    let configuration: GatewayConfiguration
    let agent: AgentSummary?
    let agentName: String
    let modelLabel: String?
    let projectTitle: String?
    let onSelectAgent: () -> Void
    let onSelectModel: () -> Void
    let onSelectProject: () -> Void

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    var body: some View {
        HStack(spacing: 6) {
            Button(action: onSelectAgent) {
                HStack(spacing: 6) {
                    ConfiguredAgentAvatar(
                        configuration: configuration,
                        agent: agent,
                        size: 16,
                        active: false,
                        resolveUnconfigured: false
                    )
                    Text(verbatim: agentName)
                        .lineLimit(1)
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(mobileTheme.secondary)
                        .accessibilityHidden(true)
                }
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .padding(.horizontal, 10)
                .frame(minHeight: 32)
            }
            .buttonStyle(MobilePressStyle(radius: 16, restingBackground: mobileTheme.panel))
            .accessibilityIdentifier("chat-welcome-agent")

            Button(action: onSelectProject) {
                HStack(spacing: 5) {
                    Image(systemName: projectTitle == nil ? "folder.badge.plus" : "folder")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(projectTitle == nil ? mobileTheme.secondary : mobileTheme.actionFg)
                        .accessibilityHidden(true)
                    Text(verbatim: projectTitle ?? (isZh ? "关联项目" : "Project"))
                        .lineLimit(1)
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(mobileTheme.secondary)
                        .accessibilityHidden(true)
                }
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .padding(.horizontal, 10)
                .frame(minHeight: 32)
            }
            .buttonStyle(MobilePressStyle(radius: 16, restingBackground: mobileTheme.panel))
            .accessibilityIdentifier("chat-welcome-project")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-draft-quick-actions")
    }
}
