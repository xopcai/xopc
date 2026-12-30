/** Explicit presentation groups do not change runtime authorization. Unknown tools stay unclassified. */
export const TOOL_GROUP_ORDER = [
  'read',
  'files',
  'execute',
  'memory',
  'devices',
  'external',
  'orchestration',
  'workspace',
  'integrations',
  'other',
] as const;

export type ToolGroupId = (typeof TOOL_GROUP_ORDER)[number];

const GROUPS: Record<Exclude<ToolGroupId, 'other'>, readonly string[]> = {
  read: ['read_file', 'list_dir', 'grep', 'find', 'web_search', 'web_fetch', 'session_status'],
  files: ['write_file', 'apply_patch', 'worktree_delivery'],
  execute: ['exec_command', 'codemode', 'wait_async'],
  memory: ['memory_search', 'memory_read', 'memory_write', 'session_search', 'product_search'],
  devices: [
    'browser',
    'browser_request_input',
    'browser_takeover',
    'device_use',
    'companion_project_list',
    'companion_project_read',
    'companion_project_grep',
    'companion_project_git',
    'companion_project_edit',
    'companion_project_exec',
    'companion_coding_run',
    'companion_coding_status',
    'companion_coding_diff',
    'companion_coding_finalize',
    'companion_coding_cancel',
    'companion_coding_respond',
    'sandbox_list_dir',
    'sandbox_read_file',
    'sandbox_write_file',
    'sandbox_exec_command',
    'endpoint_export_artifact',
    'endpoint_import_artifact',
  ],
  external: [
    'send_message',
    'send_media',
    'publish_artifacts',
    'create_share',
    'text_to_speech',
    'image_generation',
    'music_generation',
    'video_draft',
  ],
  orchestration: [
    'update_plan',
    'delegate_subagent',
    'delegate_task',
    'task_collaboration',
    'clarify',
    'request_secret',
  ],
  workspace: [
    'xopc_use',
    'xopc_settings',
    'xopc_agent',
    'xopc_chat_preview',
    'automation',
    'chat_schedule',
    'follow_up',
    'inbox',
    'emit_a2ui_surface',
    'update_a2ui_surface',
  ],
  integrations: [
    'skills_list',
    'skill_view',
    'skill_manage',
    'mcp_setup',
    'tool_search',
    'xopc_tool_search',
    'xopc_tool_describe',
    'xopc_tool_execute',
    'xopc_require_connection',
    'xopc_update_connection_objective',
  ],
};

export const KNOWN_GROUPED_TOOL_IDS: readonly string[] = Object.values(GROUPS).flat();

const TOOL_GROUP_BY_ID = new Map<string, ToolGroupId>(
  Object.entries(GROUPS).flatMap(([group, ids]) => ids.map((id) => [id, group as ToolGroupId] as const)),
);

const GROUP_LABELS: Record<ToolGroupId, [string, string]> = {
  read: ['读取与查找资料', 'Read and find information'],
  files: ['修改文件与代码交付', 'Edit files and delivery'],
  execute: ['运行命令与代码', 'Run commands and code'],
  memory: ['记忆与历史检索', 'Memory and search'],
  devices: ['浏览器、设备与远端沙箱', 'Browser, devices, and remote sandboxes'],
  external: ['发送、媒体生成与分享', 'Messaging, media, and sharing'],
  orchestration: ['任务委派、协作与计划', 'Delegation, collaboration, and planning'],
  workspace: ['产品对象、自动化与主动服务', 'Workspace objects, automations, and proactivity'],
  integrations: ['技能、MCP 与外部连接器', 'Skills, MCP, and external connectors'],
  other: ['其他与自定义工具', 'Other and custom tools'],
};

export function toolGroup(id: string): ToolGroupId {
  return TOOL_GROUP_BY_ID.get(id) ?? 'other';
}

export function toolGroupLabel(group: string, zh: boolean): string {
  const pair = GROUP_LABELS[group as ToolGroupId] ?? GROUP_LABELS.other;
  return pair[zh ? 0 : 1];
}

export function compareToolIds(a: string, b: string): number {
  const groupDiff = TOOL_GROUP_ORDER.indexOf(toolGroup(a)) - TOOL_GROUP_ORDER.indexOf(toolGroup(b));
  return groupDiff !== 0 ? groupDiff : a.localeCompare(b);
}

export function groupToolIds(ids: readonly string[]): Array<{ group: ToolGroupId; ids: string[] }> {
  const groups: Array<{ group: ToolGroupId; ids: string[] }> = [];
  for (const id of ids) {
    const group = toolGroup(id);
    const current = groups[groups.length - 1];
    if (current && current.group === group) {
      current.ids.push(id);
    } else {
      groups.push({ group, ids: [id] });
    }
  }
  return groups;
}
