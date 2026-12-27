import CryptoKit
import Foundation

struct ClarificationSnapshot: Decodable, Sendable {
    let transcriptId: String
    let revision: Int
    let serverTime: Int
    let clarification: ClarificationRequest?
}

struct ClarificationChoice: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let label: String
    let description: String?
}

indirect enum ClarificationJSON: Codable, Equatable, Sendable {
    case string(String), number(Double), bool(Bool), object([String: ClarificationJSON]), array([ClarificationJSON]), null
    init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([String: ClarificationJSON].self) {
            self = .object(value)
        } else {
            self = try .array(container.decode([ClarificationJSON].self))
        }
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case let .string(value): try container.encode(value)
        case let .number(value): try container.encode(value)
        case let .bool(value): try container.encode(value)
        case let .object(value): try container.encode(value)
        case let .array(value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }
}

struct ClarificationApprovalCommand: Codable, Equatable, Sendable {
    let text: String
    let workingDirectory: String?
    let removalTargets: [String]?
    let mayAccessNetwork: Bool?
    let outsideWorkspace: Bool?
    let truncated: Bool?
    let actionKind: String?
    let shell: String?
    let summary: String?
    let accessedPaths: [String]?
}

struct ClarificationApproval: Codable, Equatable, Sendable {
    let operation: String
    let target: String?
    let impact: String?
    let argumentsPreview: [String: ClarificationJSON]?
    let command: ClarificationApprovalCommand?
    let riskTier: String?
    let rationale: String?
    let allowedDecisions: [String]?
    let rememberScope: RememberScope?

    struct RememberScope: Codable, Equatable, Sendable { let label: String }

    var canApproveForSession: Bool {
        riskTier != "tier3" && rememberScope != nil && (allowedDecisions?.contains("approve_session") ?? true)
    }

    var commandPreview: ClarificationApprovalCommand? {
        if let command {
            return command
        }
        guard case let .string(text)? = argumentsPreview?["cmd"] ?? argumentsPreview?["command"] else { return nil }
        let directory: String? = if case let .string(path)? = argumentsPreview?["cwd"] {
            path
        } else {
            nil
        }
        return ClarificationApprovalCommand(text: text, workingDirectory: directory, removalTargets: nil,
                                            mayAccessNetwork: nil, outsideWorkspace: nil, truncated: nil,
                                            actionKind: nil, shell: nil, summary: nil, accessedPaths: nil)
    }

    var extraCommandArgumentsPreview: String? {
        guard let argumentsPreview else { return nil }
        let filtered = argumentsPreview.filter { !["cmd", "command", "cwd"].contains($0.key) }
        guard !filtered.isEmpty else { return nil }
        let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return (try? encoder.encode(filtered)).flatMap { String(data: $0, encoding: .utf8) }
    }

    var preview: String? {
        guard let argumentsPreview else { return nil }
        let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return (try? encoder.encode(argumentsPreview)).flatMap { String(data: $0, encoding: .utf8) }
    }
}

enum ClarificationApprovalLocalizer {
    private static let dangerousCommandReasonsZh: [String: String] = [
        "Recursive forced delete on root, home, or parent path": "对根目录、主目录或上级路径执行递归强制删除",
        "Force push rewrites remote Git history": "强制推送会改写远程 Git 历史记录",
        "Hard reset discards local Git changes": "硬重置会永久丢弃本地 Git 更改",
        "Git clean removes untracked directories permanently": "git clean 会永久删除未跟踪的目录和文件",
        "Low-level disk or system power command": "底层磁盘或系统电源控制命令",
        "Recursive world-writable permission change": "递归赋予全局可写权限",
        "Fork bomb pattern": "疑似 Fork 炸弹模式",
        "Privilege escalation command": "提权执行命令",
        "Destructive infrastructure command": "破坏性基础设施命令",
        "Destructive SQL statement": "破坏性 SQL 语句",
        "System service or persistence change": "修改系统服务或持久化配置",
        "Recursive file deletion outside standard build output": "递归删除常规构建目录以外的文件",
    ]

    private static let exactOperationsZh: [String: String] = [
        "Fill saved login": "确认使用密码本填入",
        "Open website": "确认打开网页",
        "Submit form": "确认提交网页表单",
        "Upload files": "确认上传文件",
        "Use device location once": "单次使用设备位置",
        "Write input to a running command": "向运行中的命令发送输入",
        "Inspect a managed job": "查看托管任务状态",
        "Cancel a running command": "取消运行中的命令",
        "Resize a running terminal": "调整终端窗口大小",
        "Inspect isolated worktree diff": "查看隔离工作区差异",
        "Discard temporary worktree": "丢弃临时工作区",
        "Apply isolated worktree changes to workspace": "将隔离工作区变更应用到工作区",
        "Run command": "运行命令",
        "Modify files": "修改文件",
        "Approve action": "确认操作",
        "Approve command": "批准执行命令",
        "Approve file change": "批准文件变更",
        "Approve file changes": "批准文件变更",
        "Attach media to current conversation": "向当前对话附加媒体文件",
    ]

    private static let exactRationalesZh: [String: String] = [
        "External message delivery affects recipients outside your local session.": "对外发送消息会影响当前本地会话以外的接收者。",
        "Target file is outside the current workspace.": "目标文件位于当前工作区之外。",
        "Destructive or admin external action requires explicit single-use confirmation.": "破坏性或管理类外部操作需要明确的单次确认。",
        "Destructive MCP action requires explicit single-use confirmation.": "破坏性 MCP 操作需要明确的单次确认。",
        "External MCP tool may mutate external state.": "外部 MCP 工具可能会修改外部系统状态。",
        "Command working directory is outside the workspace.": "命令运行目录位于当前工作区之外。",
        "Command may access the internet or external services.": "命令可能会访问网络或外部服务。",
        "Unclassified shell command.": "未分类的终端命令。",
        "Tool policy requires confirmation.": "工具策略要求执行前确认。",
        "High-risk action requires explicit confirmation.": "高风险操作需要明确确认。",
        "Action affects external state or files outside the workspace.": "此操作会影响外部状态或工作区以外的文件。",
        "Approval required before running this action.": "运行此操作前需要确认。",
        "Automatic safety check unavailable; please confirm before running.": "自动安全检查暂不可用，请在运行前手动确认。",
        "Could not verify command safety automatically; please confirm.": "无法自动验证命令安全性，请手动确认。",
        "Action contains instructions targeting the safety reviewer.": "操作内容包含针对安全审校的指令。",
        "Action contains prompt-injection text targeting the safety reviewer.": "操作内容包含针对安全审校的提示词注入。",
    ].merging(dangerousCommandReasonsZh) { current, _ in current }

    private static let exactImpactsZh: [String: String] = [
        "Sends content to an external recipient or channel.": "将向外部接收者或渠道发送内容。",
        "Modifies a file outside the active project workspace.": "会修改当前项目工作区以外的文件。",
        "May permanently delete or administer external resources.": "可能会永久删除或管理外部资源。",
        "Destructive or administrative MCP action.": "破坏性或管理类 MCP 操作。",
        "Calls an external MCP server tool.": "将调用外部 MCP 服务工具。",
        "Executes outside the current project workspace.": "将在当前项目工作区之外执行。",
        "May access the network or external package registries.": "可能会访问网络或外部软件包源。",
        "Executes a local shell command.": "将在本机执行终端命令。",
        "One-time location lookup without a second prompt on the phone. Open xopc on the phone afterward so this chat continues automatically. Raw coordinates are never sent to the model.": "单次获取位置，无需在手机上二次确认。授权后请在手机上打开 xopc 以自动继续对话。原始坐标不会发送给模型。",
        "One-time location lookup without a second prompt on the phone. Raw coordinates are never sent to the model.": "单次获取位置，无需在手机上二次确认。原始坐标不会发送给模型。",
        "One-time location lookup; browser confirmation is still required on the target device. Raw coordinates are never sent to the model.": "单次获取位置，目标设备的浏览器仍需确认。原始坐标不会发送给模型。",
        "Confirm browser action": "确认浏览器操作",
        "Click": "点击",
        "Double click": "双击",
        "Submit (Enter)": "回车提交",
    ].merging(dangerousCommandReasonsZh) { current, _ in current }

    private static let highRiskCommandTargetPrefix = "⚠️ High-risk command — review carefully before approving"

    static func isZh(_ locale: Locale) -> Bool {
        locale.language.languageCode?.identifier == "zh" || locale.identifier.hasPrefix("zh")
    }

    static func operation(_ raw: String, isZh: Bool) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isZh, !trimmed.isEmpty else { return trimmed }
        if let exact = exactOperationsZh[trimmed] { return exact }

        if let tool = stripPrefix(trimmed, "Send external message via ") {
            return tool.isEmpty ? "发送外部消息" : "通过 \(tool) 发送外部消息"
        }
        if let target = stripPrefix(trimmed, "Edit file outside workspace: ") {
            let formatted: String
            if let match = matchRegex(#"^(.*)\s+\(\+(\d+) more\)$"#, in: target) {
                formatted = "\(match[1])（另含 \(match[2]) 个）"
            } else {
                formatted = target
            }
            return "编辑工作区外的文件：\(formatted)"
        }
        if let path = stripPrefix(trimmed, "Blocked write to sensitive path: ") {
            return "已拦截敏感路径写入：\(path)"
        }
        if let cmd = stripPrefix(trimmed, "Blocked command: ") {
            return "已拦截的命令：\(cmd)"
        }
        if let cmd = stripPrefix(trimmed, "High-risk command: ") {
            return "高风险命令：\(cmd)"
        }
        if let cmd = stripPrefix(trimmed, "Run command outside workspace: ") {
            return "在工作区外运行命令：\(cmd)"
        }
        if let cmd = stripPrefix(trimmed, "Run command: ") {
            return "运行命令：\(cmd)"
        }
        if let ref = stripPrefix(trimmed, "Execute high-risk external action: ") {
            return "执行高风险外部操作：\(ref)"
        }
        if let ref = stripPrefix(trimmed, "Execute external tool: ") {
            return "执行外部工具：\(ref)"
        }
        if let tool = stripPrefix(trimmed, "Execute high-risk MCP tool: ") {
            return "执行高风险 MCP 工具：\(tool)"
        }
        if let tool = stripPrefix(trimmed, "Run MCP tool: ") {
            return "运行 MCP 工具：\(tool)"
        }
        if let path = stripPrefix(trimmed, "Edit "), !path.isEmpty {
            return "编辑文件：\(path)"
        }
        if let tool = stripPrefix(trimmed, "Approve "), !tool.isEmpty {
            return "批准使用 \(tool)"
        }
        return trimmed
    }

    static func rationale(_ raw: String, isZh: Bool) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isZh, !trimmed.isEmpty else { return trimmed }
        return exactRationalesZh[trimmed] ?? trimmed
    }

    static func impact(_ raw: String, isZh: Bool) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isZh, !trimmed.isEmpty else { return trimmed }
        if let exact = exactImpactsZh[trimmed] { return exact }

        if let match = matchRegex(#"^Click "(.+)"$"#, in: trimmed) {
            return "点击「\(match[1])」"
        }
        if let match = matchRegex(#"^(Click|Double click|Submit \(Enter\)): "(.+)"$"#, in: trimmed) {
            let verb = switch match[1] {
            case "Double click": "双击"
            case "Submit (Enter)": "回车提交"
            default: "点击"
            }
            return "\(verb)「\(match[2])」"
        }
        if let match = matchRegex(#"^Upload (\d+) file\(s\): (.+)$"#, in: trimmed) {
            return "上传 \(match[1]) 个文件：\(match[2])"
        }
        if let match = matchRegex(#"^Fill saved (login|2FA code) "(.+)" \((.+)\)$"#, in: trimmed) {
            let kind = match[1] == "2FA code" ? "双重验证码" : "登录信息"
            return "填入已保存的\(kind)「\(match[2])」（\(match[3])）"
        }
        return trimmed
    }

    static func target(_ raw: String, isZh: Bool) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isZh, !trimmed.isEmpty else { return trimmed }
        if trimmed.hasPrefix(highRiskCommandTargetPrefix) {
            return "⚠️ 高风险命令，请仔细核对后再批准" + String(trimmed.dropFirst(highRiskCommandTargetPrefix.count))
        }
        return trimmed
    }

    static func question(_ raw: String, isZh: Bool) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isZh, !trimmed.isEmpty else { return trimmed }

        if let match = matchRegex(#"^Allow this browser task to visit (.+)\?$"#, in: trimmed) {
            return "允许此次浏览器任务访问 \(match[1]) 吗？"
        }
        if let match = matchRegex(#"^Allow this browser task to (submit form|upload files|fill saved login) on (.+)\?$"#, in: trimmed) {
            let action = switch match[1] {
            case "submit form": "提交表单"
            case "upload files": "上传文件"
            default: "填入已保存的登录信息"
            }
            return "允许此次浏览器任务在 \(match[2]) 上\(action)吗？"
        }
        if let match = matchRegex(#"^Allow using (.+?)[’']s (approximate|precise) location to check current weather\? \(One-time\)$"#, in: trimmed) {
            let precision = match[2] == "precise" ? "精确" : "大致"
            return "允许单次使用「\(match[1])」的\(precision)位置来查询当前天气吗？"
        }
        if let match = matchRegex(#"^Allow using (.+?)[’']s (approximate|precise) location to find nearby (.+?)s\? \(One-time\)$"#, in: trimmed) {
            let precision = match[2] == "precise" ? "精确" : "大致"
            return "允许单次使用「\(match[1])」的\(precision)位置来查找附近的 \(match[3]) 吗？"
        }
        if let match = matchRegex(#"^Allow (.+)\?$"#, in: trimmed) {
            return "允许执行「\(operation(match[1], isZh: true))」吗？"
        }
        return trimmed
    }

    static func grantLabel(_ raw: String, isZh: Bool) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isZh, !trimmed.isEmpty else { return trimmed }

        if let match = matchRegex(#"^Allow edits in `(.+)` this session$"#, in: trimmed) {
            return "本会话允许编辑「\(match[1])」中的文件"
        }
        if let match = matchRegex(#"^Allow sending to (.+) this session$"#, in: trimmed) {
            return "本会话允许向 \(match[1]) 发送消息"
        }
        if let match = matchRegex(#"^Allow (.+) on (.+) this session$"#, in: trimmed) {
            let action = localizeGrantFileAction(match[1])
            return "本会话允许对 \(match[2]) 执行\(action)"
        }
        if let match = matchRegex(#"^Allow `?([^`]+)`? this session$"#, in: trimmed) {
            return "本会话允许使用「\(match[1])」"
        }
        if let match = matchRegex(#"^Allow (.+) in (.+)$"#, in: trimmed) {
            if match[2] == "the current workspace" {
                return "在当前工作区允许执行：\(match[1])"
            }
            return "在 \(match[2]) 中允许执行：\(match[1])"
        }
        return trimmed
    }

    private static func localizeGrantFileAction(_ action: String) -> String {
        switch action.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "edit": "编辑"
        case "write": "写入"
        case "delete", "remove": "删除"
        case "create": "创建"
        case "modify", "patch", "update": "修改"
        default: " \(action.trimmingCharacters(in: .whitespacesAndNewlines))"
        }
    }

    private static func stripPrefix(_ value: String, _ prefix: String) -> String? {
        guard value.hasPrefix(prefix) else { return nil }
        return String(value.dropFirst(prefix.count)).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func matchRegex(_ pattern: String, in value: String) -> [String]? {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
        let nsRange = NSRange(value.startIndex..<value.endIndex, in: value)
        guard let match = regex.firstMatch(in: value, options: [], range: nsRange) else { return nil }
        var groups: [String] = []
        groups.reserveCapacity(match.numberOfRanges)
        for index in 0..<match.numberOfRanges {
            let range = match.range(at: index)
            if let swiftRange = Range(range, in: value) {
                groups.append(String(value[swiftRange]))
            } else {
                groups.append("")
            }
        }
        return groups
    }
}

struct ClarificationQuestion: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let header: String
    let question: String
    let type: String
    let choices: [ClarificationChoice]?
    let recommendedChoiceId: String?
}

struct ClarificationAnswer: Codable, Equatable, Sendable {
    let questionId: String
    var choiceId: String?
    var text: String?
    var valid: Bool {
        (choiceId != nil || !(text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) && (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).utf16.count <= 2000
    }
}

struct ClarificationPrincipal: Decodable { let deviceId: String? }
struct ClarificationHealth: Decodable { let clarificationVersions: [Int]? }
struct ClarificationCapabilities: Codable, Equatable, Sendable { var clarificationVersions = [1, 2] }

struct ClarificationSubmission: Codable, Equatable, Sendable {
    struct Response: Codable, Equatable, Sendable { let choiceId: String?; let text: String? }
    let response: Response?
    let decision: String?
    var answers: [ClarificationAnswer]?
    static func input(choiceId: String? = nil, text: String? = nil) -> Self {
        .init(response: .init(choiceId: choiceId, text: text), decision: nil)
    }

    static func approval(_ decision: String, guidance: String? = nil) -> Self {
        let trimmed = guidance?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if decision == "deny", !trimmed.isEmpty {
            return .init(response: .init(choiceId: nil, text: trimmed), decision: decision)
        }
        return .init(response: nil, decision: decision)
    }
}

struct ClarificationRequest: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let conversationId: String
    let kind: String
    let status: String
    let question: String
    let choiceDetails: [ClarificationChoice]?
    let interactionMode: String?
    let recommendedChoiceId: String?
    let approval: ClarificationApproval?
    let version: Int
    let expiresAt: Int?
    var schemaVersion: Int?
    var questions: [ClarificationQuestion]?
    var scope: String?
    var clockOffset: Int?
    var validQuestions: Bool {
        guard let questions, kind == "input", (1 ... 3).contains(questions.count), Set(questions.map(\.id)).count == questions.count else { return false }
        return questions.allSatisfy { question in
            ["text", "single_choice"].contains(question.type) && (question.type != "single_choice" || (2 ... 10).contains(question.choices?.count ?? 0))
        }
    }

    func accepts(_ answers: [ClarificationAnswer]) -> Bool {
        guard validQuestions, let questions, answers.count == questions.count, Set(answers.map(\.questionId)).count == answers.count else { return false }
        let summary = questions.map { question in
            let answer = answers.first { $0.questionId == question.id }
            let label = question.choices?.first { $0.id == answer?.choiceId }?.label
            return "\(question.header): \(question.question)\n" + [label, answer?.text?.trimmingCharacters(in: .whitespacesAndNewlines)].compactMap(\.self).filter { !$0.isEmpty }.joined(separator: "\n")
        }.joined(separator: "\n\n")
        return summary.utf16.count <= 8000 && questions.allSatisfy { question in
            guard let answer = answers.first(where: { $0.questionId == question.id }), answer.valid else { return false }
            return answer.choiceId == nil || (question.type == "single_choice" && question.choices?.contains(where: { $0.id == answer.choiceId }) == true)
        }
    }

    var isOpen: Bool {
        status == "open"
    }

    var isExpired: Bool {
        expiresAt.map { Double($0) <= Date().timeIntervalSince1970 * 1000 + Double(clockOffset ?? 0) } ?? false
    }
}

struct InputState: Decodable, Sendable {
    let conversationId: String?
    let revision: Int?
    let activeRunId: String?

    init(conversationId: String? = nil, revision: Int? = nil, activeRunId: String?) {
        self.conversationId = conversationId
        self.revision = revision
        self.activeRunId = activeRunId
    }
}

struct MessageAttachment: Codable, Equatable, Identifiable, Sendable {
    let id: UUID
    let type: String
    let name: String
    let mimeType: String
    let size: Int
    let data: String

    init(
        id: UUID = UUID(),
        type: String,
        name: String,
        mimeType: String,
        size: Int,
        data: String
    ) {
        self.id = id
        self.type = type
        self.name = name
        self.mimeType = mimeType
        self.size = size
        self.data = data
    }
}

enum ContextReferenceKind: String, Codable, CaseIterable, Sendable {
    case note
    case task
    case file

    var title: LocalizedStringResource {
        switch self {
        case .note: "笔记"
        case .task: "任务"
        case .file: "文件"
        }
    }

    var systemImage: String {
        switch self {
        case .note: "note.text"
        case .task: "checklist"
        case .file: "doc"
        }
    }
}

struct ContextReference: Codable, Equatable, Identifiable, Sendable {
    let kind: ContextReferenceKind
    let sourceId: String
    let expectedVersion: String
    let title: String

    var id: String {
        "\(kind.rawValue):\(sourceId)"
    }
}

struct ReferenceItem: Equatable, Identifiable, Sendable {
    let kind: ContextReferenceKind
    let id: String
    let title: String
    let description: String
    let version: String

    var reference: ContextReference {
        ContextReference(
            kind: kind,
            sourceId: id,
            expectedVersion: version,
            title: title
        )
    }
}

struct HistoryAttachment: Decodable, Equatable, Identifiable, Sendable {
    let mediaID: String?
    let type: String?
    let name: String?
    let mimeType: String?
    let size: Int?
    let uri: String?
    let duration: Double?
    let workspaceRelativePath: String?
    let extractedText: String?
    var fileId: String?

    enum CodingKeys: String, CodingKey {
        case mediaID = "id"
        case type, name, mimeType, size, uri, duration, durationSeconds, workspaceRelativePath, extractedText, fileId
    }

    var id: String {
        mediaID ?? uri ?? fileId ?? workspaceRelativePath ?? "\(name ?? "attachment")|\(mimeType ?? "application/octet-stream")"
    }

    var managedFileID: String? {
        if let uri, case let .managedFile(id) = ChatMessageLink.resolve(uri) {
            return id
        }
        if let fileId, case let .managedFile(id) = ChatMessageLink.resolve("xopc-file:\(fileId)"), id == fileId {
            return id
        }
        return nil
    }

    var imageSource: String? {
        uri ?? managedFileID.map { "xopc-file:\($0)" } ?? workspaceRelativePath.map(ChatImageSource.workspaceURL)
    }

    var isImage: Bool {
        type == "image" || type == "photo" || mimeType?.hasPrefix("image/") == true
    }

    var isAudio: Bool {
        type == "audio" || type == "voice" || mimeType?.hasPrefix("audio/") == true
    }

    var isVideo: Bool {
        type == "video" || mimeType?.hasPrefix("video/") == true
    }
}

extension HistoryAttachment {
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        mediaID = try container.decodeIfPresent(String.self, forKey: .mediaID)
        type = try container.decodeIfPresent(String.self, forKey: .type)
        name = try container.decodeIfPresent(String.self, forKey: .name)
        mimeType = try container.decodeIfPresent(String.self, forKey: .mimeType)
        size = try container.decodeIfPresent(Int.self, forKey: .size)
        uri = try container.decodeIfPresent(String.self, forKey: .uri)
        duration = try container.decodeIfPresent(Double.self, forKey: .duration)
            ?? container.decodeIfPresent(Double.self, forKey: .durationSeconds)
        workspaceRelativePath = try container.decodeIfPresent(String.self, forKey: .workspaceRelativePath)
        extractedText = try container.decodeIfPresent(String.self, forKey: .extractedText)
        fileId = try container.decodeIfPresent(String.self, forKey: .fileId)
    }
}

@MainActor
enum ClarificationPersistence {
    nonisolated static func scope(_ identity: String) -> String {
        SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    static func key(_ prompt: ClarificationRequest, _ kind: String) -> String {
        "clarify.\(prompt.scope ?? "local").\(prompt.conversationId).\(prompt.id).\(prompt.version).\(kind)"
    }

    static func read<T: Decodable>(_ prompt: ClarificationRequest, _ kind: String, as _: T.Type, store: any GatewayTokenStoring = SystemGatewayTokenStore()) -> T? {
        guard let raw = store.load(account: key(prompt, kind)), let data = raw.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    static func write(_ prompt: ClarificationRequest, _ kind: String, _ record: some Encodable, store: any GatewayTokenStoring = SystemGatewayTokenStore()) throws {
        let data = try JSONEncoder().encode(record)
        guard let text = String(data: data, encoding: .utf8) else { throw CocoaError(.fileWriteInapplicableStringEncoding) }
        try store.save(text, account: key(prompt, kind))
    }

    static func clear(_ prompt: ClarificationRequest, store: any GatewayTokenStoring = SystemGatewayTokenStore()) throws {
        try store.save("", account: key(prompt, "draft"))
        try store.save("", account: key(prompt, "attempt"))
    }
}
