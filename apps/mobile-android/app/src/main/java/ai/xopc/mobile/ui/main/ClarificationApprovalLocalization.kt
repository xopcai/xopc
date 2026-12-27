package ai.xopc.mobile.ui.main

private val DANGEROUS_COMMAND_REASONS_ZH = mapOf(
  "Recursive forced delete on root, home, or parent path" to "对根目录、主目录或上级路径执行递归强制删除",
  "Force push rewrites remote Git history" to "强制推送会改写远程 Git 历史记录",
  "Hard reset discards local Git changes" to "硬重置会永久丢弃本地 Git 更改",
  "Git clean removes untracked directories permanently" to "git clean 会永久删除未跟踪的目录和文件",
  "Low-level disk or system power command" to "底层磁盘或系统电源控制命令",
  "Recursive world-writable permission change" to "递归赋予全局可写权限",
  "Fork bomb pattern" to "疑似 Fork 炸弹模式",
  "Privilege escalation command" to "提权执行命令",
  "Destructive infrastructure command" to "破坏性基础设施命令",
  "Destructive SQL statement" to "破坏性 SQL 语句",
  "System service or persistence change" to "修改系统服务或持久化配置",
  "Recursive file deletion outside standard build output" to "递归删除常规构建目录以外的文件",
)

private val EXACT_OPERATIONS_ZH = mapOf(
  "Fill saved login" to "确认使用密码本填入",
  "Open website" to "确认打开网页",
  "Submit form" to "确认提交网页表单",
  "Upload files" to "确认上传文件",
  "Use device location once" to "单次使用设备位置",
  "Write input to a running command" to "向运行中的命令发送输入",
  "Inspect a managed job" to "查看托管任务状态",
  "Cancel a running command" to "取消运行中的命令",
  "Resize a running terminal" to "调整终端窗口大小",
  "Inspect isolated worktree diff" to "查看隔离工作区差异",
  "Discard temporary worktree" to "丢弃临时工作区",
  "Apply isolated worktree changes to workspace" to "将隔离工作区变更应用到工作区",
  "Run command" to "运行命令",
  "Modify files" to "修改文件",
  "Approve action" to "确认操作",
  "Approve command" to "批准执行命令",
  "Approve file change" to "批准文件变更",
  "Approve file changes" to "批准文件变更",
  "Attach media to current conversation" to "向当前对话附加媒体文件",
)

private val EXACT_RATIONALES_ZH = mapOf(
  "External message delivery affects recipients outside your local session." to "对外发送消息会影响当前本地会话以外的接收者。",
  "Target file is outside the current workspace." to "目标文件位于当前工作区之外。",
  "Destructive or admin external action requires explicit single-use confirmation." to "破坏性或管理类外部操作需要明确的单次确认。",
  "Destructive MCP action requires explicit single-use confirmation." to "破坏性 MCP 操作需要明确的单次确认。",
  "External MCP tool may mutate external state." to "外部 MCP 工具可能会修改外部系统状态。",
  "Command working directory is outside the workspace." to "命令运行目录位于当前工作区之外。",
  "Command may access the internet or external services." to "命令可能会访问网络或外部服务。",
  "Unclassified shell command." to "未分类的终端命令。",
  "Tool policy requires confirmation." to "工具策略要求执行前确认。",
  "High-risk action requires explicit confirmation." to "高风险操作需要明确确认。",
  "Action affects external state or files outside the workspace." to "此操作会影响外部状态或工作区以外的文件。",
  "Approval required before running this action." to "运行此操作前需要确认。",
  "Automatic safety check unavailable; please confirm before running." to "自动安全检查暂不可用，请在运行前手动确认。",
  "Could not verify command safety automatically; please confirm." to "无法自动验证命令安全性，请手动确认。",
  "Action contains instructions targeting the safety reviewer." to "操作内容包含针对安全审校的指令。",
  "Action contains prompt-injection text targeting the safety reviewer." to "操作内容包含针对安全审校的提示词注入。",
) + DANGEROUS_COMMAND_REASONS_ZH

private val EXACT_IMPACTS_ZH = mapOf(
  "Sends content to an external recipient or channel." to "将向外部接收者或渠道发送内容。",
  "Modifies a file outside the active project workspace." to "会修改当前项目工作区以外的文件。",
  "May permanently delete or administer external resources." to "可能会永久删除或管理外部资源。",
  "Destructive or administrative MCP action." to "破坏性或管理类 MCP 操作。",
  "Calls an external MCP server tool." to "将调用外部 MCP 服务工具。",
  "Executes outside the current project workspace." to "将在当前项目工作区之外执行。",
  "May access the network or external package registries." to "可能会访问网络或外部软件包源。",
  "Executes a local shell command." to "将在本机执行终端命令。",
  "One-time location lookup without a second prompt on the phone. Open xopc on the phone afterward so this chat continues automatically. Raw coordinates are never sent to the model." to "单次获取位置，无需在手机上二次确认。授权后请在手机上打开 xopc 以自动继续对话。原始坐标不会发送给模型。",
  "One-time location lookup without a second prompt on the phone. Raw coordinates are never sent to the model." to "单次获取位置，无需在手机上二次确认。原始坐标不会发送给模型。",
  "One-time location lookup; browser confirmation is still required on the target device. Raw coordinates are never sent to the model." to "单次获取位置，目标设备的浏览器仍需确认。原始坐标不会发送给模型。",
  "Confirm browser action" to "确认浏览器操作",
  "Click" to "点击",
  "Double click" to "双击",
  "Submit (Enter)" to "回车提交",
) + DANGEROUS_COMMAND_REASONS_ZH

private val OUTSIDE_MORE_SUFFIX_REGEX = Regex("""^(.*)\s+\(\+(\d+) more\)$""")
private val CLICK_IMPACT_REGEX = Regex("""^Click "(.+)"$""")
private val INTERACTION_IMPACT_REGEX = Regex("""^(Click|Double click|Submit \(Enter\)): "(.+)"$""")
private val UPLOAD_IMPACT_REGEX = Regex("""^Upload (\d+) file\(s\): (.+)$""")
private val VAULT_FILL_IMPACT_REGEX = Regex("""^Fill saved (login|2FA code) "(.+)" \((.+)\)$""")
private val BROWSER_VISIT_QUESTION_REGEX = Regex("""^Allow this browser task to visit (.+)\?$""")
private val BROWSER_ACTION_QUESTION_REGEX = Regex("""^Allow this browser task to (submit form|upload files|fill saved login) on (.+)\?$""")
private val LOCATION_WEATHER_QUESTION_REGEX = Regex("""^Allow using (.+?)[’']s (approximate|precise) location to check current weather\? \(One-time\)$""")
private val LOCATION_NEARBY_QUESTION_REGEX = Regex("""^Allow using (.+?)[’']s (approximate|precise) location to find nearby (.+?)s\? \(One-time\)$""")
private val ALLOW_OPERATION_QUESTION_REGEX = Regex("""^Allow (.+)\?$""")
private val GRANT_EDITS_REGEX = Regex("""^Allow edits in `(.+)` this session$""")
private val GRANT_SENDING_REGEX = Regex("""^Allow sending to (.+) this session$""")
private val GRANT_FILE_ACTION_REGEX = Regex("""^Allow (.+) on (.+) this session$""")
private val GRANT_TOOL_REGEX = Regex("""^Allow `?([^`]+)`? this session$""")
private val GRANT_EXEC_REGEX = Regex("""^Allow (.+) in (.+)$""")

private const val HIGH_RISK_COMMAND_TARGET_PREFIX = "⚠️ High-risk command — review carefully before approving"

internal fun localizeApprovalOperation(raw: String, isZh: Boolean): String {
  val trimmed = raw.trim()
  if (!isZh || trimmed.isEmpty()) return trimmed
  EXACT_OPERATIONS_ZH[trimmed]?.let { return it }

  return when {
    trimmed.startsWith("Send external message via ") -> {
      val tool = trimmed.removePrefix("Send external message via ").trim()
      if (tool.isNotEmpty()) "通过 $tool 发送外部消息" else "发送外部消息"
    }
    trimmed.startsWith("Edit file outside workspace: ") -> {
      val target = trimmed.removePrefix("Edit file outside workspace: ").trim()
      val formattedTarget = OUTSIDE_MORE_SUFFIX_REGEX.matchEntire(target)?.let { match ->
        "${match.groupValues[1]}（另含 ${match.groupValues[2]} 个）"
      } ?: target
      "编辑工作区外的文件：$formattedTarget"
    }
    trimmed.startsWith("Blocked write to sensitive path: ") ->
      "已拦截敏感路径写入：${trimmed.removePrefix("Blocked write to sensitive path: ").trim()}"
    trimmed.startsWith("Blocked command: ") ->
      "已拦截的命令：${trimmed.removePrefix("Blocked command: ").trim()}"
    trimmed.startsWith("High-risk command: ") ->
      "高风险命令：${trimmed.removePrefix("High-risk command: ").trim()}"
    trimmed.startsWith("Run command outside workspace: ") ->
      "在工作区外运行命令：${trimmed.removePrefix("Run command outside workspace: ").trim()}"
    trimmed.startsWith("Run command: ") ->
      "运行命令：${trimmed.removePrefix("Run command: ").trim()}"
    trimmed.startsWith("Execute high-risk external action: ") ->
      "执行高风险外部操作：${trimmed.removePrefix("Execute high-risk external action: ").trim()}"
    trimmed.startsWith("Execute external tool: ") ->
      "执行外部工具：${trimmed.removePrefix("Execute external tool: ").trim()}"
    trimmed.startsWith("Execute high-risk MCP tool: ") ->
      "执行高风险 MCP 工具：${trimmed.removePrefix("Execute high-risk MCP tool: ").trim()}"
    trimmed.startsWith("Run MCP tool: ") ->
      "运行 MCP 工具：${trimmed.removePrefix("Run MCP tool: ").trim()}"
    trimmed.startsWith("Edit ") && trimmed.length > 5 ->
      "编辑文件：${trimmed.removePrefix("Edit ").trim()}"
    trimmed.startsWith("Approve ") && trimmed.length > 8 ->
      "批准使用 ${trimmed.removePrefix("Approve ").trim()}"
    else -> trimmed
  }
}

internal fun localizeApprovalRationale(raw: String, isZh: Boolean): String {
  val trimmed = raw.trim()
  if (!isZh || trimmed.isEmpty()) return trimmed
  return EXACT_RATIONALES_ZH[trimmed] ?: trimmed
}

internal fun localizeApprovalImpact(raw: String, isZh: Boolean): String {
  val trimmed = raw.trim()
  if (!isZh || trimmed.isEmpty()) return trimmed
  EXACT_IMPACTS_ZH[trimmed]?.let { return it }

  CLICK_IMPACT_REGEX.matchEntire(trimmed)?.let { match ->
    return "点击「${match.groupValues[1]}」"
  }
  INTERACTION_IMPACT_REGEX.matchEntire(trimmed)?.let { match ->
    val verb = when (match.groupValues[1]) {
      "Double click" -> "双击"
      "Submit (Enter)" -> "回车提交"
      else -> "点击"
    }
    return "${verb}「${match.groupValues[2]}」"
  }
  UPLOAD_IMPACT_REGEX.matchEntire(trimmed)?.let { match ->
    return "上传 ${match.groupValues[1]} 个文件：${match.groupValues[2]}"
  }
  VAULT_FILL_IMPACT_REGEX.matchEntire(trimmed)?.let { match ->
    val kind = if (match.groupValues[1] == "2FA code") "双重验证码" else "登录信息"
    return "填入已保存的${kind}「${match.groupValues[2]}」（${match.groupValues[3]}）"
  }
  return trimmed
}

internal fun localizeApprovalTarget(raw: String, isZh: Boolean): String {
  val trimmed = raw.trim()
  if (!isZh || trimmed.isEmpty()) return trimmed
  return if (trimmed.startsWith(HIGH_RISK_COMMAND_TARGET_PREFIX)) {
    trimmed.replaceFirst(HIGH_RISK_COMMAND_TARGET_PREFIX, "⚠️ 高风险命令，请仔细核对后再批准")
  } else {
    trimmed
  }
}

internal fun localizeApprovalQuestion(raw: String, isZh: Boolean): String {
  val trimmed = raw.trim()
  if (!isZh || trimmed.isEmpty()) return trimmed

  BROWSER_VISIT_QUESTION_REGEX.matchEntire(trimmed)?.let { match ->
    return "允许此次浏览器任务访问 ${match.groupValues[1]} 吗？"
  }
  BROWSER_ACTION_QUESTION_REGEX.matchEntire(trimmed)?.let { match ->
    val host = match.groupValues[2]
    val action = when (match.groupValues[1]) {
      "submit form" -> "提交表单"
      "upload files" -> "上传文件"
      else -> "填入已保存的登录信息"
    }
    return "允许此次浏览器任务在 $host 上${action}吗？"
  }
  LOCATION_WEATHER_QUESTION_REGEX.matchEntire(trimmed)?.let { match ->
    val precision = if (match.groupValues[2] == "precise") "精确" else "大致"
    return "允许单次使用「${match.groupValues[1]}」的${precision}位置来查询当前天气吗？"
  }
  LOCATION_NEARBY_QUESTION_REGEX.matchEntire(trimmed)?.let { match ->
    val precision = if (match.groupValues[2] == "precise") "精确" else "大致"
    return "允许单次使用「${match.groupValues[1]}」的${precision}位置来查找附近的 ${match.groupValues[3]} 吗？"
  }
  ALLOW_OPERATION_QUESTION_REGEX.matchEntire(trimmed)?.let { match ->
    val op = localizeApprovalOperation(match.groupValues[1], isZh = true)
    return "允许执行「$op」吗？"
  }
  return trimmed
}

internal fun localizeApprovalGrantLabel(raw: String, isZh: Boolean): String {
  val trimmed = raw.trim()
  if (!isZh || trimmed.isEmpty()) return trimmed

  GRANT_EDITS_REGEX.matchEntire(trimmed)?.let { match ->
    return "本会话允许编辑「${match.groupValues[1]}」中的文件"
  }
  GRANT_SENDING_REGEX.matchEntire(trimmed)?.let { match ->
    return "本会话允许向 ${match.groupValues[1]} 发送消息"
  }
  GRANT_FILE_ACTION_REGEX.matchEntire(trimmed)?.let { match ->
    val action = localizeGrantFileAction(match.groupValues[1])
    return "本会话允许对 ${match.groupValues[2]} 执行${action}"
  }
  GRANT_TOOL_REGEX.matchEntire(trimmed)?.let { match ->
    return "本会话允许使用「${match.groupValues[1]}」"
  }
  GRANT_EXEC_REGEX.matchEntire(trimmed)?.let { match ->
    val cmd = match.groupValues[1]
    val dir = match.groupValues[2]
    return if (dir == "the current workspace") {
      "在当前工作区允许执行：$cmd"
    } else {
      "在 $dir 中允许执行：$cmd"
    }
  }
  return trimmed
}

private fun localizeGrantFileAction(action: String): String = when (action.trim().lowercase()) {
  "edit" -> "编辑"
  "write" -> "写入"
  "delete", "remove" -> "删除"
  "create" -> "创建"
  "modify", "patch", "update" -> "修改"
  else -> " ${action.trim()}"
}
