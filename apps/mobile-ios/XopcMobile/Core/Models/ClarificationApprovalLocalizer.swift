import Foundation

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
        "Recursive file deletion outside standard build output": "递归删除常规构建目录以外的文件"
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
        "Attach media to current conversation": "向当前对话附加媒体文件"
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
        "Action contains prompt-injection text targeting the safety reviewer.": "操作内容包含针对安全审校的提示词注入。"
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
        "One-time location lookup without a second prompt on the phone. Open xopc on the phone afterward so this chat continues automatically. "
            + "Raw coordinates are never sent to the model.": "单次获取位置，无需在手机上二次确认。授权后请在手机上打开 xopc 以自动继续对话。原始坐标不会发送给模型。",
        "One-time location lookup without a second prompt on the phone. Raw coordinates are never sent to the model.": "单次获取位置，无需在手机上二次确认。原始坐标不会发送给模型。",
        "One-time location lookup; browser confirmation is still required on the target device. Raw coordinates are never sent to the model.": "单次获取位置，目标设备的浏览器仍需确认。原始坐标不会发送给模型。",
        "Confirm browser action": "确认浏览器操作",
        "Click": "点击",
        "Double click": "双击",
        "Submit (Enter)": "回车提交"
    ].merging(dangerousCommandReasonsZh) { current, _ in current }

    private static let highRiskCommandTargetPrefix = "⚠️ High-risk command — review carefully before approving"

    static func isZh(_ locale: Locale) -> Bool {
        locale.language.languageCode?.identifier == "zh" || locale.identifier.hasPrefix("zh")
    }

    static func operation(_ raw: String, isZh: Bool) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isZh, !trimmed.isEmpty else { return trimmed }
        if let exact = exactOperationsZh[trimmed] {
            return exact
        }

        if let tool = stripPrefix(trimmed, "Send external message via ") {
            return tool.isEmpty ? "发送外部消息" : "通过 \(tool) 发送外部消息"
        }
        if let target = stripPrefix(trimmed, "Edit file outside workspace: ") {
            let formatted: String = if let match = matchRegex(#"^(.*)\s+\(\+(\d+) more\)$"#, in: target) {
                "\(match[1])（另含 \(match[2]) 个）"
            } else {
                target
            }
            return "编辑工作区外的文件：\(formatted)"
        }
        if let path = stripPrefix(trimmed, "Blocked write to sensitive path: ") {
            return "已拦截敏感路径写入：\(path)"
        }
        return commandOrToolOperation(trimmed) ?? trimmed
    }

    private static func commandOrToolOperation(_ trimmed: String) -> String? {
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
        return nil
    }

    static func rationale(_ raw: String, isZh: Bool) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isZh, !trimmed.isEmpty else { return trimmed }
        return exactRationalesZh[trimmed] ?? trimmed
    }

    static func impact(_ raw: String, isZh: Bool) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isZh, !trimmed.isEmpty else { return trimmed }
        if let exact = exactImpactsZh[trimmed] {
            return exact
        }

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
        let nsRange = NSRange(value.startIndex ..< value.endIndex, in: value)
        guard let match = regex.firstMatch(in: value, options: [], range: nsRange) else { return nil }
        var groups: [String] = []
        groups.reserveCapacity(match.numberOfRanges)
        for index in 0 ..< match.numberOfRanges {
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
