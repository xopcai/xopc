/**
 * Single source of truth for xopc MCP capability metadata, exposure tiers,
 * domain routing, sidecar capture classification, and canonical ID resolution.
 */

export const MCP_CAPABILITY_DOMAINS = [
  'chat_schedule',
  'chat_preview',
  'user_context',
  'ui_surface',
  'local_apps',
  'agent_runs',
  'task_runs',
  'task_worker',
  'automations',
  'workspace',
  'knowledge',
  'projects',
  'sessions',
  'calendar',
  'mcp_apps',
  'artifacts',
  'browser',
  'agents',
  'media',
  'share',
  'notes',
  'tasks',
  'files',
] as const;

export type McpCapabilityDomain = (typeof MCP_CAPABILITY_DOMAINS)[number];

export type McpCapabilityTier = 'eager' | 'deferred' | 'admin';

export type McpSidecarCaptureKind = 'surface' | 'browser' | 'deliverable';

export type McpGuideTopic = 'a2ui' | 'chat-schedule' | 'automations' | 'media-delivery';

export const MCP_META_TOOL_NAMES = {
  discover: 'xopc_discover',
  call: 'xopc_call',
} as const;

/**
 * Granted connections with more than this many capabilities activate progressive disclosure
 * (`xopc_discover` + `xopc_call` + eager core tools) so `tools/list` stays compact and KV-cache stable.
 */
export const MCP_PROGRESSIVE_TOOL_THRESHOLD = 12;

/**
 * High-frequency entrypoints and user-facing delivery/UI outlets exposed directly in `tools/list`
 * even in progressive disclosure mode (<= 9 product tools + 2 meta tools = max 11 tools).
 */
const EAGER_CAPABILITY_IDS = new Set<string>([
  'xopc.workspace.search',
  'xopc.user_context.profile',
  'xopc.media.generate_image',
  'xopc.media.send',
  'xopc.artifacts.publish',
  'xopc.ui_surface.emit',
  'xopc.chat_preview.create',
  'xopc.browser.read',
  'xopc.browser.act',
  'xopc.task_worker.handoff_read',
  'xopc.task_worker.report_progress',
  'xopc.task_worker.ask_owner',
  'xopc.task_worker.ack_instruction',
]);

/**
 * Administrative and low-level runtime diagnostic capabilities excluded by default from
 * hosted external agent sessions unless explicitly granted.
 */
const ADMIN_CAPABILITY_IDS = new Set<string>([
  'xopc.agents.create',
  'xopc.agents.update',
  'xopc.agents.patch_profile',
  'xopc.agents.set_default',
  'xopc.agents.disable',
  'xopc.agents.delete',
  'xopc.local_apps.get',
  'xopc.local_apps.validate',
  'xopc.local_apps.record_acceptance',
  'xopc.automations.metrics',
  'xopc.automations.events',
  'xopc.automations.deliveries',
  'xopc.automations.product_events',
  'xopc.automations.repair_draft',
  'xopc.tasks.metrics',
]);

const CONVERSATION_SCOPED_DOMAINS = new Set<string>([
  'chat_schedule',
  'ui_surface',
  'chat_preview',
  'mcp_apps',
  'media',
  'artifacts',
  'share',
  'events',
  'task_worker',
]);

const READ_ONLY_HOSTED_DOMAINS = new Set<string>([
  'chat_schedule',
  'ui_surface',
  'chat_preview',
]);

const BUILTIN_TOOL_ALLOWLIST_MAP: Readonly<Record<string, string>> = {
  'xopc.browser.read': 'browser',
  'xopc.browser.act': 'browser',
  'xopc.media.generate_image': 'image_generation',
  'xopc.media.send': 'send_media',
  'xopc.artifacts.publish': 'publish_artifacts',
  'xopc.share.create': 'create_share',
  'xopc.media.tts': 'text_to_speech',
  'xopc.media.music_generation': 'music_generation',
  'xopc.media.video_draft': 'video_draft',
};

const NON_DESTRUCTIVE_WRITES = new Set<string>([
  'xopc.projects.create',
  'xopc.projects.resolve_workspace',
  'xopc.projects.create_milestone',
  'xopc.projects.create_update',
  'xopc.projects.save_context',
  'xopc.notes.create',
  'xopc.notes.capture',
  'xopc.notes.append',
  'xopc.tasks.create',
  'xopc.tasks.add_context',
  'xopc.task_runs.feedback',
  'xopc.sessions.create',
  'xopc.sessions.update',
  'xopc.calendar.create',
  'xopc.knowledge.write',
  'xopc.automations.create',
  'xopc.automations.set_enabled',
  'xopc.automations.run',
  'xopc.automations.rerun',
  'xopc.automations.read',
  'xopc.automations.read_all',
  'xopc.automations.draft',
  'xopc.automations.repair_draft',
  'xopc.agents.create',
  'xopc.agents.patch_profile',
  'xopc.local_apps.records_upsert',
  'xopc.local_apps.record_acceptance',
  'xopc.chat_schedule.create',
  'xopc.chat_schedule.propose',
  'xopc.chat_schedule.pause',
  'xopc.chat_schedule.resume',
  'xopc.chat_schedule.stop',
  'xopc.ui_surface.emit',
  'xopc.ui_surface.update',
  'xopc.chat_preview.create',
  'xopc.chat_preview.revise',
  'xopc.media.generate_image',
  'xopc.media.send',
  'xopc.artifacts.publish',
  'xopc.share.create',
  'xopc.media.tts',
  'xopc.media.music_generation',
  'xopc.media.video_draft',
  'xopc.agent_runs.start',
  'xopc.agent_runs.steer',
  'xopc.agent_runs.respond',
  'xopc.task_worker.report_progress',
  'xopc.task_worker.ask_owner',
  'xopc.task_worker.ack_instruction',
]);

const OPEN_WORLD_CAPABILITIES = new Set<string>([
  'xopc.agent_runs.start',
  'xopc.browser.read',
  'xopc.browser.act',
  'xopc.mcp_apps.call',
  'xopc.media.generate_image',
  'xopc.media.send',
  'xopc.share.create',
  'xopc.media.tts',
  'xopc.media.music_generation',
]);

const SURFACE_CAPTURE_CAPABILITIES = new Set<string>([
  'xopc.ui_surface.emit',
  'xopc.mcp_apps.call',
]);

const BROWSER_CAPTURE_CAPABILITIES = new Set<string>([
  'xopc.browser.read',
  'xopc.browser.act',
]);

const DELIVERABLE_CAPTURE_CAPABILITIES = new Set<string>([
  'xopc.media.generate_image',
  'xopc.media.send',
  'xopc.artifacts.publish',
  'xopc.share.create',
  'xopc.media.tts',
  'xopc.media.music_generation',
  'xopc.media.video_draft',
]);

export interface McpDomainInfo {
  readonly domain: McpCapabilityDomain;
  readonly label: string;
  readonly keywords: readonly string[];
  readonly guideTopic?: McpGuideTopic;
}

export const MCP_DOMAIN_INFO: Readonly<Record<McpCapabilityDomain, McpDomainInfo>> = {
  projects: { domain: 'projects', label: 'projects', keywords: ['project', 'milestone', 'update', 'context', '项目', '里程碑', '进展'] },
  tasks: { domain: 'tasks', label: 'tasks', keywords: ['task', 'todo', 'backlog', 'dependency', '任务', '待办', '看板'] },
  task_runs: { domain: 'task_runs', label: 'task_runs', keywords: ['task run', 'execution', 'feedback', '任务运行', '执行记录'] },
  task_worker: { domain: 'task_worker', label: 'task_worker', keywords: ['task worker', 'handoff', 'progress', 'ask owner', 'ack', '协作', '任务回报'] },
  notes: { domain: 'notes', label: 'notes', keywords: ['note', 'doc', 'markdown', 'capture', '笔记', '文档', '纪要'] },
  calendar: { domain: 'calendar', label: 'calendar', keywords: ['calendar', 'event', 'meeting', 'agenda', 'schedule', 'free slot', '日历', '日程', '会议', '预约', '空闲'] },
  automations: { domain: 'automations', label: 'automations', keywords: ['automation', 'cron', 'recurring', 'schedule', 'trigger', '定时任务', '自动化', '周期任务'], guideTopic: 'automations' },
  chat_schedule: { domain: 'chat_schedule', label: 'chat_schedule', keywords: ['watch', 'monitor', 'reminder', 'follow-up', 'check-in', '监听', '跟进', '提醒', '会话定时'], guideTopic: 'chat-schedule' },
  sessions: { domain: 'sessions', label: 'sessions', keywords: ['session', 'conversation', 'chat history', '会话', '对话历史'] },
  files: { domain: 'files', label: 'files', keywords: ['file', 'space', 'workspace', '文件', '工作区文件'] },
  workspace: { domain: 'workspace', label: 'workspace', keywords: ['search', 'workspace', '搜索', '检索', '工作区'] },
  user_context: { domain: 'user_context', label: 'user_context', keywords: ['user', 'profile', 'goal', 'preference', '用户画像', '目标', '偏好'] },
  knowledge: { domain: 'knowledge', label: 'knowledge', keywords: ['knowledge', 'memory', 'fact', '知识', '记忆'] },
  agents: { domain: 'agents', label: 'agents', keywords: ['agent', 'profile', '智能体', '助手'] },
  agent_runs: { domain: 'agent_runs', label: 'agent_runs', keywords: ['delegate', 'specialist', 'subagent', 'run', '委派', '专家助手'] },
  local_apps: { domain: 'local_apps', label: 'local_apps', keywords: ['space', 'local app', 'records', 'layout', '空间', '本地应用', '数据集合'] },
  browser: { domain: 'browser', label: 'browser', keywords: ['browser', 'web', 'playwright', 'tab', 'page', '浏览器', '网页'] },
  ui_surface: { domain: 'ui_surface', label: 'ui_surface', keywords: ['a2ui', 'card', 'form', 'dashboard', 'chart', 'interactive ui', '交互卡片', '表单', '仪表盘'], guideTopic: 'a2ui' },
  chat_preview: { domain: 'chat_preview', label: 'chat_preview', keywords: ['preview', 'html', 'prototype', 'micro-app', '预览', '原型'], guideTopic: 'a2ui' },
  mcp_apps: { domain: 'mcp_apps', label: 'mcp_apps', keywords: ['mcp app', 'third-party ui', 'embedded app', '扩展应用'], guideTopic: 'a2ui' },
  media: { domain: 'media', label: 'media', keywords: ['image', 'draw', 'send media', 'tts', 'voice', 'music', 'song', 'video', '生图', '画图', '发图', '语音', '音乐', '视频'], guideTopic: 'media-delivery' },
  artifacts: { domain: 'artifacts', label: 'artifacts', keywords: ['artifact', 'deliverable', 'publish', 'pdf', 'report', '产物', '交付物', '发布'], guideTopic: 'media-delivery' },
  share: { domain: 'share', label: 'share', keywords: ['share', 'public link', 'url', '分享', '公开链接'], guideTopic: 'media-delivery' },
};

/** Aliases accepted by `xopc_discover({ domain })` to reduce domain-name friction. */
const DOMAIN_ALIASES: Readonly<Record<string, readonly McpCapabilityDomain[]>> = {
  project: ['projects'],
  task: ['tasks', 'task_runs'],
  tasks: ['tasks', 'task_runs'],
  note: ['notes'],
  event: ['calendar'],
  events: ['calendar'],
  meeting: ['calendar'],
  schedule: ['automations', 'chat_schedule'],
  cron: ['automations'],
  watch: ['chat_schedule'],
  reminder: ['chat_schedule', 'automations'],
  session: ['sessions'],
  file: ['files'],
  memory: ['knowledge', 'user_context'],
  user: ['user_context'],
  agent: ['agents', 'agent_runs'],
  delegation: ['agent_runs'],
  delegate: ['agent_runs'],
  space: ['local_apps'],
  spaces: ['local_apps'],
  app: ['local_apps', 'mcp_apps'],
  apps: ['local_apps', 'mcp_apps'],
  ui: ['ui_surface', 'chat_preview', 'mcp_apps'],
  rich_ui: ['ui_surface', 'chat_preview', 'mcp_apps'],
  a2ui: ['ui_surface'],
  preview: ['chat_preview'],
  media: ['media', 'artifacts', 'share'],
  deliverable: ['artifacts', 'media', 'share'],
  deliverables: ['artifacts', 'media', 'share'],
  artifact: ['artifacts'],
  voice: ['media'],
  tts: ['media'],
  music: ['media'],
  video: ['media'],
  image: ['media'],
};

export function getCapabilityDomain(id: string): McpCapabilityDomain | undefined {
  const parts = id.split('.');
  if (parts.length < 3 || parts[0] !== 'xopc') return undefined;
  const domain = parts[1];
  return (MCP_CAPABILITY_DOMAINS as readonly string[]).includes(domain ?? '')
    ? (domain as McpCapabilityDomain)
    : undefined;
}

export function resolveDomainFilter(raw: string | undefined): readonly McpCapabilityDomain[] | undefined {
  const cleaned = raw?.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!cleaned) return undefined;
  if (cleaned in DOMAIN_ALIASES) return DOMAIN_ALIASES[cleaned];
  if ((MCP_CAPABILITY_DOMAINS as readonly string[]).includes(cleaned)) {
    return [cleaned as McpCapabilityDomain];
  }
  return undefined;
}

export function getCapabilityTier(id: string): McpCapabilityTier {
  if (EAGER_CAPABILITY_IDS.has(id)) return 'eager';
  if (ADMIN_CAPABILITY_IDS.has(id)) return 'admin';
  return 'deferred';
}

export function isAdminCapability(id: string): boolean {
  return ADMIN_CAPABILITY_IDS.has(id);
}

export function isEagerCapability(id: string): boolean {
  return EAGER_CAPABILITY_IDS.has(id);
}

export function isConversationScopedCapability(id: string): boolean {
  const parts = id.split('.');
  return parts.length >= 3 && parts[0] === 'xopc' && CONVERSATION_SCOPED_DOMAINS.has(parts[1] ?? '');
}

export function isAvailableInReadOnlyHosted(id: string): boolean {
  const domain = getCapabilityDomain(id);
  return domain !== undefined && READ_ONLY_HOSTED_DOMAINS.has(domain);
}

export function getBuiltinAllowlistKey(id: string): string | undefined {
  return BUILTIN_TOOL_ALLOWLIST_MAP[id];
}

export function isNonDestructiveWrite(id: string): boolean {
  return NON_DESTRUCTIVE_WRITES.has(id);
}

export function isOpenWorldCapability(id: string): boolean {
  return OPEN_WORLD_CAPABILITIES.has(id);
}

export function getSidecarCaptureKind(id: string | null | undefined): McpSidecarCaptureKind | undefined {
  if (!id) return undefined;
  if (SURFACE_CAPTURE_CAPABILITIES.has(id)) return 'surface';
  if (BROWSER_CAPTURE_CAPABILITIES.has(id)) return 'browser';
  if (DELIVERABLE_CAPTURE_CAPABILITIES.has(id)) return 'deliverable';
  return undefined;
}

export function getGuideTopicForCapability(id: string): McpGuideTopic | undefined {
  const domain = getCapabilityDomain(id);
  return domain ? MCP_DOMAIN_INFO[domain].guideTopic : undefined;
}

export function guideUriForTopic(topic: McpGuideTopic): string {
  return `xopc://guides/${topic}`;
}

export function getGuideUriForCapability(id: string): string | undefined {
  const topic = getGuideTopicForCapability(id);
  return topic ? guideUriForTopic(topic) : undefined;
}

export function isXopcMetaToolName(toolName: string | undefined): 'discover' | 'call' | undefined {
  const raw = toolName?.trim();
  if (!raw) return undefined;
  const tail = raw.split('__').at(-1) ?? raw;
  if (tail === MCP_META_TOOL_NAMES.discover) return 'discover';
  if (tail === MCP_META_TOOL_NAMES.call) return 'call';
  return undefined;
}

/**
 * Normalize direct MCP tool names (`mcp__xopc__xopc_notes_create`, `xopc__xopc_notes_create`,
 * `xopc_notes_create`, `xopc.notes.create`) into canonical `xopc.<domain>.<action>` capability IDs.
 */
export function normalizeCapabilityId(toolName: string | undefined): string | null {
  const raw = toolName?.trim();
  if (!raw) return null;
  if (raw.startsWith('xopc.')) {
    const parts = raw.split('.');
    return parts.length >= 3 && parts[1] && parts[2] ? raw : null;
  }
  const markerIdx = raw.lastIndexOf('xopc_');
  if (markerIdx === -1) return null;
  const suffix = raw.slice(markerIdx + 'xopc_'.length);
  for (const domain of MCP_CAPABILITY_DOMAINS) {
    const prefix = `${domain}_`;
    if (suffix.startsWith(prefix) && suffix.length > prefix.length) {
      return `xopc.${domain}.${suffix.slice(prefix.length)}`;
    }
  }
  return null;
}

/**
 * Resolve the canonical `xopc.<domain>.<action>` capability ID from either a direct MCP tool name
 * OR a progressive `xopc_call({ capability, input })` invocation.
 */
export function resolveCanonicalXopcCapability(
  toolName: string | undefined,
  args?: Record<string, unknown> | null,
  details?: Record<string, unknown> | null,
): string | null {
  const fromDetails = typeof details?.resolvedCapability === 'string'
    ? normalizeCapabilityId(details.resolvedCapability)
    : null;
  if (fromDetails) return fromDetails;

  if (isXopcMetaToolName(toolName) === 'call') {
    const capArg = typeof args?.capability === 'string' ? args.capability : undefined;
    return normalizeCapabilityId(capArg);
  }
  return normalizeCapabilityId(toolName);
}

/**
 * Summarize deferred domains actually granted in a session for compact prompt indexing.
 */
export function summarizeDeferredDomains(grantedCapabilityIds: readonly string[]): string[] {
  const grantedSet = new Set(grantedCapabilityIds);
  const deferredByDomain = new Map<McpCapabilityDomain, number>();
  for (const id of grantedCapabilityIds) {
    if (getCapabilityTier(id) === 'eager') continue;
    const domain = getCapabilityDomain(id);
    if (!domain) continue;
    deferredByDomain.set(domain, (deferredByDomain.get(domain) ?? 0) + 1);
  }

  const orderedGroups: Array<{ label: string; domains: readonly McpCapabilityDomain[] }> = [
    { label: 'projects', domains: ['projects'] },
    { label: 'tasks', domains: ['tasks', 'task_runs'] },
    { label: 'notes', domains: ['notes'] },
    { label: 'calendar', domains: ['calendar'] },
    { label: 'automations', domains: ['automations'] },
    { label: 'chat_schedule', domains: ['chat_schedule'] },
    { label: 'sessions', domains: ['sessions'] },
    { label: 'files', domains: ['files'] },
    { label: 'knowledge', domains: ['knowledge'] },
    { label: 'agent_runs', domains: ['agent_runs', 'agents'] },
    { label: 'local_apps', domains: ['local_apps'] },
  ];

  const labels: string[] = [];
  for (const group of orderedGroups) {
    if (group.domains.some(domain => deferredByDomain.has(domain))) {
      labels.push(group.label);
    }
  }

  const mediaParts = [
    grantedSet.has('xopc.media.tts') ? 'tts' : '',
    grantedSet.has('xopc.media.music_generation') ? 'music' : '',
    grantedSet.has('xopc.media.video_draft') ? 'video' : '',
    grantedSet.has('xopc.share.create') ? 'share' : '',
  ].filter(Boolean);
  if (mediaParts.length > 0) {
    labels.push(`media(${mediaParts.join('/')})`);
  }

  const richUiParts = [
    grantedSet.has('xopc.ui_surface.update') ? 'update' : '',
    grantedSet.has('xopc.chat_preview.revise') || grantedSet.has('xopc.chat_preview.get') ? 'revise' : '',
    grantedSet.has('xopc.mcp_apps.list_tools') || grantedSet.has('xopc.mcp_apps.call') ? 'mcp_apps' : '',
  ].filter(Boolean);
  if (richUiParts.length > 0) {
    labels.push(`rich_ui(${richUiParts.join('/')})`);
  }

  return labels;
}
