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

    static func shortModelName(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let trimmedInput = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedInput.isEmpty else { return nil }

        let postSlash = trimmedInput.split(separator: "/").last.map(String.init)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? trimmedInput
        guard !postSlash.isEmpty else { return nil }

        var candidate = postSlash

        // Strip leading "Vendor: " prefix when short and alphabetic (e.g. "Anthropic: Claude Sonnet 4.5").
        if let colonIndex = candidate.firstIndex(of: ":") {
            let prefix = candidate[..<colonIndex].trimmingCharacters(in: .whitespacesAndNewlines)
            let remainder = candidate[candidate.index(after: colonIndex)...].trimmingCharacters(in: .whitespacesAndNewlines)
            if !prefix.isEmpty,
               prefix.count <= 24,
               prefix.rangeOfCharacter(from: .decimalDigits) == nil,
               !remainder.isEmpty,
               candidate[candidate.index(after: colonIndex)...].first == " " {
                candidate = remainder
            }
        }

        // Strip OpenRouter-style trailing tag (e.g. ":free", ":beta", ":thinking").
        if let strippedTag = stripPattern(candidate, pattern: #":[A-Za-z0-9_-]+$"#), !strippedTag.isEmpty {
            candidate = strippedTag
        }

        // Strip parenthetical and bracketed qualifiers (e.g. "(20250514)", "(Preview)", "(Thinking)").
        candidate = candidate.replacingOccurrences(of: #"\s*\([^)]*\)"#, with: "", options: .regularExpression)
        candidate = candidate.replacingOccurrences(of: #"\s*\[[^\]]*\]"#, with: "", options: .regularExpression)
        candidate = collapseSpaces(candidate)

        // Repeatedly strip trailing date stamps and release qualifiers.
        let trailingPatterns = [
            #"[\s_-]+20\d{2}(?:[-_.]?\d{2}){1,2}$"#,
            #"[\s_-]+(?:0[1-9]|1[0-2])[-_](?:0[1-9]|[12]\d|3[01])$"#,
            #"[\s_-]+(?:preview|latest|exp|experimental|beta|alpha|stable)$"#
        ]
        var changed = true
        while changed {
            changed = false
            for pattern in trailingPatterns {
                if let next = stripPattern(candidate, pattern: pattern), next != candidate, !next.isEmpty {
                    candidate = next
                    changed = true
                }
            }
        }

        // Strip redundant vendor prefix before a distinctive model family name.
        candidate = replaceFirstGroup(
            candidate,
            pattern: #"^(?:anthropic|openai|google|meta|xai|alibaba|moonshotai|moonshot|zhipu|bytedance)[\s-]+([A-Za-z].+)$"#
        ) ?? candidate

        // Simplify Claude family names: "Claude 3.7 Sonnet" -> "Sonnet 3.7", "Claude Sonnet 4.6" -> "Sonnet 4.6".
        if let reordered = reorderClaudeVersionFamily(candidate) {
            candidate = reordered
        } else if let strippedClaude = replaceFirstGroup(candidate, pattern: #"^claude[\s-]+([A-Za-z].+)$"#) {
            candidate = strippedClaude
        }

        candidate = collapseSpaces(candidate)
        return candidate.isEmpty ? postSlash : candidate
    }

    private static func collapseSpaces(_ text: String) -> String {
        text.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func stripPattern(_ text: String, pattern: String) -> String? {
        let stripped = text.replacingOccurrences(
            of: pattern,
            with: "",
            options: [.regularExpression, .caseInsensitive]
        )
        return collapseSpaces(stripped)
    }

    private static func replaceFirstGroup(_ text: String, pattern: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
        let range = NSRange(text.startIndex..., in: text)
        guard let match = regex.firstMatch(in: text, options: [], range: range),
              match.numberOfRanges > 1,
              let groupRange = Range(match.range(at: 1), in: text) else {
            return nil
        }
        let result = String(text[groupRange]).trimmingCharacters(in: .whitespacesAndNewlines)
        return result.isEmpty ? nil : result
    }

    private static func reorderClaudeVersionFamily(_ text: String) -> String? {
        let pattern = #"^claude([\s-]+)(\d+(?:[.-]\d+)?)[\s-]+(opus|sonnet|haiku)(.*)$"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
        let range = NSRange(text.startIndex..., in: text)
        guard let match = regex.firstMatch(in: text, options: [], range: range),
              match.numberOfRanges > 4,
              let sepRange = Range(match.range(at: 1), in: text),
              let versionRange = Range(match.range(at: 2), in: text),
              let familyRange = Range(match.range(at: 3), in: text),
              let tailRange = Range(match.range(at: 4), in: text) else {
            return nil
        }
        let sep = text[sepRange].contains("-") && !text.contains(" ") ? "-" : " "
        let version = text[versionRange]
        let family = text[familyRange]
        let tail = text[tailRange]
        return "\(family)\(sep)\(version)\(tail)"
    }

    static func headerIdentity(_ input: ChatHeaderIdentityInput) -> ChatHeaderIdentityModel {
        let isZh = input.locale.language.languageCode?.identifier == "zh"
        let shortModel = shortModelName(input.modelParts?.name)
        let primaryText = shortModel ?? (isZh ? "默认模型" : "Default model")
        let trimmedTitle = input.conversationTitle?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let hasConversationTitle = !input.isDraft && !trimmedTitle.isEmpty
        let trimmedAgent = input.agentName.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedAgent = input.agentID?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        let normalizedDefaultRaw = input.defaultAgentID?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        let normalizedDefault = normalizedDefaultRaw.isEmpty ? "main" : normalizedDefaultRaw
        let isDefaultAgent = normalizedAgent.isEmpty || normalizedAgent == normalizedDefault
        let accessibilitySummary = [
            primaryText,
            hasConversationTitle ? trimmedTitle : nil,
            (!isDefaultAgent && !trimmedAgent.isEmpty) ? trimmedAgent : nil
        ]
            .compactMap { $0 }
            .joined(separator: "，")

        return ChatHeaderIdentityModel(
            primaryText: primaryText,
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

struct ChatHeaderBarLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard subviews.count == 3 else {
            return subviews.first?.sizeThatFits(proposal) ?? .zero
        }
        let leading = subviews[0].sizeThatFits(.unspecified)
        let trailing = subviews[2].sizeThatFits(.unspecified)
        let startSpace = leading.width > 0 ? leading.width + spacing : 0
        let endSpace = trailing.width > 0 ? trailing.width + spacing : 0
        let centerProposal: ProposedViewSize = if let totalWidth = proposal.width {
            ProposedViewSize(width: max(0, totalWidth - startSpace - endSpace), height: proposal.height)
        } else {
            .unspecified
        }
        let center = subviews[1].sizeThatFits(centerProposal)
        let width = proposal.width ?? (startSpace + center.width + endSpace)
        let height = max(leading.height, center.height, trailing.height)
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard subviews.count == 3 else { return }
        let leadingSize = subviews[0].sizeThatFits(.unspecified)
        let trailingSize = subviews[2].sizeThatFits(.unspecified)
        let startSpace = leadingSize.width > 0 ? leadingSize.width + spacing : 0
        let endSpace = trailingSize.width > 0 ? trailingSize.width + spacing : 0
        let availableCenter = max(0, bounds.width - startSpace - endSpace)
        let centerSize = subviews[1].sizeThatFits(ProposedViewSize(width: availableCenter, height: bounds.height))

        if leadingSize.width > 0 {
            subviews[0].place(
                at: CGPoint(x: bounds.minX, y: bounds.midY),
                anchor: .leading,
                proposal: ProposedViewSize(leadingSize)
            )
        }
        if trailingSize.width > 0 {
            subviews[2].place(
                at: CGPoint(x: bounds.maxX, y: bounds.midY),
                anchor: .trailing,
                proposal: ProposedViewSize(trailingSize)
            )
        }
        if centerSize.width > 0 {
            let clampedWidth = min(centerSize.width, availableCenter)
            let centeredX = bounds.minX + (bounds.width - clampedWidth) / 2
            let clampedX = min(max(centeredX, bounds.minX + startSpace), bounds.maxX - endSpace - clampedWidth)
            subviews[1].place(
                at: CGPoint(x: clampedX, y: bounds.midY),
                anchor: .leading,
                proposal: ProposedViewSize(width: clampedWidth, height: centerSize.height)
            )
        }
    }
}

struct ChatHeaderIdentityButton: View {
    let identity: ChatHeaderIdentityModel
    let action: () -> Void

    @Environment(\.mobileTheme) private var mobileTheme

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Text(verbatim: identity.primaryText)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary.opacity(0.75))
                    .fixedSize()
                    .accessibilityHidden(true)
            }
            .padding(.leading, 14)
            .padding(.trailing, 12)
            .frame(minHeight: 44)
            .contentShape(Capsule())
        }
        .buttonStyle(MobilePressStyle(radius: 22, restingBackground: mobileTheme.card))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: identity.accessibilitySummary))
        .accessibilityIdentifier("chat-header-identity")
    }
}

struct ChatContextStripButton: View {
    let model: ChatContextStripModel
    let action: () -> Void

    @Environment(\.mobileTheme) private var mobileTheme

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: model.icon)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .accessibilityHidden(true)
                if let projectTitle = model.projectTitle {
                    Text(verbatim: projectTitle)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                        .layoutPriority(model.taskText == nil ? 1 : 0.6)
                }
                if let taskText = model.taskText {
                    if model.projectTitle != nil {
                        Text(verbatim: "·")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary.opacity(0.65))
                            .accessibilityHidden(true)
                    }
                    if model.needsAttention || model.isTaskActive {
                        Circle()
                            .fill(model.needsAttention ? mobileTheme.onAttention : mobileTheme.action)
                            .frame(width: 6, height: 6)
                            .accessibilityHidden(true)
                    }
                    Text(verbatim: taskText)
                        .font(.caption.weight(model.needsAttention ? .medium : .regular))
                        .foregroundStyle(model.needsAttention ? mobileTheme.onAttention : mobileTheme.secondary)
                        .lineLimit(1)
                        .layoutPriority(1)
                } else if let environmentTag = model.environmentTag {
                    Text(verbatim: "·")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary.opacity(0.65))
                        .accessibilityHidden(true)
                    Text(verbatim: environmentTag)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                }
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(mobileTheme.secondary.opacity(0.65))
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 12).padding(.vertical, 5).frame(minHeight: 32).contentShape(Capsule())
        }
        .buttonStyle(MobilePressStyle(
            radius: 16,
            restingBackground: model.needsAttention ? mobileTheme.attention : mobileTheme.card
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
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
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
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 36)
                }
                .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(16), restingBackground: mobileTheme.card))
                .accessibilityIdentifier("chat-welcome-agent")

                Button(action: onSelectModel) {
                    HStack(spacing: 5) {
                        Image(systemName: "waveform")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(mobileTheme.secondary)
                            .accessibilityHidden(true)
                        Text(verbatim: modelLabel ?? (isZh ? "默认模型" : "Default model"))
                            .lineLimit(1)
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 36)
                }
                .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(16), restingBackground: mobileTheme.card))
                .accessibilityIdentifier("chat-welcome-model")

                Button(action: onSelectProject) {
                    HStack(spacing: 5) {
                        Image(systemName: projectTitle == nil ? "folder.badge.plus" : "folder")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(projectTitle == nil ? mobileTheme.secondary : mobileTheme.action)
                            .accessibilityHidden(true)
                        Text(verbatim: projectTitle ?? (isZh ? "关联项目" : "Project"))
                            .lineLimit(1)
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 36)
                }
                .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(16), restingBackground: mobileTheme.card))
                .accessibilityIdentifier("chat-welcome-project")
            }
            .padding(.horizontal, 4)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-draft-quick-actions")
    }
}
