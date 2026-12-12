import Foundation

struct AssistantAmbientStatus: Equatable, Sendable {
    let emoji: String
    let labelKey: String
}

struct LiveToolActivity: Equatable, Identifiable, Sendable {
    let id: String
    let toolName: String
    let category: String?
    let action: String?
    var status: String
}

enum AssistantLiveActivityClassifier {
    static func normalizedToolID(_ name: String) -> String {
        let lower = name.trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .replacingOccurrences(of: "-", with: "_")
        let afterDoubleUnderscore = lower.components(separatedBy: "__").last ?? lower
        return afterDoubleUnderscore.components(separatedBy: ".").last ?? afterDoubleUnderscore
    }

    private static func isInternalDiscoveryTool(_ id: String) -> Bool {
        ["tool_search", "tool_manual", "skill_view"].contains(id)
    }

    /// Muse Layer-1 calm, non-technical ambient cue for Assistant (Ada) chat while a tool is actively running.
    static func assistantAmbientStatus(for tool: LiveToolActivity?) -> AssistantAmbientStatus? {
        guard let tool else { return nil }
        let id = normalizedToolID(tool.toolName)
        if isInternalDiscoveryTool(id) {
            return nil
        }
        if let ambient = ambientStatus(forToolID: id) {
            return ambient
        }
        let category = tool.category?.lowercased() ?? ""
        let action = tool.action?.lowercased() ?? ""
        if category == "memory" || id.contains("memory") || id.contains("recall") {
            return .init(emoji: "💭", labelKey: "正在回忆相关背景…")
        }
        if (category == "web" && action == "search") || id.contains("web_search") || id == "search_web" {
            return .init(emoji: "🔍", labelKey: "正在查资料…")
        }
        if category == "web" || category == "navigation" || ["web_fetch", "web_extract", "open_url"].contains(id) {
            return .init(emoji: "🌐", labelKey: "正在看网页…")
        }
        if (category == "file" && (action == "read" || action == "list")) || category == "code"
            || ["read_file", "read_media", "list_dir", "grep", "find", "glob"].contains(id) || id.contains("search")
        {
            return .init(emoji: "📄", labelKey: "正在查看资料…")
        }
        if category == "file" || ["write_file", "edit_file", "apply_patch"].contains(id) {
            return .init(emoji: "✏️", labelKey: "正在整理内容…")
        }
        if category == "command" || ["exec_command", "run_command", "bash", "shell"].contains(id) {
            return .init(emoji: "⚙️", labelKey: "正在处理中…")
        }
        return nil
    }

    private static func ambientStatus(forToolID id: String) -> AssistantAmbientStatus? {
        switch id {
        case "computer_use": .init(emoji: "💻", labelKey: "正在操作电脑…")
        case "browser_use": .init(emoji: "🌐", labelKey: "正在浏览网页…")
        case "image_generate", "image_generation": .init(emoji: "🎨", labelKey: "正在绘制图片…")
        case "music_generation": .init(emoji: "🎵", labelKey: "正在创作音乐…")
        case "video_draft", "video_generation": .init(emoji: "🎬", labelKey: "正在制作视频…")
        case "delegate_task": .init(emoji: "📋", labelKey: "正在安排任务…")
        default: nil
        }
    }

    /// Muse Layer-2 compact live status verb for ordinary (work) agents.
    static func agentStatusKey(phase: String, runningTool: LiveToolActivity?) -> String {
        if let tool = runningTool {
            let id = normalizedToolID(tool.toolName)
            if isInternalDiscoveryTool(id) {
                return "正在准备工具…"
            }
            if let status = agentStatus(forToolID: id) {
                return status
            }
            return categorizedAgentStatus(tool, id: id)
        }
        switch phase {
        case "responding": return "正在整理回复…"
        case "retrying": return "正在重试模型…"
        default: return "正在思考…"
        }
    }

    private static func agentStatus(forToolID id: String) -> String? {
        switch id {
        case "computer_use": "正在操作电脑…"
        case "browser_use": "正在浏览网页…"
        case "image_generate", "image_generation": "正在生成图片…"
        case "music_generation": "正在生成音乐…"
        case "video_draft", "video_generation": "正在生成视频…"
        case "delegate_task": "正在委派任务…"
        default: nil
        }
    }

    private static func categorizedAgentStatus(_ tool: LiveToolActivity, id: String) -> String {
        let category = tool.category?.lowercased() ?? ""
        let action = tool.action?.lowercased() ?? ""
        if category == "memory" || id.contains("memory") || id.contains("recall") {
            return "正在检索记忆…"
        }
        if (category == "web" && action == "search") || id.contains("web_search") || id == "search_web" {
            return "正在搜索资料…"
        }
        if category == "web" || category == "navigation" || ["web_fetch", "web_extract", "open_url"].contains(id) {
            return "正在查看网页…"
        }
        if category == "code" {
            return "正在搜索代码…"
        }
        if (category == "file" && (action == "read" || action == "list"))
            || ["read_file", "read_media", "list_dir"].contains(id)
        {
            return "正在读取文件…"
        }
        if category == "file" || ["write_file", "edit_file", "apply_patch"].contains(id) {
            return "正在修改文件…"
        }
        if category == "command" || ["exec_command", "run_command", "bash", "shell"].contains(id) {
            return "正在运行命令…"
        }
        if category == "planning" || id == "update_plan" {
            return "正在更新计划…"
        }
        if id.contains("search") {
            return "正在搜索资料…"
        }
        return "正在使用工具…"
    }
}

struct AssistantRunProgress: Equatable {
    var runID: String?
    var stages: [ExecutionActivityItem] = []
    var activeTools: [LiveToolActivity] = []
    var phase: String = "thinking"
    var liveStatus: RunLiveExecutionStatus?
    var textSurface: String?
    var status: String?

    var terminalStatus: String? {
        status.flatMap { ["error", "cancelled", "suspended"].contains($0) ? $0 : nil }
    }

    var runningTool: LiveToolActivity? {
        activeTools.last { $0.status == "running" }
    }

    var completedToolCount: Int {
        activeTools.filter { $0.status != "running" }.count
    }

    var assistantAmbientStatus: AssistantAmbientStatus? {
        AssistantLiveActivityClassifier.assistantAmbientStatus(for: runningTool)
    }

    var agentStatusKey: String {
        AssistantLiveActivityClassifier.agentStatusKey(phase: phase, runningTool: runningTool)
    }

    /// Resolves ordered human-readable marquee lines for the current active run.
    func liveDisplayLines(isAssistant: Bool, locale: Locale) -> [String] {
        var candidates: [String] = []
        if let liveStatus {
            let ambient = liveStatus.ambientText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let primary = isAssistant ? (ambient.isEmpty ? liveStatus.text : ambient) : liveStatus.text
            let cleanedPrimary = primary.trimmingCharacters(in: .whitespacesAndNewlines)
            if !cleanedPrimary.isEmpty {
                candidates.append(cleanedPrimary)
            }
            let hints = isAssistant ? (liveStatus.ambientHints ?? []) : (liveStatus.carouselHints ?? [])
            for hint in hints {
                let cleaned = hint.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleaned.isEmpty {
                    candidates.append(cleaned)
                }
            }
        }
        if candidates.isEmpty {
            let fallbackKey: String = if isAssistant {
                assistantAmbientStatus?.labelKey ?? "正在思考…"
            } else {
                agentStatusKey
            }
            let resolved = AppLocalization.string(fallbackKey, locale: locale)
                .trimmingCharacters(in: CharacterSet(charactersIn: "….").union(.whitespacesAndNewlines))
            if !resolved.isEmpty {
                candidates.append(resolved)
            }
        }
        var seen = Set<String>()
        return candidates.filter { line in
            let key = line.lowercased()
            return seen.insert(key).inserted
        }
    }

    mutating func begin(_ id: String) {
        if runID != id {
            self = Self(runID: id)
        }
    }

    mutating func apply(_ event: RunStreamEvent) {
        updatePresentation(from: event)
        switch event.name {
        case "run_start", "thinking_delta":
            if runningTool == nil {
                phase = "thinking"
            }
        case "tool_start":
            startTool(event)
        case "tool_end":
            finishTool(event)
        case "progress":
            if event.stage == "model_retry" || event.stage == "model_fallback" {
                phase = "retrying"
            }
        case "assistant_delta" where event.delta?.isEmpty == false && runningTool == nil:
            phase = "responding"
        case "run_end", "error":
            finishRunningTools(event)
        default:
            break
        }
    }

    private mutating func updatePresentation(from event: RunStreamEvent) {
        if let surface = event.textSurface, !surface.isEmpty {
            textSurface = surface
        }
        if let incomingStatus = event.liveStatus, liveStatus == nil || incomingStatus.seq >= (liveStatus?.seq ?? 0) {
            liveStatus = incomingStatus
        }
    }

    private mutating func startTool(_ event: RunStreamEvent) {
        let callID = event.toolCallId ?? (event.toolName != nil ? "event:\(event.sequence)" : nil)
        if let callID, let toolName = event.toolName, !toolName.isEmpty {
            if let index = activeTools.firstIndex(where: { $0.id == callID }) {
                activeTools[index].status = "running"
            } else {
                activeTools.append(.init(
                    id: callID,
                    toolName: toolName,
                    category: event.toolActivity?.category,
                    action: event.toolActivity?.action,
                    status: "running"
                ))
                if activeTools.count > 100 {
                    activeTools.removeFirst(activeTools.count - 100)
                }
            }
            phase = "tool"
        }
    }

    private mutating func finishTool(_ event: RunStreamEvent) {
        let nextStatus = event.status == "error" ? "error" : "done"
        if let callID = event.toolCallId,
           let index = activeTools.firstIndex(where: { $0.id == callID })
        {
            activeTools[index].status = nextStatus
        } else if let index = activeTools.lastIndex(where: { $0.status == "running" }) {
            activeTools[index].status = nextStatus
        }
        phase = runningTool != nil ? "tool" : "thinking"
    }

    private mutating func finishRunningTools(_ event: RunStreamEvent) {
        for index in activeTools.indices where activeTools[index].status == "running" {
            activeTools[index].status = event.name == "error" ? "error" : "done"
        }
    }

    mutating func record(id: String, text: String) {
        let title = String(text.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(160))
        guard !title.isEmpty, !stages.contains(where: { $0.id == id }) else { return }
        stages.append(.init(id: id, title: title, status: "done"))
    }

    mutating func restore(_ messages: [WireMessage]) {
        guard let runID else { return }
        let live = stages
        stages = []
        for message in messages where message.role == "assistant" && message.turnId == runID {
            guard let id = message.id ?? message.messageId,
                  case let .blocks(blocks) = message.rawContent ?? message.content else { continue }
            for block in blocks where block.type == "text" && block.presentation == "narration" {
                record(id: block.segmentId ?? id, text: block.text ?? "")
            }
        }
        for stage in live {
            record(id: stage.id, text: stage.title)
        }
    }

    func visibleStages(answerStarted: Bool) -> [ExecutionActivityItem] {
        if status == "success" || status == "completed" || (answerStarted && terminalStatus == nil) {
            return []
        }
        return stages
    }
}

extension AssistantState {
    static func activity(_ event: RunStreamEvent, label: String?, items: [ExecutionActivityItem])
        -> (label: String?, items: [ExecutionActivityItem])
    {
        var label = label
        var items = items
        func append(id: String, title: String) {
            guard !items.contains(where: { $0.id == id }) else { return }
            items.append(.init(id: id, title: title, status: "running"))
        }
        switch event.name {
        case "thinking_delta":
            label = AppLocalization.resolve("正在思考")
            append(id: "thinking", title: AppLocalization.resolve("分析问题"))
        case "tool_start":
            let title = event.toolName.map { AppLocalization.resolve("正在使用 \($0)") }
                ?? AppLocalization.resolve("正在使用工具")
            label = title
            append(id: "event:\(event.sequence)", title: title)
        case "tool_end":
            if let index = items.lastIndex(where: { $0.status == "running" }) {
                items[index].status = event.status == "error" ? "error" : "done"
            }
            label = AppLocalization.resolve(event.status == "error" ? "工具执行失败" : "继续处理")
        case "progress":
            label = event.stage ?? event.errorMessage ?? AppLocalization.resolve("正在处理")
        case "assistant_delta":
            label = AppLocalization.resolve("正在回答")
        case "run_end":
            label = nil
        default:
            break
        }
        return (label, items)
    }
}
