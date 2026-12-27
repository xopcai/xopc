const HIGH_RISK_COMMAND_TARGET_PREFIX = '⚠️ High-risk command — review carefully before approving';

function localizeDangerousCommandReason(trimmed: string): string | undefined {
  switch (trimmed) {
    case 'Recursive forced delete on root, home, or parent path':
      return '对根目录、主目录或上级路径执行递归强制删除';
    case 'Force push rewrites remote Git history':
      return '强制推送会改写远程 Git 历史记录';
    case 'Hard reset discards local Git changes':
      return '硬重置会永久丢弃本地 Git 更改';
    case 'Git clean removes untracked directories permanently':
      return 'git clean 会永久删除未跟踪的目录和文件';
    case 'Low-level disk or system power command':
      return '底层磁盘或系统电源控制命令';
    case 'Recursive world-writable permission change':
      return '递归赋予全局可写权限';
    case 'Fork bomb pattern':
      return '疑似 Fork 炸弹模式';
    case 'Privilege escalation command':
      return '提权执行命令';
    case 'Destructive infrastructure command':
      return '破坏性基础设施命令';
    case 'Destructive SQL statement':
      return '破坏性 SQL 语句';
    case 'System service or persistence change':
      return '修改系统服务或持久化配置';
    case 'Recursive file deletion outside standard build output':
      return '递归删除常规构建目录以外的文件';
    default:
      return undefined;
  }
}

export function localizeApprovalOperation(raw: string, isZh: boolean): string {
  const trimmed = raw.trim();
  if (!isZh || trimmed.length === 0) return trimmed;

  switch (trimmed) {
    case 'Fill saved login': return '确认使用密码本填入';
    case 'Open website': return '确认打开网页';
    case 'Submit form': return '确认提交网页表单';
    case 'Upload files': return '确认上传文件';
    case 'Use device location once': return '单次使用设备位置';
    case 'Write input to a running command': return '向运行中的命令发送输入';
    case 'Inspect a managed job': return '查看托管任务状态';
    case 'Cancel a running command': return '取消运行中的命令';
    case 'Resize a running terminal': return '调整终端窗口大小';
    case 'Inspect isolated worktree diff': return '查看隔离工作区差异';
    case 'Discard temporary worktree': return '丢弃临时工作区';
    case 'Apply isolated worktree changes to workspace': return '将隔离工作区变更应用到工作区';
    case 'Run command': return '运行命令';
    case 'Modify files': return '修改文件';
    case 'Approve action': return '确认操作';
    case 'Approve command': return '批准执行命令';
    case 'Approve file change': return '批准文件变更';
    case 'Approve file changes': return '批准文件变更';
    case 'Attach media to current conversation': return '向当前对话附加媒体文件';
    default: break;
  }

  if (trimmed.startsWith('Send external message via ')) {
    const tool = trimmed.slice('Send external message via '.length).trim();
    return tool.length > 0 ? '通过 ' + tool + ' 发送外部消息' : '发送外部消息';
  }
  if (trimmed.startsWith('Edit file outside workspace: ')) {
    const target = trimmed.slice('Edit file outside workspace: '.length).trim();
    const moreMatch = /^(.*)\s+\(\+(\d+) more\)$/.exec(target);
    const formatted = moreMatch
      ? moreMatch[1] + '（另含 ' + moreMatch[2] + ' 个）'
      : target;
    return '编辑工作区外的文件：' + formatted;
  }
  if (trimmed.startsWith('Blocked write to sensitive path: ')) {
    return '已拦截敏感路径写入：' + trimmed.slice('Blocked write to sensitive path: '.length).trim();
  }
  if (trimmed.startsWith('Blocked command: ')) {
    return '已拦截的命令：' + trimmed.slice('Blocked command: '.length).trim();
  }
  if (trimmed.startsWith('High-risk command: ')) {
    return '高风险命令：' + trimmed.slice('High-risk command: '.length).trim();
  }
  if (trimmed.startsWith('Run command outside workspace: ')) {
    return '在工作区外运行命令：' + trimmed.slice('Run command outside workspace: '.length).trim();
  }
  if (trimmed.startsWith('Run command: ')) {
    return '运行命令：' + trimmed.slice('Run command: '.length).trim();
  }
  if (trimmed.startsWith('Execute high-risk external action: ')) {
    return '执行高风险外部操作：' + trimmed.slice('Execute high-risk external action: '.length).trim();
  }
  if (trimmed.startsWith('Execute external tool: ')) {
    return '执行外部工具：' + trimmed.slice('Execute external tool: '.length).trim();
  }
  if (trimmed.startsWith('Execute high-risk MCP tool: ')) {
    return '执行高风险 MCP 工具：' + trimmed.slice('Execute high-risk MCP tool: '.length).trim();
  }
  if (trimmed.startsWith('Run MCP tool: ')) {
    return '运行 MCP 工具：' + trimmed.slice('Run MCP tool: '.length).trim();
  }
  if (trimmed.startsWith('Edit ') && trimmed.length > 5) {
    return '编辑文件：' + trimmed.slice('Edit '.length).trim();
  }
  if (trimmed.startsWith('Approve ') && trimmed.length > 8) {
    return '批准使用 ' + trimmed.slice('Approve '.length).trim();
  }
  return trimmed;
}

export function localizeApprovalRationale(raw: string, isZh: boolean): string {
  const trimmed = raw.trim();
  if (!isZh || trimmed.length === 0) return trimmed;

  switch (trimmed) {
    case 'External message delivery affects recipients outside your local session.':
      return '对外发送消息会影响当前本地会话以外的接收者。';
    case 'Target file is outside the current workspace.':
      return '目标文件位于当前工作区之外。';
    case 'Destructive or admin external action requires explicit single-use confirmation.':
      return '破坏性或管理类外部操作需要明确的单次确认。';
    case 'Destructive MCP action requires explicit single-use confirmation.':
      return '破坏性 MCP 操作需要明确的单次确认。';
    case 'External MCP tool may mutate external state.':
      return '外部 MCP 工具可能会修改外部系统状态。';
    case 'Command working directory is outside the workspace.':
      return '命令运行目录位于当前工作区之外。';
    case 'Command may access the internet or external services.':
      return '命令可能会访问网络或外部服务。';
    case 'Unclassified shell command.':
      return '未分类的终端命令。';
    case 'Tool policy requires confirmation.':
      return '工具策略要求执行前确认。';
    case 'High-risk action requires explicit confirmation.':
      return '高风险操作需要明确确认。';
    case 'Action affects external state or files outside the workspace.':
      return '此操作会影响外部状态或工作区以外的文件。';
    case 'Approval required before running this action.':
      return '运行此操作前需要确认。';
    case 'Automatic safety check unavailable; please confirm before running.':
      return '自动安全检查暂不可用，请在运行前手动确认。';
    case 'Could not verify command safety automatically; please confirm.':
      return '无法自动验证命令安全性，请手动确认。';
    case 'Action contains instructions targeting the safety reviewer.':
      return '操作内容包含针对安全审校的指令。';
    case 'Action contains prompt-injection text targeting the safety reviewer.':
      return '操作内容包含针对安全审校的提示词注入。';
    default:
      return localizeDangerousCommandReason(trimmed) ?? trimmed;
  }
}

export function localizeApprovalImpact(raw: string, isZh: boolean): string {
  const trimmed = raw.trim();
  if (!isZh || trimmed.length === 0) return trimmed;

  switch (trimmed) {
    case 'Sends content to an external recipient or channel.':
      return '将向外部接收者或渠道发送内容。';
    case 'Modifies a file outside the active project workspace.':
      return '会修改当前项目工作区以外的文件。';
    case 'May permanently delete or administer external resources.':
      return '可能会永久删除或管理外部资源。';
    case 'Destructive or administrative MCP action.':
      return '破坏性或管理类 MCP 操作。';
    case 'Calls an external MCP server tool.':
      return '将调用外部 MCP 服务工具。';
    case 'Executes outside the current project workspace.':
      return '将在当前项目工作区之外执行。';
    case 'May access the network or external package registries.':
      return '可能会访问网络或外部软件包源。';
    case 'Executes a local shell command.':
      return '将在本机执行终端命令。';
    case 'One-time location lookup without a second prompt on the phone. Open xopc on the phone afterward so this chat continues automatically. Raw coordinates are never sent to the model.':
      return '单次获取位置，无需在手机上二次确认。授权后请在手机上打开 xopc 以自动继续对话。原始坐标不会发送给模型。';
    case 'One-time location lookup without a second prompt on the phone. Raw coordinates are never sent to the model.':
      return '单次获取位置，无需在手机上二次确认。原始坐标不会发送给模型。';
    case 'One-time location lookup; browser confirmation is still required on the target device. Raw coordinates are never sent to the model.':
      return '单次获取位置，目标设备的浏览器仍需确认。原始坐标不会发送给模型。';
    case 'Confirm browser action':
      return '确认浏览器操作';
    case 'Click':
      return '点击';
    case 'Double click':
      return '双击';
    case 'Submit (Enter)':
      return '回车提交';
    default:
      break;
  }

  const dangerous = localizeDangerousCommandReason(trimmed);
  if (dangerous !== undefined) return dangerous;

  const clickMatch = /^Click "(.+)"$/.exec(trimmed);
  if (clickMatch) {
    return '点击「' + clickMatch[1] + '」';
  }
  const interactionMatch = /^(Click|Double click|Submit \(Enter\)): "(.+)"$/.exec(trimmed);
  if (interactionMatch) {
    const verb = interactionMatch[1] === 'Double click'
      ? '双击'
      : (interactionMatch[1] === 'Submit (Enter)' ? '回车提交' : '点击');
    return verb + '「' + interactionMatch[2] + '」';
  }
  const uploadMatch = /^Upload (\d+) file\(s\): (.+)$/.exec(trimmed);
  if (uploadMatch) {
    return '上传 ' + uploadMatch[1] + ' 个文件：' + uploadMatch[2];
  }
  const vaultFillMatch = /^Fill saved (login|2FA code) "(.+)" \((.+)\)$/.exec(trimmed);
  if (vaultFillMatch) {
    const kind = vaultFillMatch[1] === '2FA code' ? '双重验证码' : '登录信息';
    return '填入已保存的' + kind + '「' + vaultFillMatch[2] + '」（' + vaultFillMatch[3] + '）';
  }
  return trimmed;
}

export function localizeApprovalTarget(raw: string, isZh: boolean): string {
  const trimmed = raw.trim();
  if (!isZh || trimmed.length === 0) return trimmed;
  if (trimmed.startsWith(HIGH_RISK_COMMAND_TARGET_PREFIX)) {
    return '⚠️ 高风险命令，请仔细核对后再批准' + trimmed.slice(HIGH_RISK_COMMAND_TARGET_PREFIX.length);
  }
  return trimmed;
}

export function localizeApprovalQuestion(raw: string, isZh: boolean): string {
  const trimmed = raw.trim();
  if (!isZh || trimmed.length === 0) return trimmed;

  const visitMatch = /^Allow this browser task to visit (.+)\?$/.exec(trimmed);
  if (visitMatch) {
    return '允许此次浏览器任务访问 ' + visitMatch[1] + ' 吗？';
  }
  const actionMatch = /^Allow this browser task to (submit form|upload files|fill saved login) on (.+)\?$/.exec(trimmed);
  if (actionMatch) {
    const action = actionMatch[1] === 'submit form'
      ? '提交表单'
      : (actionMatch[1] === 'upload files' ? '上传文件' : '填入已保存的登录信息');
    return '允许此次浏览器任务在 ' + actionMatch[2] + ' 上' + action + '吗？';
  }
  const weatherMatch = /^Allow using (.+?)[’']s (approximate|precise) location to check current weather\? \(One-time\)$/.exec(trimmed);
  if (weatherMatch) {
    const precision = weatherMatch[2] === 'precise' ? '精确' : '大致';
    return '允许单次使用「' + weatherMatch[1] + '」的' + precision + '位置来查询当前天气吗？';
  }
  const nearbyMatch = /^Allow using (.+?)[’']s (approximate|precise) location to find nearby (.+?)s\? \(One-time\)$/.exec(trimmed);
  if (nearbyMatch) {
    const precision = nearbyMatch[2] === 'precise' ? '精确' : '大致';
    return '允许单次使用「' + nearbyMatch[1] + '」的' + precision + '位置来查找附近的 ' + nearbyMatch[3] + ' 吗？';
  }
  const allowMatch = /^Allow (.+)\?$/.exec(trimmed);
  if (allowMatch) {
    return '允许执行「' + localizeApprovalOperation(allowMatch[1], true) + '」吗？';
  }
  return trimmed;
}

export function localizeApprovalGrantLabel(raw: string, isZh: boolean): string {
  const trimmed = raw.trim();
  if (!isZh || trimmed.length === 0) return trimmed;

  const editsMatch = /^Allow edits in `(.+)` this session$/.exec(trimmed);
  if (editsMatch) {
    return '本会话允许编辑「' + editsMatch[1] + '」中的文件';
  }
  const sendingMatch = /^Allow sending to (.+) this session$/.exec(trimmed);
  if (sendingMatch) {
    return '本会话允许向 ' + sendingMatch[1] + ' 发送消息';
  }
  const fileActionMatch = /^Allow (.+) on (.+) this session$/.exec(trimmed);
  if (fileActionMatch) {
    return '本会话允许对 ' + fileActionMatch[2] + ' 执行' + localizeGrantFileAction(fileActionMatch[1]);
  }
  const toolMatch = /^Allow `?([^`]+)`? this session$/.exec(trimmed);
  if (toolMatch) {
    return '本会话允许使用「' + toolMatch[1] + '」';
  }
  const execMatch = /^Allow (.+) in (.+)$/.exec(trimmed);
  if (execMatch) {
    if (execMatch[2] === 'the current workspace') {
      return '在当前工作区允许执行：' + execMatch[1];
    }
    return '在 ' + execMatch[2] + ' 中允许执行：' + execMatch[1];
  }
  return trimmed;
}

function localizeGrantFileAction(action: string): string {
  const normalized = action.trim().toLowerCase();
  if (normalized === 'edit') return '编辑';
  if (normalized === 'write') return '写入';
  if (normalized === 'delete' || normalized === 'remove') return '删除';
  if (normalized === 'create') return '创建';
  if (normalized === 'modify' || normalized === 'patch' || normalized === 'update') return '修改';
  return ' ' + action.trim();
}
